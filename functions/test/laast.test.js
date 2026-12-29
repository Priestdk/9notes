/* Broen og påmindelserne, når noterne er låst. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Krypto from '../src/krypto.cjs';
import { FakeFirestore } from './fake-firestore.js';
import { aabnLager, meldBroen, offentligNoegle, OpgaveFejl } from '../src/lager.js';
import { opretOpgave, visOpgaver, sletOpgave } from '../src/opgaver.js';
import { opretNote, visNoter, laesNote, tilfoejTilNote } from '../src/noter.js';
import { retNote, flytNote } from '../src/noter.js';
import { flytOpgave } from '../src/lister.js';
import { sendDueReminders } from '../src/paamindelser.js';

const UID = 'u1';
const P = (s) => `users/${UID}/${s}`;
const FUTURE = Date.now() + 86400_000;

async function setup({ access = true, state = 'active' } = {}) {
  const db = new FakeFirestore();
  const pair = await Krypto.newBridgePair();
  const secret = Krypto.newSecret();
  const box = await Krypto.open(secret, UID);
  db.put(P('keys/account'), { v: 1, state, kid: box.kid });
  if (access) db.put(P('bridge/key'), await Krypto.sealForBridge(pair.publicKey, UID, secret));
  const put = async (store, rec) => db.put(P(`e_${store}/${rec.id}`), await box.lockRecord(store, rec));
  await put('lists', { id: 'l1', name: 'Opgaver', createdAt: 1, updatedAt: 1, deleted: false });
  await put('tasks', { id: 't1', text: 'Vand blomster', done: false, listId: 'l1', createdAt: 1, updatedAt: 1, deleted: false, remindAt: FUTURE });
  db.put(P('reminders/t1'), await box.lockReminder({ id: 't1', updatedAt: 1, text: 'Vand blomster', listId: 'l1', remindAt: FUTURE }, null, 1));
  await put('notes', { id: 'n1', html: '<h1>Rejse</h1><p>Pas</p>', createdAt: 1, updatedAt: 5, deleted: false, aiEdit: true, nyt: 7 });
  await put('notes', { id: 'n2', html: '<p>Arkiveret</p>', createdAt: 1, updatedAt: 6, deleted: false, aiEdit: true, archivedAt: 6 });
  const open = () => aabnLager({ db, uid: UID, privateKey: pair.privateKey });
  const read = async (store, id) => box.unlockRecord(store, db.read(P(`e_${store}/${id}`)));
  return { db, pair, box, secret, open, read };
}

test('kopien af krypto.js er ens med originalen', () => {
  const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
  assert.equal(read('../src/krypto.cjs'), read('../../krypto.js'));
});

test('med adgang kan alle værktøjer det samme som før, og intet ligger læsbart', async () => {
  const s = await setup();
  assert.deepEqual((await visOpgaver(await s.open())).lister.map((l) => [l.navn, l.opgaver.map((o) => o.tekst)]), [['Opgaver', ['Vand blomster']]]);
  const o = await opretOpgave(await s.open(), { tekst: 'Køb billet' });
  assert.equal((await s.read('tasks', o.id)).text, 'Køb billet');
  const n = await opretNote(await s.open(), { titel: 'Hemmelig plan', indhold: 'Første linje' });
  assert.equal((await s.read('notes', n.id)).html, '<h1>Hemmelig plan</h1><p>Første linje</p>');
  const list = await visNoter(await s.open());
  assert.deepEqual(list.noter.map((x) => [x.titel, x.uddrag]), [['Hemmelig plan', 'Første linje'], ['Rejse', 'Pas']]);
  assert.equal((await laesNote(await s.open(), { id: 'n1' })).tekst, 'Rejse\nPas');
  await tilfoejTilNote(await s.open(), { id: 'n1', indhold: 'Kamera', placering: 'bund' });
  const note = await s.read('notes', 'n1');
  assert.equal(note.html, '<h1>Rejse</h1><p>Pas</p><p>Kamera</p>');
  assert.equal(note.nyt, 7, 'ukendte felter bevares');
  const all = JSON.stringify([...s.db.store], (k, v) => (ArrayBuffer.isView(v) ? Buffer.from(v).toString('latin1') : v));
  assert.doesNotMatch(all, /billet|Hemmelig|Kamera|Vand|Rejse/);
  assert.ok(![...s.db.store.keys()].some((p) => /\/(notes|tasks|lists)\//.test(p)));
});

test('uden adgang, med en forkert nøgle og efter et nøgleskift svarer broen, at den skal slås til', async () => {
  const a = await setup({ access: false });
  await assert.rejects(a.open(), (e) => e instanceof OpgaveFejl && /Fortrolighed/.test(e.message));
  const b = await setup();
  const other = await Krypto.newBridgePair();
  await assert.rejects(aabnLager({ db: b.db, uid: UID, privateKey: other.privateKey }), OpgaveFejl);
  b.db.put(P('keys/account'), { v: 1, state: 'active', kid: 'enanden' });
  await assert.rejects(b.open(), OpgaveFejl);
});

test('mens noterne låses, eller begynder det midt i et kald, skrives intet', async () => {
  const s = await setup({ state: 'moving' });
  await assert.rejects(s.open(), /ved at blive låst/);
  const db = new FakeFirestore();
  db.put(P('lists/l1'), { id: 'l1', name: 'Opgaver', createdAt: 1, updatedAt: 1, deleted: false });
  const lager = await aabnLager({ db, uid: UID });
  db.put(P('keys/account'), { v: 1, state: 'moving', kid: 'x' });
  await assert.rejects(opretOpgave(lager, { tekst: 'For sent' }), /ved at blive låst/);
  await assert.rejects(opretNote(lager, { indhold: 'For sent' }), /ved at blive låst/);
  assert.deepEqual([...db.store.keys()].sort(), [P('keys/account'), P('lists/l1')]);
});

test('fjernes adgangen midt i et kald, skrives intet', async () => {
  const s = await setup();
  const lager = await s.open();
  s.db.store.delete(P('bridge/key'));
  await assert.rejects(tilfoejTilNote(lager, { id: 'n1', indhold: 'x' }), OpgaveFejl);
  assert.equal((await s.read('notes', 'n1')).updatedAt, 5);
});

test('en låst note, der bliver for stor, afvises uden ændringer', async () => {
  const s = await setup();
  s.db.put(P('e_notes/n1'), await s.box.lockRecord('notes', { id: 'n1', html: `<p>${'x'.repeat(1_040_000)}</p>`, createdAt: 1, updatedAt: 5, deleted: false, aiEdit: true }));
  await assert.rejects(tilfoejTilNote(await s.open(), { id: 'n1', indhold: 'y'.repeat(9000) }), /for stor/);
  assert.equal((await s.read('notes', 'n1')).updatedAt, 5);
});

test('broen melder sin offentlige nøgle, så appen kan vise valget', async () => {
  const { db, pair } = await setup();
  assert.equal(offentligNoegle(pair.privateKey), pair.publicKey);
  await meldBroen({ db, uid: UID, privateKey: pair.privateKey });
  assert.deepEqual(db.read(P('bridge/info')), { v: 1, publicKey: pair.publicKey });
});

test('en låst påmindelse sendes låst, kun én gang, og enheden kan låse den op', async () => {
  const s = await setup();
  const now = FUTURE + 1000;
  s.db.put(P('devices/d1'), { token: 'tok', updatedAt: 1 });
  // Midt i skiftet findes den også læsbart.
  s.db.put(P('tasks/t1'), { id: 't1', text: 'Vand blomster', done: false, listId: 'l1', deleted: false, remindAt: FUTURE });
  const calls = [];
  const messaging = { async sendEachForMulticast(m) { calls.push(m); return { responses: m.tokens.map(() => ({ success: true })) }; } };
  for (let i = 0; i < 2; i++) await sendDueReminders({ db: s.db, messaging, uid: UID, now });
  assert.equal(calls.length, 1);
  const d = calls[0].data;
  assert.ok(Object.values(d).every((v) => typeof v === 'string'));
  assert.doesNotMatch(JSON.stringify(d), /Vand/);
  assert.deepEqual(await s.box.unlockReminder(d.taskId, { v: Number(d.v), kid: d.kid, updatedAt: Number(d.updatedAt), iv: Krypto.fromB64(d.iv), data: Krypto.fromB64(d.data) }),
    { text: 'Vand blomster', listId: 'l1' });
});

test('låst: rettelser, kopien og en ny opgaves påmindelse ligger låst', async () => {
  const s = await setup();
  const iso = (t) => new Date(t).toISOString();
  await retNote(await s.open(), { id: 'n1', aendret: iso(5), gammel: 'Pas', ny: 'Visum' });
  const note = await s.read('notes', 'n1');
  assert.deepEqual([note.html, note.nyt], ['<h1>Rejse</h1><p>Visum</p>', 7]);
  const kopi = [...s.db.store.keys()].filter((p) => p.startsWith(P('e_notes/')) && !/n[12]$/.test(p));
  assert.equal(kopi.length, 1);
  assert.match((await s.read('notes', kopi[0].split('/').at(-1))).html, /^<h1>Rejse \(før/);
  await flytNote(await s.open(), { id: 'n2', arkiveret: false });
  assert.equal((await s.read('notes', 'n2')).archivedAt, null);

  const o = await opretOpgave(await s.open(), { tekst: 'Vand kaktus', paamindelse: '2099-01-01T08:00' });
  assert.equal((await s.box.unlockReminder(o.id, s.db.read(P(`reminders/${o.id}`)))).text, 'Vand kaktus');
  const all = JSON.stringify([...s.db.store], (k, v) => (ArrayBuffer.isView(v) ? Buffer.from(v).toString('latin1') : v));
  assert.doesNotMatch(all, /Visum|kaktus|Rejse|Claudes/);
});

test('låst: en slettet opgave ligger låst i papirkurven, og dens påmindelse er væk', async () => {
  const s = await setup();
  assert.ok(s.db.read(P('reminders/t1')));
  assert.equal((await sletOpgave(await s.open(), { id: 't1' })).tekst, 'Vand blomster');
  const t = await s.read('tasks', 't1');
  assert.ok(t.trashedAt && t.updatedAt > 1);
  assert.deepEqual([t.text, t.listId, t.remindAt], ['Vand blomster', 'l1', FUTURE]);
  assert.equal(s.db.read(P('reminders/t1')), undefined);
  const all = JSON.stringify([...s.db.store], (k, v) => (ArrayBuffer.isView(v) ? Buffer.from(v).toString('latin1') : v));
  assert.doesNotMatch(all, /Vand/);
});

test('låst: en flyttet opgave beholder sin påmindelse', async () => {
  const s = await setup();
  s.db.put(P('e_lists/l2'), await s.box.lockRecord('lists', { id: 'l2', name: 'Haven', createdAt: 2, updatedAt: 2, deleted: false }));
  assert.equal((await flytOpgave(await s.open(), { id: 't1', liste: 'Haven' })).fra, 'Opgaver');
  assert.deepEqual([(await s.read('tasks', 't1')).listId, (await s.read('tasks', 't1')).remindAt], ['l2', FUTURE]);
  assert.deepEqual(await s.box.unlockReminder('t1', s.db.read(P('reminders/t1'))), { text: 'Vand blomster', listId: 'l2' });
  const all = JSON.stringify([...s.db.store], (k, v) => (ArrayBuffer.isView(v) ? Buffer.from(v).toString('latin1') : v));
  assert.doesNotMatch(all, /Vand|Haven/);
});
