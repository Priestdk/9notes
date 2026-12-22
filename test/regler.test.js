/* Firestore-reglerne, prøvet i Googles emulator. Springes over, når den ikke kører.
 * Start den med: firebase emulators:start --only firestore --project demo-9notes
 * og kør: FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 node --test test/regler.test.js */
'use strict';
const { test, before, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Krypto = require('../krypto.js');

const HOST = process.env.FIRESTORE_EMULATOR_HOST;
const opts = { skip: HOST ? false : 'emulatoren kører ikke' };
const PROJECT = 'demo-9notes-regler';
const DB = `projects/${PROJECT}/databases/(default)`;
const base = `http://${HOST}/v1/${DB}/documents`;

const enc = (v) => (v === null ? { nullValue: null }
  : typeof v === 'boolean' ? { booleanValue: v }
    : typeof v === 'number' ? (Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v })
      : typeof v === 'string' ? { stringValue: v }
        : v instanceof Uint8Array ? { bytesValue: Buffer.from(v).toString('base64') }
          : { mapValue: { fields: fields(v) } });
const fields = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, enc(v)]));
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const token = (uid) => `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ sub: uid, user_id: uid, aud: PROJECT, iss: `https://securetoken.google.com/${PROJECT}`, iat: 1, exp: 4e9, firebase: { sign_in_provider: 'google.com' } })}.`;
const headers = (who) => ({ 'content-type': 'application/json', ...(who && { authorization: `Bearer ${who === 'server' ? 'owner' : token(who)}` }) });

// Svarer 'ok', 'nej' (afvist af reglerne) eller kaster ved alt andet.
async function answer(res) {
  if (res.ok || res.status === 404) return 'ok';
  const text = await res.text();
  if (res.status === 403) return 'nej';
  throw new Error(`${res.status} ${text}`);
}
const at = (p) => `${base}/users/anna/${p}`;
const get = async (who, p) => answer(await fetch(at(p), { headers: headers(who) }));
const set = async (who, p, data) => answer(await fetch(at(p), { method: 'PATCH', headers: headers(who), body: JSON.stringify({ fields: fields(data) }) }));
const del = async (who, p) => answer(await fetch(at(p), { method: 'DELETE', headers: headers(who) }));
const list = async (who, store) => answer(await fetch(`${base}/users/anna:runQuery`, {
  method: 'POST', headers: headers(who), body: JSON.stringify({ structuredQuery: { from: [{ collectionId: store }] } }) }));
const yes = async (p, m) => assert.equal(await p, 'ok', m);
const no = async (p, m) => assert.equal(await p, 'nej', m);

const iv = new Uint8Array(12), data = new Uint8Array(40);
const box = { iv, data };
const account = { v: 1, state: 'active', kid: 'k1', recovery: box, code: box };
const rec = (id, more) => ({ v: 1, id, updatedAt: 5, kid: 'k1', iv, data, ...more });
const head = { headIv: iv, head: data };
const OLD = ['notes', 'tasks', 'lists', 'sections'];

before(async () => {
  if (!HOST) return;
  const content = fs.readFileSync(path.join(__dirname, '../firestore.rules'), 'utf8');
  const res = await fetch(`http://${HOST}/emulator/v1/projects/${PROJECT}:securityRules`, { method: 'PUT', body: JSON.stringify({ rules: { files: [{ name: 'firestore.rules', content }] } }) });
  assert.ok(res.ok, await res.text());
});
beforeEach(async () => { if (HOST) await fetch(`http://${HOST}/emulator/v1/${DB}/documents`, { method: 'DELETE' }); });
const locked = () => set('server', 'keys/account', account);

test('før skiftet virker de læsbare noter som i dag', opts, async () => {
  for (const s of OLD) {
    await yes(set('anna', `${s}/x`, { id: 'x', html: 'hej' }), s);
    await yes(get('anna', `${s}/x`)); await yes(list('anna', s)); await yes(del('anna', `${s}/x`));
  }
});

test('andre brugere og folk uden login kan intet læse, skrive eller slette', opts, async () => {
  await locked();
  const all = { 'notes/x': { id: 'x' }, 'tasks/x': { id: 'x' }, 'devices/d': { token: 't' }, 'e_notes/x': rec('x', head), 'e_tasks/x': rec('x'), 'e_lists/x': rec('x'), 'e_sections/x': rec('x'),
    'reminders/x': { v: 1, remindAt: 9, updatedAt: 5, kid: 'k1', iv, data }, 'keys/account': account, 'pairing/p': { v: 1, iv, data, expiresAt: Date.now() + 60000 },
    'bridge/info': { v: 1, publicKey: 'p' }, 'bridge/key': { v: 1, kid: 'k1', epk: 'e', iv, data }, 'sent/x': { at: 1 } };
  for (const [p, d] of Object.entries(all)) {
    await yes(set('server', p, d));
    for (const who of ['bo', null]) {
      await no(get(who, p), p); await no(set(who, p, d), p); await no(del(who, p), p); await no(list(who, p.split('/')[0]), p);
    }
  }
});

test('når kontoen er låst, kan der ikke skrives læsbart, men ryddes op', opts, async () => {
  for (const s of OLD) await set('server', `${s}/x`, { id: 'x' });
  await locked();
  for (const s of OLD) {
    await no(set('anna', `${s}/x`, { id: 'x', html: 'ny' }), s); await no(set('anna', `${s}/y`, { id: 'y' }), s);
    await yes(get('anna', `${s}/x`)); await yes(list('anna', s)); await yes(del('anna', `${s}/x`));
  }
});

