import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { FakeFirestore } from './fake-firestore.js';
import { laesbartLager } from '../src/lager.js';
import { opretOpgave, visOpgaver, sletOpgave, OpgaveFejl } from '../src/opgaver.js';
import { visPapirkurv } from '../src/papirkurv.js';
import { flytOpgave } from '../src/lister.js';

const UID = 'u1';
const L = (id) => `users/${UID}/lists/${id}`;
const T = (id) => `users/${UID}/tasks/${id}`;

// Henter newRecord og isLive direkte fra appens egen kode, så testen fanger det,
// hvis appen en dag ændrer, hvordan en post ser ud.
function fraApp() {
  const src = readFileSync(new URL('../../app.js', import.meta.url), 'utf8');
  const newRecord = src.match(/function newRecord\(fields\) \{[\s\S]*?\n\}/)[0];
  const isLive = src.match(/const isLive = .*;/)[0];
  const ctx = { crypto: globalThis.crypto };
  vm.runInNewContext(`${newRecord}\n${isLive}\nthis.newRecord = newRecord; this.isLive = isLive;`, ctx);
  return ctx;
}

function nyDb() {
  const db = new FakeFirestore();
  db.put(L('a'), { id: 'a', name: 'Indkøb', createdAt: 2, updatedAt: 2, deleted: false, order: 2000 });
  db.put(L('b'), { id: 'b', name: 'Opgaver', createdAt: 1, updatedAt: 1, deleted: false, order: 1000 });
  db.put(L('c'), { id: 'c', name: 'Gammel', createdAt: 3, updatedAt: 3, deleted: false, trashedAt: 5 });
  db.put(L('d'), { id: 'd', name: '', createdAt: 4, updatedAt: 4, deleted: true });
  return db;
}

test('ny opgave havner i "Opgaver" og ser ud som appens egne poster', async () => {
  const db = nyDb();
  const before = Date.now();
  const r = await opretOpgave(laesbartLager(db, UID), { tekst: '  Ring til revisoren fredag  ' });
  assert.equal(r.liste, 'Opgaver');
  assert.equal(r.tekst, 'Ring til revisoren fredag');

  const task = db.read(T(r.id));
  const app = fraApp();
  const fraAppen = app.newRecord({ text: 'x', done: false, listId: 'b' });
  assert.deepEqual(Object.keys(task).sort(), Object.keys(fraAppen).sort());
  assert.equal(task.id, r.id);
  assert.equal(task.listId, 'b');
  assert.equal(task.done, false);
  assert.equal(task.deleted, false);
  assert.ok(task.createdAt >= before && task.updatedAt === task.createdAt);
  assert.match(task.id, /^[0-9a-f-]{36}$/);
  // Appen viser den som en åben opgave i listen (renderTasks).
  assert.ok(app.isLive(task) && task.listId === 'b' && !task.done);
});

test('detaljer gemmes kun, når der er nogen, og uden mellemrum til sidst', async () => {
  const db = nyDb();
  const med = await opretOpgave(laesbartLager(db, UID), { tekst: 'Køb vin', detaljer: 'Riesling fra Mosel  \n' });
  assert.equal(db.read(T(med.id)).details, 'Riesling fra Mosel');
  const uden = await opretOpgave(laesbartLager(db, UID), { tekst: 'Køb brød', detaljer: '   ' });
  assert.equal('details' in db.read(T(uden.id)), false);
});

test('liste vælges på navn uden forskel på store og små bogstaver', async () => {
  const db = nyDb();
  const r = await opretOpgave(laesbartLager(db, UID), { tekst: 'Mælk', liste: ' indkøb ' });
  assert.equal(r.liste, 'Indkøb');
  assert.equal(db.read(T(r.id)).listId, 'a');
});

test('ukendt eller slettet liste giver en fejl med de rigtige navne', async () => {
  const db = nyDb();
  await assert.rejects(opretOpgave(laesbartLager(db, UID), { tekst: 'x', liste: 'Gammel' }), (e) =>
    e instanceof OpgaveFejl && e.message.includes('Listerne hedder: Opgaver, Indkøb.'));
});

