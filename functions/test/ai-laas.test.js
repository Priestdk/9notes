/* Låsen for AI: en låst note kan læses, men ikke ændres, og opgaver kan kun oprettes. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FakeFirestore } from './fake-firestore.js';
import { laesbartLager, OpgaveFejl } from '../src/lager.js';
import * as Opgaver from '../src/opgaver.js';
import { laesNote, retNote, tilfoejTilNote, flytNote, soegNoter, saetAiLinks, visLinks } from '../src/noter.js';
import { opretListe, opretSektion, omdoebSektion, visSektioner } from '../src/lister.js';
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
  put('tasks', { id: 't1', text: 'Mal dør', done: false, listId: 'l1' });
  put('sections', { id: 's1', name: 'Ferie', order: 5 });
  put('sections', { id: 's2', name: 'Om AI', order: 6 });
  put('notes', { id: 'gammel', html: '<h1>Gammel</h1><p>tekst</p>', sectionId: 's1' }); // fra før låsen
  put('notes', { id: 'laast', html: '<h1>Låst</h1><p>tekst</p>', by: 'user', aiEdit: false, sectionId: 's1' });
  put('notes', { id: 'aaben', html: '<h1>Åben</h1><p>tekst</p>', by: 'ai', aiEdit: true, sectionId: 's2' });
  put('notes', { id: 'kurv', html: '<h1>Kurv</h1>', trashedAt: 4 });
  return { db, put, lager: laesbartLager(db, 'u1'), read: (s) => db.read(P(s)) };
}
const alt = (s) => JSON.stringify([...s.db.store]);
const afvist = (p) => assert.rejects(p, (e) => e instanceof OpgaveFejl && /låst for AI/.test(e.message));

test('kopien af ai.js er ens med originalen', () => {
  const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
  assert.equal(read('../src/ai.cjs'), read('../../ai.js'));
});

test('en låst note kan læses, men intet i den kan ændres, heller ikke i en note fra før låsen', async () => {
  const s = setup();
  const foer = alt(s);
  for (const id of ['gammel', 'laast']) {
    const l = await laesNote(s.lager, { id });
    assert.deepEqual([l.laast_for_ai, l.tekst.includes('tekst')], [true, true]);
    await afvist(retNote(s.lager, { id, aendret: iso(10), gammel: 'tekst', ny: 'x' }));
    await afvist(tilfoejTilNote(s.lager, { id, indhold: 'x' }));
    await afvist(flytNote(s.lager, { id, sektion: 'Om AI' }));
    await afvist(flytNote(s.lager, { id, arkiveret: true }));
    await afvist(laegIPapirkurv(s.lager, { id }));
  }
  await afvist(gendan(s.lager, { id: 'kurv' }));
  await assert.rejects(omdoebSektion(s.lager, { navn: 'Ferie', nyt_navn: 'X' }), /låst for AI/);
  assert.equal(alt(s), foer);
  assert.deepEqual((await soegNoter(s.lager, { ord: 'tekst' })).noter.map((n) => [n.id, !!n.laast_for_ai]).sort(), [['aaben', false], ['gammel', true], ['laast', true]]);
});

test('en åben note kan ændres, lægges i papirkurven og gendannes', async () => {
  const s = setup();
  assert.equal((await laesNote(s.lager, { id: 'aaben' })).laast_for_ai, undefined);
  await retNote(s.lager, { id: 'aaben', aendret: iso(10), gammel: 'tekst', ny: 'ny' });
  await omdoebSektion(s.lager, { navn: 'om ai', nyt_navn: 'AI' });
  await laegIPapirkurv(s.lager, { id: 'aaben' });
  assert.match((await laegIPapirkurv(s.lager, { id: 'aaben' })).bemaerkning, /allerede/);
  assert.ok((await visPapirkurv(s.lager)).indhold.some((x) => x.id === 'aaben'));
  await gendan(s.lager, { id: 'aaben' });
  assert.deepEqual([s.read('notes/aaben').html, s.read('notes/aaben').trashedAt], ['<h1>Åben</h1><p>ny</p>', null]);
  s.put('notes', { id: 'n9', html: '', aiEdit: true, deleted: true });
  for (const id of ['n9', 't1', 'a/b']) {
    await assert.rejects(gendan(s.lager, { id }), /findes ikke/);
    await assert.rejects(laegIPapirkurv(s.lager, { id }), /findes ikke/);
  }
});

test('AI kan lægge links i en låst note uden at røre teksten, og låsen bliver', async () => {
  const s = setup();
  const r = await saetAiLinks(s.lager, { id: 'laast', aendret: iso(10), links: [{ titel: 'åben', forklaring: ' samme \n emne ' }, { titel: 'Gammel' }] });
  const n = s.read('notes/laast');
  assert.equal(n.aiLinks, '[[åben]]: samme emne\n[[Gammel]]');
  assert.deepEqual([n.html, n.aiEdit, n.order], ['<h1>Låst</h1><p>tekst</p>', false, 10]); // samme plads på listen
  assert.deepEqual((await laesNote(s.lager, { id: 'laast' })).ai_links, r.ai_links);
  assert.deepEqual((await visLinks(s.lager, { id: 'aaben' })).naevnt_i, [{ id: 'laast', titel: 'Låst', tekst: '[[åben]]: samme emne' }]);
  await assert.rejects(saetAiLinks(s.lager, { id: 'laast', aendret: iso(10), links: [] }), /ændret, siden/);
  await assert.rejects(saetAiLinks(s.lager, { id: 'laast', aendret: r.aendret, links: [{ titel: 'Findes ikke' }] }), /ingen note/);
  await assert.rejects(saetAiLinks(s.lager, { id: 'kurv', aendret: iso(10), links: [] }), /findes ikke/);
  await saetAiLinks(s.lager, { id: 'laast', aendret: r.aendret, links: [] });
  assert.equal(s.read('notes/laast').aiLinks, '');
});

test('opgaver kan oprettes med påmindelse, men der er intet, der kan ændre dem', async () => {
  const s = setup();
  const o = await Opgaver.opretOpgave(s.lager, { tekst: 'Ny', paamindelse: NAAR });
  assert.deepEqual([s.read(`tasks/${o.id}`).remindAt, o.paamindelse], [tilTid(NAAR), NAAR]);
  for (const paamindelse of ['2020-01-01T08:00', 'fredag']) await assert.rejects(Opgaver.opretOpgave(s.lager, { tekst: 'x', paamindelse }), OpgaveFejl);
  assert.deepEqual([Opgaver.retOpgave, Opgaver.markerFaerdig], [undefined, undefined]);
  assert.equal(s.read('tasks/t1').updatedAt, 10);
});

test('lister og sektioner: opret sidst, afvis dubletter og vis', async () => {
  const s = setup();
  const l = await opretListe(s.lager, { navn: '  Have \n 2 ' });
  assert.equal(s.read(`lists/${l.id}`).name, 'Have 2');
  assert.deepEqual((await Opgaver.visOpgaver(s.lager)).lister.map((x) => x.navn), ['Opgaver', 'Hus', 'Have 2']);
  const k = await opretSektion(s.lager, { navn: 'Mad' });
  assert.equal(s.read(`sections/${k.id}`).order, 1006);
  await assert.rejects(opretListe(s.lager, { navn: 'hus' }), /findes allerede/);
  await assert.rejects(opretSektion(s.lager, { navn: 'ferie' }), /findes allerede/);
  await assert.rejects(opretListe(s.lager, { navn: ' ' }), OpgaveFejl);
  await assert.rejects(omdoebSektion(s.lager, { navn: 'Hus', nyt_navn: 'X' }), /Sektionerne hedder/);
  assert.deepEqual((await visSektioner(s.lager)).sektioner.map((x) => [x.navn, x.noter]), [['Ferie', 2], ['Om AI', 1], ['Mad', 0]]);
});
