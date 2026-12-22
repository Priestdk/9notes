// Kør med: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const K = require('../krypto.js');
const Laas = require('../laas.js');
const { Sky, Enhed, OLD } = require('./fake-sky.js');

const UID = 'bruger-1';
const FUTURE = Date.now() + 86400_000;
const DATA = {
  notes: [
    { id: 'n1', createdAt: 1, updatedAt: 10, deleted: false, html: '<h1>Fransk</h1><p>Bonjour &amp; merci</p>', pinned: true },
    { id: 'n2', createdAt: 2, updatedAt: 11, deleted: false, html: '<p>Hemmelig opskrift</p>', sectionId: 's1', order: 3.5 },
    { id: 'n3', createdAt: 3, updatedAt: 12, deleted: true, html: '' },
  ],
  tasks: [
    { id: 't1', createdAt: 1, updatedAt: 20, deleted: false, text: 'Køb mælk', done: false, listId: 'l1', remindAt: FUTURE },
    { id: 't2', createdAt: 1, updatedAt: 21, deleted: false, text: 'Gammel', done: true, listId: 'l1', remindAt: 5 },
  ],
  lists: [{ id: 'l1', createdAt: 1, updatedAt: 30, deleted: false, name: 'Opgaver' }],
  sections: [{ id: 's1', createdAt: 1, updatedAt: 40, deleted: false, name: 'Mad' }],
};
const clone = (x) => structuredClone(x);
function legacySky(data = DATA) {
  const sky = new Sky();
  for (const s of OLD) for (const r of data[s] || []) sky.put(`${s}/${r.id}`, r);
  return sky;
}
const laas = (enhed, cloud, extra) => Laas.create({ uid: UID, cloud, app: enhed.app, local: enhed.local, ...extra });

// Alt i skyen, låst op med enhedens nøgle.
async function unlocked(l, sky) {
  const out = {};
  for (const s of OLD) {
    out[s] = {};
    for (const { id, data } of sky.entries(`e_${s}`)) out[s][id] = await l.read(s, data);
  }
  return out;
}
const byId = (data) => Object.fromEntries(OLD.map((s) => [s, Object.fromEntries((data[s] || []).map((r) => [r.id, r]))]));
const plainText = (sky) => [...sky.docs.values()].map((d) => JSON.stringify(d, (k, v) => (ArrayBuffer.isView(v) ? Buffer.from(v).toString('latin1') : v))).join('\n');

// Hele skiftet: kode, konto, flytning.
async function lockAll(enhed, sky, dev = sky.device()) {
  const l = laas(enhed, dev);
  assert.strictEqual((await l.status()).state, 'legacy');
  const code = await l.begin();
  assert.ok(await l.register());
  assert.deepStrictEqual((await l.status()).todo, ['move']);
  await l.finish();
  return { l, code };
}

/* ---------- Tilstande ---------- */
test('ny konto uden data skal have en kode, før noget sendes', async () => {
  const sky = new Sky(), l = laas(new Enhed(), sky.device());
  assert.strictEqual((await l.status()).state, 'new');
  const code = await l.begin();
  assert.strictEqual(sky.docs.size, 0, 'intet i skyen, før koden er bekræftet');
  assert.strictEqual(await l.begin(), code, 'samme kode, hvis vinduet åbnes igen');
  assert.ok(l.confirms(code, code.slice(-4).toLowerCase()) && !l.confirms(code, '0'));
  await l.register();
  assert.deepStrictEqual(await l.status().then(({ state, todo }) => ({ state, todo })), { state: 'ready', todo: [] });
  assert.strictEqual(sky.read('keys/account').state, 'active');
});

test('en enhed uden nøgle er på pause, og en med nøgle stopper, hvis kontoen mangler i skyen', async () => {
  const sky = legacySky(), a = new Enhed(DATA);
  const { l } = await lockAll(a, sky);
  assert.strictEqual((await laas(new Enhed(), sky.device()).status()).state, 'needKey');
  sky.drop('keys/account');
  for (const r of DATA.notes) sky.put(`notes/${r.id}`, r);
  assert.strictEqual((await l.status()).state, 'lost');
});

