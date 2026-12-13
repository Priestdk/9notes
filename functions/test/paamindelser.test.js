/* Funktionen, der sender påmindelser, mod en falsk Firestore og en falsk FCM. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sendDueReminders } from '../src/paamindelser.js';
import { FakeFirestore } from './fake-firestore.js';

const UID = 'u1';
const NOW = 1_000_000_000_000;
const HOUR = 3600_000;

function fakeMessaging(bad = [], code = 'messaging/registration-token-not-registered') {
  const calls = [];
  return {
    calls,
    async sendEachForMulticast(msg) {
      calls.push(structuredClone(msg));
      await new Promise((r) => setTimeout(r, 5)); // som et rigtigt netværkskald
      return { responses: msg.tokens.map((t) => (bad.includes(t)
        ? { success: false, error: { code } }
        : { success: true })) };
    },
  };
}

function setup({ devices = ['tokA', 'tokB'], task = {}, list = {} } = {}) {
  const db = new FakeFirestore();
  db.put(`users/${UID}/lists/l1`, { id: 'l1', name: 'Opgaver', createdAt: 1, updatedAt: 1, deleted: false, ...list });
  db.put(`users/${UID}/tasks/t1`, { id: 't1', text: 'Ring til tandlægen', done: false, listId: 'l1', createdAt: 1, updatedAt: 1, deleted: false, remindAt: NOW - 60_000, ...task });
  devices.forEach((token, i) => db.put(`users/${UID}/devices/d${i}`, { token, updatedAt: 1 }));
  return db;
}

const run = (db, messaging, now = NOW) => sendDueReminders({ db, messaging, uid: UID, now });

test('sender forfaldne påmindelser til alle enheder', async () => {
  const db = setup(); const m = fakeMessaging();
  await run(db, m);
  assert.equal(m.calls.length, 1);
  assert.deepEqual(m.calls[0].tokens.sort(), ['tokA', 'tokB']);
  assert.equal(m.calls[0].data.body, 'Ring til tandlægen');
  assert.equal(m.calls[0].data.title, 'Påmindelse');
  assert.equal(m.calls[0].data.taskId, 't1');
  assert.equal(m.calls[0].data.listId, 'l1');
  assert.equal(db.read(`users/${UID}/sent/t1_${NOW - 60_000}`).notified, true);
});

test('sender ikke fremtidige påmindelser', async () => {
  const db = setup({ task: { remindAt: NOW + 60_000 } }); const m = fakeMessaging();
  await run(db, m);
  assert.equal(m.calls.length, 0);
});

test('sender ikke igen, når sent findes', async () => {
  const db = setup(); const m = fakeMessaging();
  await run(db, m);
  await run(db, m, NOW + 15 * 60_000);
  assert.equal(m.calls.length, 1);
});

test('springer færdige opgaver over', async () => {
  const db = setup({ task: { done: true } }); const m = fakeMessaging();
  await run(db, m);
  assert.equal(m.calls.length, 0);
});

test('springer opgaver i papirkurven og i slettede lister over', async () => {
  for (const opts of [{ task: { trashedAt: 5 } }, { task: { deleted: true } }, { list: { trashedAt: 5 } }]) {
    const db = setup(opts); const m = fakeMessaging();
    await run(db, m);
    assert.equal(m.calls.length, 0, JSON.stringify(opts));
  }
});

// Serveren kører hvert minut; et vindue på en time holder antallet af læsninger nede.
test('ignorerer påmindelser ældre end en time', async () => {
  const remindAt = NOW - HOUR - 60_000;
  const db = setup({ task: { remindAt } }); const m = fakeMessaging();
  await run(db, m);
  assert.equal(m.calls.length, 0);
  assert.equal(db.read(`users/${UID}/sent/t1_${remindAt}`), undefined); // læses slet ikke
});

test('to samtidige kørsler sender kun én gang', async () => {
  const db = setup(); const m = fakeMessaging();
  await Promise.all([run(db, m), run(db, m)]);
  assert.equal(m.calls.length, 1);
});

test('midlertidig FCM-fejl prøves igen ved næste kørsel', async () => {
  const db = setup(); const m = fakeMessaging(['tokA', 'tokB'], 'messaging/internal-error');
  await run(db, m);
  assert.equal(db.read(`users/${UID}/sent/t1_${NOW - 60_000}`), undefined);
  assert.ok(db.read(`users/${UID}/devices/d0`)); // ikke slettet ved midlertidig fejl
  await run(db, fakeMessaging(), NOW + 15 * 60_000);
  assert.equal(db.read(`users/${UID}/sent/t1_${NOW - 60_000}`).notified, true);
});

test('sletter ugyldige tokens', async () => {
  const db = setup(); const m = fakeMessaging(['tokA']);
  await run(db, m);
  assert.equal(db.read(`users/${UID}/devices/d0`), undefined);
  assert.ok(db.read(`users/${UID}/devices/d1`));
});

test('uden enheder noteres påmindelsen som sendt', async () => {
  const db = setup({ devices: [] }); const m = fakeMessaging();
  await run(db, m);
  assert.equal(m.calls.length, 0);
  assert.equal(db.read(`users/${UID}/sent/t1_${NOW - 60_000}`).notified, false);
});

test('opgaven ændres ikke', async () => {
  const db = setup(); const before = db.read(`users/${UID}/tasks/t1`);
  await run(db, fakeMessaging());
  assert.deepEqual(db.read(`users/${UID}/tasks/t1`), before);
});

test('sender en påmindelse, der er under en time gammel', async () => {
  const db = setup({ task: { remindAt: NOW - HOUR + 60_000 } }); const m = fakeMessaging();
  await run(db, m);
  assert.equal(m.calls.length, 1);
});
