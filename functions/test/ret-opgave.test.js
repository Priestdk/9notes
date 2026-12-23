import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeFirestore } from './fake-firestore.js';
import { laesbartLager, OpgaveFejl } from '../src/lager.js';
import { retOpgave, visOpgaver, opretOpgave } from '../src/opgaver.js';
import { opretListe, opretSektion, omdoeb, visSektioner } from '../src/lister.js';
import { laegIPapirkurv, gendan, visPapirkurv } from '../src/papirkurv.js';
import { tilTid } from '../src/tid.js';

const P = (s) => `users/u1/${s}`;
const iso = (t) => new Date(t).toISOString();
const NAAR = `${new Date().getFullYear() + 1}-06-01T09:30`;
function setup() {
  const db = new FakeFirestore();
  const put = (store, r) => db.put(P(`${store}/${r.id}`), { createdAt: 1, updatedAt: 10, deleted: false, ...r });
  put('lists', { id: 'l1', name: 'Opgaver' });
  put('lists', { id: 'l2', name: 'Hus', createdAt: 2 });
  put('tasks', { id: 't1', text: 'Mal dør', details: 'hvid', done: false, listId: 'l1', nyt: 7 });
  put('tasks', { id: 't2', text: 'Færdig', done: true, listId: 'l1', remindAt: Date.now() + 9e8 });
  put('sections', { id: 's1', name: 'Ferie', order: 5 });
  put('notes', { id: 'n1', html: '<h1>A</h1>', sectionId: 's1' });
  put('notes', { id: 'n2', html: '<h1>B</h1>', archivedAt: 4, sectionId: 's1' });
  return { db, put, lager: laesbartLager(db, 'u1'), read: (s) => db.read(P(s)) };
}
const ret = (s, args) => retOpgave(s.lager, { id: 't1', aendret: iso(10), ...args });

test('ret_opgave: tekst, detaljer, påmindelse og liste på én gang; resten er urørt', async () => {
  const s = setup();
  const r = await ret(s, { tekst: ' Mal port ', detaljer: '', paamindelse: NAAR, liste: 'hus' });
  const t = s.read('tasks/t1');
  assert.deepEqual([t.text, t.details, t.remindAt, t.listId, t.nyt, t.done], ['Mal port', '', tilTid(NAAR), 'l2', 7, false]);
  assert.deepEqual([r.tekst, r.liste, r.paamindelse, r.aendret], ['Mal port', 'Hus', NAAR, iso(t.updatedAt)]);
  const vist = (await visOpgaver(s.lager, { liste: 'Hus' })).lister[0].opgaver[0];
  assert.deepEqual([vist.paamindelse, vist.aendret], [NAAR, r.aendret]);
  await retOpgave(s.lager, { id: 't1', aendret: r.aendret, paamindelse: '' });
  assert.equal(s.read('tasks/t1').remindAt, null);
});

test('ret_opgave fjerner krydset uden at vække en gammel påmindelse', async () => {
  const s = setup();
  const [f] = (await visOpgaver(s.lager, { liste: 'Opgaver', faerdige: true })).lister[0].opgaver;
  assert.equal(f.id, 't2');
  await assert.rejects(retOpgave(s.lager, { id: 't2', aendret: f.aendret, paamindelse: NAAR }), /fjern_kryds/);
  await retOpgave(s.lager, { id: 't2', aendret: f.aendret, fjern_kryds: true });
  assert.deepEqual([s.read('tasks/t2').done, s.read('tasks/t2').remindAt], [false, null]);
});

test('ret_opgave afviser uden at skrive', async () => {
  const s = setup();
  const foer = s.read('tasks/t1');
  for (const [args, m] of [
    [{ aendret: iso(9), tekst: 'x' }, /ændret, siden/], [{}, /mindst én/], [{ tekst: '  ' }, /tekst/],
    [{ paamindelse: '2020-01-01T08:00' }, /fortiden|passeret/], [{ paamindelse: 'fredag' }, /YYYY-MM-DD/i],
    [{ liste: 'Have' }, /Opgaver, Hus/], [{ id: 'nej', tekst: 'x' }, /findes ikke/], [{ id: '../notes/n1', tekst: 'x' }, OpgaveFejl],
  ]) await assert.rejects(ret(s, args), m, JSON.stringify(args));
  assert.deepEqual(s.read('tasks/t1'), foer);
});