/* ---------- Skiftet ---------- */
test('skiftet låser alt, sletter den læsbare kopi og ændrer intet på enheden', async () => {
  const sky = legacySky(), a = new Enhed(DATA);
  const { l } = await lockAll(a, sky);
  assert.deepStrictEqual((await l.status()).todo, []);
  assert.deepStrictEqual(await unlocked(l, sky), byId(DATA));
  for (const s of OLD) assert.strictEqual(sky.entries(s).length, 0, s);
  for (const s of OLD) assert.deepStrictEqual(await a.app.getAll(s), DATA[s]);
  assert.doesNotMatch(plainText(sky), /Fransk|Bonjour|opskrift|mælk|Opgaver|Mad/);
  assert.deepStrictEqual(sky.entries('reminders').map((r) => r.id), ['t1']);
});

test('afbrydes skiftet efter en hvilken som helst skrivning, går intet tabt, og det gøres færdigt næste gang', async () => {
  let runs = 0;
  for (let n = 0; ; n++) {
    const sky = legacySky(), a = new Enhed(DATA);
    const first = laas(a, sky.device({ writes: n }));
    await first.status();
    await first.begin();
    let done = true;
    try { if (!(await first.register())) assert.fail(); await first.status(); await first.finish(); } catch (e) { assert.strictEqual(e.code, 'unavailable'); done = false; }
    // Alt findes stadig enten læsbart eller låst i skyen.
    if (sky.read('keys/account')) {
      const probe = laas(a, sky.device());
      await probe.status();
      const locked = await unlocked(probe, sky);
      for (const s of OLD) for (const r of DATA[s]) assert.deepStrictEqual(locked[s][r.id] ?? sky.read(`${s}/${r.id}`), r, `${n}: ${r.id}`);
    }
    // Næste start.
    const again = laas(a, sky.device());
    let st = await again.status();
    if (st.state === 'legacy') { await again.begin(); await again.register(); st = await again.status(); }
    assert.strictEqual(st.state, 'ready');
    await again.finish();
    assert.deepStrictEqual((await again.status()).todo, []);
    assert.deepStrictEqual(await unlocked(again, sky), byId(DATA));
    assert.strictEqual(OLD.flatMap((s) => sky.entries(s)).length, 0);
    runs++;
    if (done) break;
  }
  assert.ok(runs > 15, `${runs} afbrydelser prøvet`);
});

test('nyere lokale poster og poster, der kun er i skyen, kommer begge med', async () => {
  const sky = legacySky();
  const mine = clone(DATA);
  mine.notes[0] = { ...mine.notes[0], updatedAt: 99, html: '<p>Rettet uden net</p>' };
  mine.notes.push({ id: 'ny', createdAt: 5, updatedAt: 98, deleted: false, html: '<p>Kun her</p>' });
  mine.tasks = [];
  const { l } = await lockAll(new Enhed(mine), sky);
  const got = await unlocked(l, sky);
  assert.strictEqual(got.notes.n1.html, '<p>Rettet uden net</p>');
  assert.strictEqual(got.notes.ny.html, '<p>Kun her</p>');
  assert.strictEqual(Object.keys(got.tasks).length, 2);
});

test('to enheder begynder samtidig: den ene vinder, den anden beder om godkendelse', async () => {
  const sky = legacySky();
  const [a, b] = [laas(new Enhed(DATA), sky.device()), laas(new Enhed(DATA), sky.device())];
  await Promise.all([a.status(), b.status()]);
  await Promise.all([a.begin(), b.begin()]);
  const won = await Promise.all([a.register(), b.register()]);
  assert.deepStrictEqual([...won].sort(), [false, true]);
  const [winner, loser] = won[0] ? [a, b] : [b, a];
  assert.strictEqual((await loser.status()).state, 'needKey');
  await winner.status(); await winner.finish();
  assert.deepStrictEqual(await unlocked(winner, sky), byId(DATA));
});

test('to vinduer på samme enhed skifter samtidig uden at miste noget', async () => {
  const sky = legacySky(), e = new Enhed(DATA);
  const [a, b] = [laas(e, sky.device()), laas(e, sky.device())];
  await a.status();
  await a.begin(); await a.register();
  await Promise.all([a.status(), b.status()]);
  await Promise.all([a.finish(), b.finish()]);
  assert.deepStrictEqual(await unlocked(a, sky), byId(DATA));
  assert.deepStrictEqual((await b.status()).todo, []);
});

