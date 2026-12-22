// Kør med: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const K = require('../krypto.js');

const UID = 'bruger-1';
const NOTE = { id: 'n1', createdAt: 1, updatedAt: 1000, deleted: false, html: '<h1>Æblekage</h1><p>Smør &amp; sukker</p>', pinned: true, sectionId: 's1', nytFelt: [1, { a: null }] };

test('en post låses og låses op uændret, også ukendte felter', async () => {
  const box = await K.open(K.newSecret(), UID);
  const doc = await box.lockRecord('notes', NOTE);
  assert.deepStrictEqual(Object.keys(doc).sort(), ['data', 'head', 'headIv', 'id', 'iv', 'kid', 'updatedAt', 'v']);
  assert.deepStrictEqual(await box.unlockRecord('notes', doc), NOTE);
  assert.doesNotMatch(Buffer.from(doc.data).toString('latin1') + Buffer.from(doc.head).toString('latin1'), /blekage|sukker/);
});

test('kun noter har et hoved, og hovedet har titel, uddrag og tilstand', async () => {
  const box = await K.open(K.newSecret(), UID);
  assert.ok(!('head' in await box.lockRecord('tasks', { id: 't1', updatedAt: 5, text: 'Ring' })));
  const head = await box.unlockHead(await box.lockRecord('notes', NOTE));
  assert.strictEqual(head.title, 'Æblekage');
  assert.strictEqual(head.text, 'Smør & sukker');
  assert.strictEqual(head.pinned, true);
  assert.strictEqual(head.sectionId, 's1');
});

test('samme post låses forskelligt hver gang', async () => {
  const box = await K.open(K.newSecret(), UID);
  const [a, b] = [await box.lockRecord('tasks', { id: 't', updatedAt: 1 }), await box.lockRecord('tasks', { id: 't', updatedAt: 1 })];
  assert.notDeepStrictEqual(a.iv, b.iv);
  assert.notDeepStrictEqual(a.data, b.data);
});

test('ombyttede dokumenter, rettet tidspunkt, forkert lager, konto og nøgle afvises', async () => {
  const secret = K.newSecret();
  const box = await K.open(secret, UID);
  const doc = await box.lockRecord('notes', NOTE);
  await assert.rejects(box.unlockRecord('notes', { ...doc, id: 'n2' }));
  await assert.rejects(box.unlockRecord('notes', { ...doc, updatedAt: 2000 }));
  await assert.rejects(box.unlockRecord('tasks', doc));
  await assert.rejects(box.unlockRecord('notes', { ...doc, iv: doc.headIv, data: doc.head }));
  await assert.rejects((await K.open(secret, 'bruger-2')).unlockRecord('notes', doc));
  await assert.rejects((await K.open(K.newSecret(), UID)).unlockRecord('notes', { ...doc }));
  const bad = Uint8Array.from(doc.data); bad[3] ^= 1;
  await assert.rejects(box.unlockRecord('notes', { ...doc, data: bad }));
});

test('samme nøgle giver samme kid, en anden nøgle en anden', async () => {
  const s = K.newSecret();
  assert.strictEqual((await K.open(s, UID)).kid, (await K.open(s, UID)).kid);
  assert.notStrictEqual((await K.open(s, UID)).kid, (await K.open(K.newSecret(), UID)).kid);
});

test('koderne har de rigtige længder og grupper', () => {
  assert.match(K.formatCode(K.newCode('recovery')), /^([0-9A-HJKMNP-TV-Z]{4}-){6}[0-9A-HJKMNP-TV-Z]{4}$/);
  assert.match(K.formatCode(K.newCode('pairing')), /^([0-9A-HJKMNP-TV-Z]{4}-){4}[0-9A-HJKMNP-TV-Z]{4}$/);
});

test('store og små bogstaver, mellemrum, bindestreger og forvekslinger er ligegyldige', () => {
  const code = K.newCode('recovery');
  assert.deepStrictEqual(K.parseCode(` ${K.formatCode(code).toLowerCase().replaceAll('-', ' – ')} `), { type: 'recovery', code });
  const p = '01'.repeat(10);
  assert.deepStrictEqual(K.parseCode('oI'.repeat(5) + 'Ol'.repeat(5)), { type: 'pairing', code: p });
});

test('kontroltegnet fanger enhver enkelt tastefejl og ombyttede nabotegn', () => {
  const code = K.newCode('recovery');
  for (let i = 0; i < code.length; i++) for (const c of K.ALPHABET) {
    if (c !== code[i]) assert.strictEqual(K.parseCode(code.slice(0, i) + c + code.slice(i + 1)).error, 'typo');
  }
  let missed = 0;
  for (let i = 0; i < 27; i++) {
    const s = code.slice(0, i) + code[i + 1] + code[i] + code.slice(i + 2);
    if (s !== code && !K.parseCode(s).error) missed++;
  }
  assert.ok(missed <= 1, `${missed} ombytninger slap igennem`);
  assert.strictEqual(K.parseCode('ABC').error, 'length');
  assert.strictEqual(K.parseCode(`${code.slice(0, 27)}U`).error, 'typo');
});