test('en ny opgave kan rettes med det samme', async () => {
  const s = setup();
  const o = await opretOpgave(s.lager, { tekst: 'Ny' });
  await retOpgave(s.lager, { id: o.id, aendret: o.aendret, paamindelse: NAAR });
  assert.equal(s.read(`tasks/${o.id}`).remindAt, tilTid(NAAR));
});

test('lister og sektioner: opret sidst, afvis dubletter, omdøb og vis', async () => {
  const s = setup();
  const l = await opretListe(s.lager, { navn: '  Have \n 2 ' });
  assert.equal(s.read(`lists/${l.id}`).name, 'Have 2');
  assert.deepEqual((await visOpgaver(s.lager)).lister.map((x) => x.navn), ['Opgaver', 'Hus', 'Have 2']);
  const k = await opretSektion(s.lager, { navn: 'Mad' });
  assert.equal(s.read(`sections/${k.id}`).order, 1005);
  await assert.rejects(opretListe(s.lager, { navn: 'hus' }), /findes allerede/);
  await assert.rejects(opretSektion(s.lager, { navn: 'ferie' }), /findes allerede/);
  await assert.rejects(opretListe(s.lager, { navn: ' ' }), OpgaveFejl);
  await omdoeb(s.lager, { type: 'sektion', navn: 'ferie', nyt_navn: 'Rejser' });
  await omdoeb(s.lager, { type: 'liste', navn: 'Hus', nyt_navn: 'hus' }); // kun store og små bogstaver
  assert.equal(s.read('lists/l2').name, 'hus');
  await assert.rejects(omdoeb(s.lager, { type: 'liste', navn: 'hus', nyt_navn: 'Opgaver' }), /findes allerede/);
  await assert.rejects(omdoeb(s.lager, { type: 'sektion', navn: 'Hus', nyt_navn: 'X' }), /Sektionerne hedder/);
  assert.deepEqual((await visSektioner(s.lager)).sektioner.map((x) => [x.navn, x.noter]), [['Rejser', 1], ['Mad', 0]]);
});

test('papirkurv: læg i, vis og gendan som i appen', async () => {
  const s = setup();
  await laegIPapirkurv(s.lager, { type: 'note', id: 'n2' });
  assert.equal(s.read('notes/n2').archivedAt, null); // som moveToTrash i app.js
  await laegIPapirkurv(s.lager, { type: 'opgave', id: 't1' });
  await laegIPapirkurv(s.lager, { type: 'liste', id: 'l2' });
  assert.match((await laegIPapirkurv(s.lager, { type: 'liste', id: 'l2' })).bemaerkning, /allerede/);
  const vist = await visPapirkurv(s.lager);
  assert.deepEqual(vist.indhold.map((x) => [x.type, x.id, x.navn]).sort(), [['liste', 'l2', 'Hus'], ['note', 'n2', 'B'], ['opgave', 't1', 'Mal dør']]);
  for (const x of vist.indhold) await gendan(s.lager, x);
  assert.equal((await visPapirkurv(s.lager)).i_alt, 0);
  assert.equal(s.read('tasks/t1').trashedAt, null);
  assert.equal(s.read('tasks/t1').deleted, false);
});

test('papirkurv: opgaver følger deres liste, og permanent slettet kan ikke gendannes', async () => {
  const s = setup();
  await laegIPapirkurv(s.lager, { type: 'opgave', id: 't1' });
  await laegIPapirkurv(s.lager, { type: 'liste', id: 'l1' });
  assert.deepEqual((await visPapirkurv(s.lager)).indhold.map((x) => x.id), ['l1']);
  assert.match((await gendan(s.lager, { type: 'opgave', id: 't1' })).bemaerkning, /listen/i);
  s.put('notes', { id: 'n9', html: '', deleted: true });
  await assert.rejects(gendan(s.lager, { type: 'note', id: 'n9' }), /findes ikke/);
  await assert.rejects(laegIPapirkurv(s.lager, { type: 'note', id: 'n9' }), /findes ikke/);
  await assert.rejects(laegIPapirkurv(s.lager, { type: 'note', id: 'a/b' }), OpgaveFejl);
});