test('tom tekst afvises', async () => {
  await assert.rejects(opretOpgave(nyDb(), UID, { tekst: '   ' }), OpgaveFejl);
});

test('uden "Opgaver" bruges den første liste; uden lister oprettes intet', async () => {
  const db = nyDb();
  db.put(L('b'), { ...db.read(L('b')), trashedAt: 9 });
  assert.equal((await opretOpgave(laesbartLager(db, UID), { tekst: 'x' })).liste, 'Indkøb');

  const tom = new FakeFirestore();
  await assert.rejects(opretOpgave(laesbartLager(tom, UID), { tekst: 'x' }), /ingen opgavelister/);
  assert.equal(tom.store.size, 0);
});

test('to lister med samme navn: den, appen beholder, vælges', async () => {
  const db = new FakeFirestore();
  db.put(L('zz'), { id: 'zz', name: 'Opgaver', createdAt: 1, updatedAt: 1, deleted: false });
  db.put(L('aa'), { id: 'aa', name: 'Opgaver', createdAt: 2, updatedAt: 2, deleted: false });
  // Begge tomme: den med mindst id (som dedupeDefaultLists i app.js).
  let r = await opretOpgave(laesbartLager(db, UID), { tekst: 'første' });
  assert.equal(db.read(T(r.id)).listId, 'aa');

  // Har kun den ene opgaver, vælges den.
  const db2 = new FakeFirestore();
  db2.put(L('zz'), { id: 'zz', name: 'Opgaver', createdAt: 1, updatedAt: 1, deleted: false });
  db2.put(L('aa'), { id: 'aa', name: 'Opgaver', createdAt: 2, updatedAt: 2, deleted: false });
  db2.put(T('t1'), { id: 't1', text: 'gammel', done: true, listId: 'zz', createdAt: 1, updatedAt: 1, deleted: false });
  r = await opretOpgave(laesbartLager(db2, UID), { tekst: 'anden' });
  assert.equal(db2.read(T(r.id)).listId, 'zz');
});

test('vis_opgaver viser kun åbne, levende opgaver i levende lister', async () => {
  const db = nyDb();
  const task = (id, f) => db.put(T(id), { id, createdAt: 1, updatedAt: 1, deleted: false, done: false, listId: 'b', text: id, ...f });
  task('t3', { createdAt: 30 });
  task('t1', { createdAt: 10, details: 'noget' });
  task('t2', { createdAt: 20, done: true });
  task('t4', { createdAt: 40, trashedAt: 50 });
  task('t5', { createdAt: 50, deleted: true, text: '' });
  task('t6', { createdAt: 60, listId: 'c' }); // listen ligger i papirkurven
  task('t7', { createdAt: 70, listId: 'a' });

  const alle = await visOpgaver(laesbartLager(db, UID));
  assert.deepEqual(alle, {
    lister: [
      { id: 'b', navn: 'Opgaver', opgaver: [{ id: 't1', tekst: 't1', detaljer: 'noget' }, { id: 't3', tekst: 't3' }] },
      { id: 'a', navn: 'Indkøb', opgaver: [{ id: 't7', tekst: 't7' }] },
    ],
  });
  const en = await visOpgaver(laesbartLager(db, UID), { liste: 'indkøb' });
  assert.deepEqual(en.lister.map((l) => l.navn), ['Indkøb']);
  await assert.rejects(visOpgaver(laesbartLager(db, UID), { liste: 'Findes ikke' }), OpgaveFejl);
});