test('låste poster skal have præcis de rigtige felter og kontoens nøgle', opts, async () => {
  await no(set('anna', 'e_tasks/x', rec('x')), 'uden konto');
  await locked();
  await yes(set('anna', 'e_notes/x', rec('x', head)));
  await yes(set('anna', 'e_notes/x', rec('x', { ...head, updatedAt: 6 })), 'rettes');
  for (const s of ['e_tasks', 'e_lists', 'e_sections']) {
    await yes(set('anna', `${s}/x`, rec('x')), s); await yes(list('anna', s)); await yes(del('anna', `${s}/x`));
    await no(set('anna', `${s}/x`, rec('x', { text: 'læsbar' })), s);
    await no(set('anna', `${s}/x`, rec('x', head)), s);
  }
  const bad = { 'ekstra felt': { html: 'læsbar' }, 'forkert id': { id: 'y' }, 'gammel nøgle': { kid: 'k0' }, 'tekst i data': { data: 'læsbar' }, 'kort iv': { iv: new Uint8Array(3) }, 'tekst i head': { head: 'læsbar' }, 'tekst i tid': { updatedAt: 'læsbar' }, 'tekst i v': { v: 'læsbar' } };
  for (const [name, b] of Object.entries(bad)) await no(set('anna', 'e_notes/x', rec('x', { ...head, ...b })), name);
  await no(set('anna', 'e_notes/x', rec('x')), 'uden head');
  await no(set('anna', 'e_andet/x', rec('x')), 'ukendt samling');
});

test('en rigtig låst note, opgave og påmindelse fra krypto.js går igennem', opts, async () => {
  const b = await Krypto.open(Krypto.newSecret(), 'anna');
  await set('server', 'keys/account', { ...account, kid: b.kid });
  await yes(set('anna', 'e_notes/n', await b.lockRecord('notes', { id: 'n', html: '<p>hej</p>', createdAt: 1, updatedAt: 2, deleted: false })));
  const task = { id: 't', text: 'x', listId: 'l', done: false, createdAt: 1, updatedAt: 2, deleted: false, remindAt: Date.now() + 1e6 };
  await yes(set('anna', 'e_tasks/t', await b.lockRecord('tasks', task)));
  const r = await b.lockReminder(task, null, 1);
  await yes(set('anna', 'reminders/t', r));
  await no(set('anna', 'reminders/t', { ...r, body: 'læsbar' }));
  await no(set('anna', 'reminders/t', { ...r, remindAt: 'x' }));
  await yes(del('anna', 'reminders/t'));
});

test('kontoen kan oprettes og rettes, men aldrig slettes af en enhed', opts, async () => {
  await yes(get('anna', 'keys/account'), 'findes ikke endnu');
  await no(set('anna', 'keys/account', { ...account, secret: 'hemmelig' }));
  await no(set('anna', 'keys/account', { ...account, state: 'andet' }));
  await no(set('anna', 'keys/account', { ...account, recovery: { ...box, kode: 'læsbar' } }));
  await no(set('anna', 'keys/account', { v: 1, state: 'active', kid: 'k1' }), 'uden gendannelse');
  await yes(set('anna', 'keys/account', { ...account, state: 'moving' }));
  await yes(set('anna', 'keys/account', { ...account, kid: 'k2', previous: box }));
  await no(set('anna', 'keys/account', { ...account, previous: 'læsbar' }));
  await no(del('anna', 'keys/account'));
  await no(set('anna', 'keys/andet', account));
});

test('nøglen til en ny enhed kan ikke hentes, når tiden er gået', opts, async () => {
  const p = { v: 1, iv, data, expiresAt: Date.now() + 600000 };
  await yes(get('anna', 'pairing/ukendt'));
  await yes(set('anna', 'pairing/a', p)); await yes(get('anna', 'pairing/a')); await no(list('anna', 'pairing'));
  await no(set('anna', 'pairing/a', p), 'kan ikke rettes');
  await yes(del('anna', 'pairing/a'));
  await no(set('anna', 'pairing/b', { ...p, expiresAt: Date.now() + 3600000 }), 'for længe');
  await no(set('anna', 'pairing/b', { ...p, kode: 'læsbar' }));
  await yes(set('server', 'pairing/c', { ...p, expiresAt: Date.now() - 1000 }));
  await no(get('anna', 'pairing/c')); await yes(del('anna', 'pairing/c'));
});

test('broen: kun serveren melder sig, og kun brugeren giver og fjerner adgang', opts, async () => {
  await locked();
  await no(set('anna', 'bridge/info', { v: 1, publicKey: 'falsk' }));
  await set('server', 'bridge/info', { v: 1, publicKey: 'p' }); await yes(get('anna', 'bridge/info')); await no(del('anna', 'bridge/info'));
  const k = { v: 1, kid: 'k1', epk: 'e', iv, data };
  await yes(set('anna', 'bridge/key', k)); await yes(get('anna', 'bridge/key'));
  await no(set('anna', 'bridge/key', { ...k, kid: 'k0' })); await no(set('anna', 'bridge/key', { ...k, secret: 'x' }));
  await yes(del('anna', 'bridge/key'));
});

test('enheder kan melde sig til, og sendte påmindelser kan enheden ikke røre', opts, async () => {
  await yes(set('anna', 'devices/d', { token: 't', updatedAt: 1 })); await yes(list('anna', 'devices')); await yes(del('anna', 'devices/d'));
  await no(get('anna', 'sent/x')); await no(set('anna', 'sent/x', { at: 1 }));
});