test('nøglen kan låses med en kode og kun åbnes med den', async () => {
  const code = K.newCode('recovery'), secret = K.newSecret();
  const sealed = await K.sealWithCode(code, UID, 'recovery', secret);
  assert.strictEqual(await K.unsealWithCode(code, UID, 'recovery', sealed), secret);
  await assert.rejects(K.unsealWithCode(K.newCode('recovery'), UID, 'recovery', sealed));
  await assert.rejects(K.unsealWithCode(code, UID, 'pairing', sealed));
  await assert.rejects(K.unsealWithCode(code, 'bruger-2', 'recovery', sealed));
});

test('pairingId afslører ikke koden og er det samme på begge enheder', async () => {
  const code = K.newCode('pairing');
  const id = await K.pairingId(code, UID);
  assert.match(id, /^[0-9a-f]{32}$/);
  assert.strictEqual(id, await K.pairingId(code, UID));
  assert.notStrictEqual(id, await K.pairingId(K.newCode('pairing'), UID));
});

test('nøglen til broen kan kun åbnes med broens private nøgle', async () => {
  const pair = await K.newBridgePair(), other = await K.newBridgePair(), secret = K.newSecret();
  const doc = await K.sealForBridge(pair.publicKey, UID, secret);
  assert.deepStrictEqual(Object.keys(doc).sort(), ['data', 'epk', 'iv', 'kid', 'v']);
  assert.strictEqual(await K.unsealForBridge(pair.privateKey, UID, doc), secret);
  await assert.rejects(K.unsealForBridge(other.privateKey, UID, doc));
  await assert.rejects(K.unsealForBridge(pair.privateKey, 'bruger-2', doc));
});

test('påmindelse: kun for en levende, åben opgave i en levende liste og højst en time gammel', async () => {
  const box = await K.open(K.newSecret(), UID);
  const task = { id: 't1', updatedAt: 7, text: 'Ring til tandlægen', listId: 'l1', remindAt: 5000, done: false };
  const list = { id: 'l1' };
  const doc = await box.lockReminder(task, list, 1000);
  assert.deepStrictEqual(Object.keys(doc).sort(), ['data', 'iv', 'kid', 'remindAt', 'updatedAt', 'v']);
  assert.deepStrictEqual(await box.unlockReminder('t1', doc), { text: 'Ring til tandlægen', listId: 'l1' });
  for (const [t, l, now] of [[{ ...task, done: true }, list, 1], [{ ...task, trashedAt: 1 }, list, 1], [{ ...task, deleted: true }, list, 1],
    [task, { id: 'l1', trashedAt: 1 }, 1], [task, list, 5000 + 60 * 60_000], [{ ...task, remindAt: null }, list, 1]]) assert.strictEqual(await box.lockReminder(t, l, now), null);
});

test('en lang påmindelse holder sig under grænsen for push', async () => {
  const box = await K.open(K.newSecret(), UID);
  for (const s of ['æ', '"', '語', '😀', '\n', '\u0001']) {
    const doc = await box.lockReminder({ id: 't1', updatedAt: 7, text: s.repeat(9000), listId: 'l1', remindAt: 5000 }, null, 1);
    assert.ok(Buffer.from(doc.data).toString('base64').length < 3400, s);
    const { text } = await box.unlockReminder('t1', doc);
    assert.ok(text.length <= 501 && text.isWellFormed(), s);
  }
});

test('størrelsen på et låst dokument kan måles', async () => {
  const box = await K.open(K.newSecret(), UID);
  const doc = await box.lockRecord('notes', { ...NOTE, html: 'x'.repeat(K.MAX_DOC) });
  assert.ok(K.docSize(doc) > K.MAX_DOC);
  assert.ok(K.docSize(await box.lockRecord('notes', NOTE)) < 2000);
});

test('en post fra en nyere version afvises med en kode', async () => {
  const box = await K.open(K.newSecret(), UID);
  await assert.rejects(box.unlockRecord('notes', { ...await box.lockRecord('notes', NOTE), v: 2 }), { code: 'newer' });
});

test('en påmindelse, der sendes op op til en time for sent, bliver liggende, så serveren kan sende den', async () => {
  const box = await K.open(K.newSecret(), UID);
  const now = 1e12, at = (remindAt) => box.lockReminder({ id: 't', updatedAt: 1, text: 'x', remindAt }, null, now);
  assert.ok(await at(now - 1000));
  assert.ok(await at(now - 59 * 60_000));
  assert.equal(await at(now - 61 * 60_000), null);
});