test('noget nyt i de gamle samlinger undervejs kommer med og bliver ikke slettet ulæst', async () => {
  const sky = legacySky(), dev = sky.device();
  const l = laas(new Enhed(DATA), dev);
  await l.status(); await l.begin(); await l.register(); await l.status();
  let lists = 0;
  const list = dev.list;
  dev.list = async (s) => {
    // Efter første gennemlæsning skriver serveren (uden om reglerne) en ny og en rettet post.
    if (++lists === 5) {
      sky.put('notes/sen', { id: 'sen', createdAt: 1, updatedAt: 500, deleted: false, html: '<p>Sen</p>' });
      sky.put('notes/n1', { ...DATA.notes[0], updatedAt: 501, html: '<p>Rettet sent</p>' });
    }
    return list(s);
  };
  await l.finish();
  const got = await unlocked(l, sky);
  assert.strictEqual(got.notes.sen.html, '<p>Sen</p>');
  assert.strictEqual(got.notes.n1.html, '<p>Rettet sent</p>');
  assert.strictEqual(sky.entries('notes').length, 0);
});

test('fejler kontrollen, slettes intet, og skiftet er ikke færdigt', async () => {
  for (const sabotage of ['missing', 'content']) {
    const sky = legacySky(), dev = sky.device(), l = laas(new Enhed(DATA), dev);
    await l.status(); await l.begin(); await l.register(); await l.status();
    const list = dev.list;
    dev.list = async (s) => {
      const docs = await list(s);
      if (s !== 'e_notes') return docs;
      if (sabotage === 'missing') return docs.filter((d) => d.id !== 'n2');
      return docs.map((d) => { if (d.id === 'n2') d.data.data[0] ^= 1; return d; });
    };
    await assert.rejects(l.finish(), { code: 'check-failed' });
    for (const s of OLD) assert.strictEqual(sky.entries(s).length, DATA[s].length, s);
    assert.strictEqual(sky.read('keys/account').state, 'moving');
    dev.list = list;
    await l.finish();
    assert.strictEqual(sky.read('keys/account').state, 'active');
  }
});

test('en for stor note stopper skiftet, før noget er ændret, og nævnes ved titel', async () => {
  const big = { id: 'stor', createdAt: 1, updatedAt: 9, deleted: false, html: `<h1>Billeder</h1><p>${'x'.repeat(K.MAX_DOC)}</p>` };
  const l = laas(new Enhed({ notes: [big] }), legacySky().device());
  assert.deepStrictEqual(await l.tooLarge(), ['Billeder']);
  await assert.rejects(l.send('notes', big), { code: 'no-key' });
});

test('efter skiftet kan en gammel version ikke skrive læsbar tekst, og dens nøgleløse udgave sender intet', async () => {
  const sky = legacySky();
  await lockAll(new Enhed(DATA), sky);
  await assert.rejects(sky.device().tx(async (t) => t.set('notes/x', { id: 'x', updatedAt: 1, html: 'læsbar' })), { code: 'permission-denied' });
  const b = laas(new Enhed(DATA), sky.device());
  await b.status();
  await assert.rejects(b.send('notes', DATA.notes[0]), { code: 'no-key' });
});

/* ---------- Ny enhed ---------- */
test('en ny enhed godkendes med gendannelseskoden, og tastefejl siges med det samme', async () => {
  const sky = legacySky();
  const { code } = await lockAll(new Enhed(DATA), sky);
  const b = laas(new Enhed(), sky.device());
  await b.status();
  assert.strictEqual((await b.unlockWith(code.slice(0, -1) + (code.at(-1) === 'A' ? 'B' : 'A'))).error, 'typo');
  assert.strictEqual((await b.unlockWith('123')).error, 'length');
  assert.strictEqual((await b.unlockWith(K.newCode('recovery'))).error, 'wrong');
  assert.strictEqual((await b.status()).state, 'needKey');
  assert.deepStrictEqual(await b.unlockWith(code.toLowerCase()), { ok: true });
  assert.strictEqual((await b.status()).state, 'ready');
  assert.deepStrictEqual(await unlocked(b, sky), byId(DATA));
});

