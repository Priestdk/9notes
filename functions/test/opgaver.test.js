import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { FakeFirestore } from './fake-firestore.js';
import { laesbartLager } from '../src/lager.js';
import { opretOpgave, visOpgaver, markerFaerdig, OpgaveFejl } from '../src/opgaver.js';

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

  const aendret = new Date(1).toISOString();
  const alle = await visOpgaver(laesbartLager(db, UID));
  assert.deepEqual(alle, {
    lister: [
      { id: 'b', navn: 'Opgaver', opgaver: [{ id: 't1', tekst: 't1', detaljer: 'noget', aendret }, { id: 't3', tekst: 't3', aendret }] },
      { id: 'a', navn: 'Indkøb', opgaver: [{ id: 't7', tekst: 't7', aendret }] },
    ],
  });
  const en = await visOpgaver(laesbartLager(db, UID), { liste: 'indkøb' });
  assert.deepEqual(en.lister.map((l) => l.navn), ['Indkøb']);
  await assert.rejects(visOpgaver(laesbartLager(db, UID), { liste: 'Findes ikke' }), OpgaveFejl);
});

test('marker_faerdig sætter done og en nyere updatedAt og rører intet andet', async () => {
  const db = nyDb();
  const { id } = await opretOpgave(laesbartLager(db, UID), { tekst: 'Betal husleje', detaljer: 'inden den 1.' });
  const foer = db.read(T(id));
  await new Promise((r) => setTimeout(r, 5));
  const r = await markerFaerdig(laesbartLager(db, UID), { id });
  assert.equal(r.faerdig, true);
  const efter = db.read(T(id));
  assert.equal(efter.done, true);
  assert.ok(efter.updatedAt > foer.updatedAt); // ellers henter enhederne ikke ændringen
  assert.deepEqual({ ...efter, done: foer.done, updatedAt: foer.updatedAt }, foer);
  assert.match((await markerFaerdig(laesbartLager(db, UID), { id })).bemaerkning, /allerede/);
});

test('marker_faerdig afviser ukendte, slettede og ugyldige id\'er', async () => {
  const db = nyDb();
  db.put(T('slettet'), { id: 'slettet', text: 'x', done: false, listId: 'b', createdAt: 1, updatedAt: 1, deleted: false, trashedAt: 2 });
  for (const id of ['findes-ikke', 'slettet']) {
    await assert.rejects(markerFaerdig(laesbartLager(db, UID), { id }), /findes ikke/);
  }
  for (const id of ['', 'a/b', '../lists/a', 'x'.repeat(200), undefined]) {
    await assert.rejects(markerFaerdig(laesbartLager(db, UID), { id }), /Ugyldigt opgave-id/);
  }
  assert.equal(db.read(L('a')).name, 'Indkøb');
});