test('slet_opgave lægger kun den ene opgave i papirkurven, som appen gør', async () => {
  const db = nyDb();
  const lager = laesbartLager(db, UID);
  const fremtid = Date.now() + 60_000; // en enhed, hvis ur er foran
  db.put(T('t1'), { id: 't1', createdAt: 1, updatedAt: fremtid, deleted: false, done: false, listId: 'b', text: 'Køb mælk', details: 'sød' });
  db.put(T('t2'), { id: 't2', createdAt: 2, updatedAt: 2, deleted: false, done: true, listId: 'b', text: 'Køb brød' });
  const foer = db.read(T('t1'));

  assert.deepEqual(await sletOpgave(lager, { id: 't1' }), { slettet: true, id: 't1', tekst: 'Køb mælk', i_papirkurv: true });
  const { trashedAt, updatedAt, ...resten } = db.read(T('t1'));
  const { updatedAt: _, ...restenFoer } = foer;
  assert.ok(trashedAt > 0 && updatedAt > fremtid);
  assert.deepEqual(resten, restenFoer); // intet andet er ændret, så den kan gendannes
  assert.equal(db.read(T('t2')).trashedAt, undefined);
  assert.deepEqual((await visPapirkurv(lager)).indhold.filter((x) => x.type === 'opgave').map((x) => x.id), ['t1']);
  assert.deepEqual((await visOpgaver(lager, { liste: 'Opgaver' })).lister[0].opgaver, []);

  await sletOpgave(lager, { id: 't2' }); // en færdig opgave kan også slettes
  assert.ok(db.read(T('t2')).trashedAt);
});

test('slet_opgave: ukendt, slettet og ugyldigt id ændrer intet', async () => {
  const db = nyDb();
  const lager = laesbartLager(db, UID);
  db.put(T('kurv'), { id: 'kurv', createdAt: 1, updatedAt: 1, deleted: false, trashedAt: 5, done: false, listId: 'b', text: 'x' });
  db.put(T('vaek'), { id: 'vaek', createdAt: 1, updatedAt: 1, deleted: true, done: false, listId: 'b', text: '' });
  assert.match((await sletOpgave(lager, { id: 'kurv' })).bemaerkning, /allerede/);
  assert.equal(db.read(T('kurv')).trashedAt, 5);
  for (const id of ['vaek', 'findes-ikke', 'a/b', '', undefined, 'b']) await assert.rejects(sletOpgave(lager, { id }), /findes ikke/);
  assert.equal(db.read(L('b')).trashedAt, undefined); // en liste kan ikke rammes
});

test('flyt_opgave skifter kun liste, som appen gør', async () => {
  const db = nyDb();
  const lager = laesbartLager(db, UID);
  const t1 = { id: 't1', createdAt: 1, updatedAt: 5, deleted: false, done: false, listId: 'b', text: 'Køb mælk', details: 'sød', remindAt: Date.now() + 1e6 };
  db.put(T('t1'), t1);
  assert.deepEqual(await flytOpgave(lager, { id: 't1', liste: ' indkøb ' }), { flyttet: true, id: 't1', tekst: 'Køb mælk', fra: 'Opgaver', til: 'Indkøb' });
  const { updatedAt, ...efter } = db.read(T('t1'));
  const { updatedAt: _, ...foer } = t1;
  assert.ok(updatedAt > 5);
  assert.deepEqual(efter, { ...foer, listId: 'a' });

  // Samme liste igen: intet skrives.
  const r = await flytOpgave(lager, { id: 't1', liste: 'a' });
  assert.equal(r.flyttet, false);
  assert.equal(db.read(T('t1')).updatedAt, updatedAt);
});

test('flyt_opgave: ukendt opgave eller liste ændrer intet', async () => {
  const db = nyDb();
  const lager = laesbartLager(db, UID);
  const put = (id, f) => db.put(T(id), { id, createdAt: 1, updatedAt: 1, deleted: false, done: false, listId: 'b', text: id, ...f });
  put('t1'); put('kurv', { trashedAt: 5 }); put('vaek', { deleted: true });
  for (const id of ['kurv', 'vaek', 'findes-ikke', 'a/b', undefined]) await assert.rejects(flytOpgave(lager, { id, liste: 'Indkøb' }), /findes ikke/);
  await assert.rejects(flytOpgave(lager, { id: 't1', liste: 'Gammel' }), /Listerne hedder: Opgaver, Indkøb/); // i papirkurven
  await assert.rejects(flytOpgave(lager, { id: 't1' }), OpgaveFejl);
  db.put(L('e'), { id: 'e', name: 'indkøb', createdAt: 9, updatedAt: 9, deleted: false });
  await assert.rejects(flytOpgave(lager, { id: 't1', liste: 'Indkøb' }), /hedder det samme/);
  assert.equal(db.read(T('t1')).listId, 'b');
  assert.equal((await flytOpgave(lager, { id: 't1', liste: 'e' })).til, 'indkøb');
});