test('tilføj-koden virker én gang, i 10 minutter, og kun til den er lukket', async () => {
  const sky = legacySky();
  const { l: a } = await lockAll(new Enhed(DATA), sky);
  const add = await a.addDevice();
  assert.strictEqual(K.parseCode(add.code).type, 'pairing');
  assert.doesNotMatch(JSON.stringify([...sky.docs.keys()]), new RegExp(add.code.replaceAll('-', '')));
  const b = laas(new Enhed(), sky.device()), c = laas(new Enhed(), sky.device());
  await b.status(); await c.status();
  assert.deepStrictEqual(await b.unlockWith(add.code), { ok: true });
  assert.strictEqual((await b.status()).state, 'ready');
  assert.strictEqual((await c.unlockWith(add.code)).error, 'expired');
  const late = await a.addDevice();
  sky.now = () => Date.now() + 11 * 60_000;
  assert.strictEqual((await c.unlockWith(late.code)).error, 'expired');
  sky.now = Date.now;
  const closed = await a.addDevice();
  await closed.close();
  assert.strictEqual((await c.unlockWith(closed.code)).error, 'expired');
  await a.addDevice(); // appen lukkes, mens vinduet er åbent
  const left = sky.entries('pairing').length;
  await a.addDevice();
  assert.strictEqual(sky.entries('pairing').length, left, 'den forrige kode ryddes op');
});

test('koden kan vises igen på en godkendt enhed', async () => {
  const sky = legacySky();
  const { l, code } = await lockAll(new Enhed(DATA), sky);
  assert.strictEqual(await l.showCode(), code);
});

/* ---------- Skift nøgle og start forfra ---------- */
test('skift nøgle: alt låses igen, andre enheder, den gamle kode og Claude er ude', async () => {
  const sky = legacySky(), pair = await K.newBridgePair();
  const { l: a, code } = await lockAll(new Enhed(DATA), sky);
  await a.grantBridge(pair.publicKey);
  const be = new Enhed(), b = laas(be, sky.device());
  await b.status(); await b.unlockWith(code); await b.status();
  const oldKid = sky.read('keys/account').kid;
  const code2 = await a.beginChange('change');
  assert.notStrictEqual(code2, code);
  assert.strictEqual(sky.read('keys/account').kid, oldKid, 'intet sker før bekræftelsen');
  await a.commitChange();
  assert.deepStrictEqual((await a.status()).todo, ['change']);
  await a.finish();
  assert.deepStrictEqual((await a.status()).todo, []);
  assert.ok(!sky.read('keys/account').previous);
  assert.deepStrictEqual(await unlocked(a, sky), byId(DATA));
  for (const s of OLD) for (const d of sky.entries(`e_${s}`)) assert.notStrictEqual(d.data.kid, oldKid);
  assert.notStrictEqual(sky.read('reminders/t1').kid, oldKid);
  assert.strictEqual(sky.read('bridge/key'), null);
  assert.strictEqual((await b.status()).state, 'needKey');
  assert.strictEqual((await b.unlockWith(code)).error, 'wrong');
  assert.deepStrictEqual(await b.unlockWith(code2), { ok: true });
});

test('skift nøgle kan afbrydes hvor som helst og gøres færdigt', async () => {
  for (let n = 0; ; n++) {
    const sky = legacySky(), e = new Enhed(DATA);
    await lockAll(e, sky);
    const l = laas(e, sky.device({ writes: n }));
    await l.status();
    const code = await l.beginChange('change');
    let done = true;
    try { await l.commitChange(); await l.status(); await l.finish(); } catch (err) { assert.strictEqual(err.code, 'unavailable'); done = false; }
    const again = laas(e, sky.device());
    let st = await again.status();
    assert.strictEqual(st.state, 'ready', `efter ${n}`);
    assert.deepStrictEqual(await unlocked(again, sky), byId(DATA), `læsbart midt i skiftet efter ${n}`);
    await again.finish();
    assert.deepStrictEqual((await again.status()).todo, []);
    assert.deepStrictEqual(await unlocked(again, sky), byId(DATA));
    if (n) assert.strictEqual(await again.showCode(), code);
    if (done) break;
  }
});

test('skift nøgle stopper ved en post fra en nyere version i stedet for at smide dens nøgle væk', async () => {
  const sky = legacySky();
  const { l } = await lockAll(new Enhed(DATA), sky);
  sky.put('e_notes/n1', { ...sky.read('e_notes/n1'), v: 2 });
  await l.beginChange('change'); await l.commitChange();
  await assert.rejects(l.finish(), { code: 'newer' });
  assert.ok(sky.read('keys/account').previous);
});

test('start forfra: den gamle kopi er væk, og enhedens egne data kan sendes', async () => {
  const sky = legacySky();
  await lockAll(new Enhed(DATA), sky);
  const b = laas(new Enhed({ notes: [DATA.notes[1]] }), sky.device());
  assert.strictEqual((await b.status()).state, 'needKey');
  await b.beginChange('over');
  await b.commitChange();
  assert.deepStrictEqual((await b.status()).todo, ['wipe']);
  await b.finish();
  assert.deepStrictEqual((await b.status()).todo, []);
  assert.strictEqual(sky.entries('e_notes').length + sky.entries('e_tasks').length + sky.entries('reminders').length, 0);
  await b.send('notes', DATA.notes[1]);
  assert.deepStrictEqual((await unlocked(b, sky)).notes, { n2: DATA.notes[1] });
});

test('start forfra midt i et skift beholder den læsbare kopi, til den er flyttet', async () => {
  const sky = legacySky(), a = laas(new Enhed(DATA), sky.device());
  await a.status(); await a.begin(); await a.register();
  const b = laas(new Enhed(), sky.device());
  await b.status(); await b.beginChange('over'); await b.commitChange();
  assert.deepStrictEqual((await b.status()).todo, ['wipe', 'move']);
  await b.finish();
  assert.deepStrictEqual(await unlocked(b, sky), byId(DATA));
});

/* ---------- Afsendelse ---------- */
test('kun nyere poster skrives, og påmindelsen følger opgaven', async () => {
  const sky = legacySky(), e = new Enhed(DATA);
  const { l } = await lockAll(e, sky);
  const t = { ...DATA.tasks[0], updatedAt: 100, text: 'Køb brød' };
  await l.send('tasks', t);
  await l.send('tasks', { ...t, updatedAt: 50, text: 'Forældet' });
  assert.strictEqual((await l.read('tasks', sky.read('e_tasks/t1'))).text, 'Køb brød');
  assert.strictEqual(sky.read('reminders/t1').updatedAt, 100);
  await l.send('tasks', { ...t, updatedAt: 101, done: true });
  assert.strictEqual(sky.read('reminders/t1'), null);
});

test('en liste i papirkurven tager opgavernes påmindelser med sig, og de kommer tilbage', async () => {
  const sky = legacySky(), e = new Enhed(DATA);
  const { l } = await lockAll(e, sky);
  const set = async (r) => { e.data.lists.set('l1', r); await l.send('lists', r); };
  await set({ ...DATA.lists[0], updatedAt: 200, trashedAt: 200 });
  assert.strictEqual(sky.read('reminders/t1'), null);
  await set({ ...DATA.lists[0], updatedAt: 201 });
  assert.ok(sky.read('reminders/t1'));
});

test('en for stor note afvises med sin egen kode, og skyen er uændret', async () => {
  const sky = legacySky();
  const { l } = await lockAll(new Enhed(DATA), sky);
  await assert.rejects(l.send('notes', { ...DATA.notes[0], updatedAt: 900, html: 'x'.repeat(K.MAX_DOC) }), { code: 'too-large' });
  assert.strictEqual(sky.read('e_notes/n1').updatedAt, 10);
});

/* ---------- Claude ---------- */
test('Claude får nøglen til broens rigtige offentlige nøgle, og adgangen kan fjernes', async () => {
  const sky = legacySky(), pair = await K.newBridgePair();
  const { l } = await lockAll(new Enhed(DATA), sky);
  assert.deepStrictEqual(await l.bridge(pair.publicKey), { available: false, on: false });
  sky.put('bridge/info', { v: 1, publicKey: 'en anden nøgle' });
  assert.deepStrictEqual(await l.bridge(pair.publicKey), { available: false, on: false });
  sky.put('bridge/info', { v: 1, publicKey: pair.publicKey });
  assert.deepStrictEqual(await l.bridge(pair.publicKey), { available: true, on: false });
  await l.grantBridge(pair.publicKey);
  assert.deepStrictEqual(await l.bridge(pair.publicKey), { available: true, on: true });
  const box = await K.open(await K.unsealForBridge(pair.privateKey, UID, sky.read('bridge/key')), UID);
  assert.deepStrictEqual(await box.unlockRecord('notes', sky.read('e_notes/n1')), DATA.notes[0]);
  await l.revokeBridge();
  assert.strictEqual(sky.read('bridge/key'), null);
});
