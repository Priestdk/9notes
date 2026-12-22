// Kør med: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const Mappe = require('../mappe.js');
const Opgaver = require('../opgaver.js');
const { createFakeFolder } = require('./fake-mappe.js');

const at = (s) => Opgaver.remindMs(s);
const T = (id, text, extra = {}) => ({ id, text, done: false, listId: 'L', createdAt: 1, updatedAt: 10, ...extra });
const L = (id, name, extra = {}) => ({ id, name, createdAt: 1, updatedAt: 10, ...extra });

/* En hel verden: mappe, indeks, app og et ur. run() afstemmer; put(sti, tekst) er en rettelse udefra. */
function world({ lists = [], tasks = [], files = {} } = {}) {
  let now = 1000;
  const w = {
    lists, tasks, settings: { archive: 'Arkiv', tasks: 'Opgaver' }, index: new Map(), writes: [], seq: 0, during: null,
    folder: createFakeFolder(files, () => ++now),
    tick: () => ++now,
    text: (p) => w.folder.files.get(p)?.text,
    paths: () => [...w.folder.files.keys()].sort(),
    put: (p, text) => w.folder.files.set(p, { text, mtime: ++now }),
    live: (id = 'L') => w.tasks.filter((t) => t.listId === id && !t.trashedAt).map((t) => t.text),
    task: (id, fields) => Object.assign(w.tasks.find((t) => t.id === id), fields, { updatedAt: ++now }),
    list: (id, fields) => Object.assign(w.lists.find((l) => l.id === id), fields, { updatedAt: ++now }),
  };
  w.folder.during = (op, p) => { w.writes.push(`${op} ${p}`); };
  const check = (rec, base) => { if (!rec || rec.updatedAt !== base) throw Object.assign(new Error('ændret'), { code: 'changed' }); };
  w.app = {
    lists: async () => w.lists,
    tasks: async () => w.tasks,
    async createList({ name, now: t }) { const id = `ny${w.seq++}`; w.lists.push(L(id, name, { createdAt: t, updatedAt: t })); return id; },
    async updateList(id, fields, { baseUpdatedAt, updatedAt }) { const l = w.lists.find((x) => x.id === id); check(l, baseUpdatedAt); Object.assign(l, fields, { updatedAt }); },
    async trashList(id, baseUpdatedAt) { const l = w.lists.find((x) => x.id === id); check(l, baseUpdatedAt); Object.assign(l, { trashedAt: ++now, updatedAt: now }); },
    async applyTasks(listId, { creates, updates, trash }) {
      if (w.during) w.during();
      for (const u of [...updates, ...trash]) check(w.tasks.find((t) => t.id === u.id), u.baseUpdatedAt);
      for (const u of updates) Object.assign(w.tasks.find((t) => t.id === u.id), u.fields, { updatedAt: u.updatedAt });
      for (const u of trash) Object.assign(w.tasks.find((t) => t.id === u.id), { trashedAt: u.updatedAt, updatedAt: u.updatedAt });
      return creates.map((c) => { const id = `op${w.seq++}`; w.tasks.push({ id, listId, ...c }); return id; });
    },
    async saveSettings(patch) { Object.assign(w.settings, patch); },
  };
  w.store = {
    all: async () => new Map(w.index),
    put: async (p, e) => { w.index.set(p, structuredClone(e)); },
    delete: async (p) => { w.index.delete(p); },
  };
  w.run = async (extra) => {
    w.writes = [];
    return Opgaver.sync({ folder: w.folder, index: w.store, app: w.app, settings: w.settings, now: ++now, ...extra });
  };
  // Endnu en kørsel må aldrig ændre noget.
  w.settled = async () => {
    const before = JSON.stringify([w.lists, w.tasks, [...w.folder.files]]);
    await w.run({ full: true });
    assert.deepStrictEqual(w.writes, []);
    assert.strictEqual(JSON.stringify([w.lists, w.tasks, [...w.folder.files]]), before);
  };
  return w;
}

test('første gang skrives alle lister, og appen ændres ikke', async () => {
  const w = world({ lists: [L('L', 'Indkøb'), L('M', 'Hus/have'), L('X', 'Væk', { trashedAt: 5 })], tasks: [T('a', 'Mælk'), T('b', 'Væk', { trashedAt: 3 })] });
  const before = JSON.stringify([w.lists, w.tasks]);
  await w.run();
  assert.deepStrictEqual(w.paths(), ['Opgaver/Hushave.md', 'Opgaver/Indkøb.md']);
  assert.strictEqual(w.text('Opgaver/Indkøb.md'), '# Indkøb\n\n- [ ] Mælk\n');
  assert.strictEqual(JSON.stringify([w.lists, w.tasks]), before);
  await w.settled();
});

test('rettelser går begge veje', async () => {
  const w = world({ lists: [L('L', 'Indkøb')], tasks: [T('a', 'Mælk')] });
  await w.run();
  w.put('Opgaver/Indkøb.md', '# Indkøb\n\nTil fest:\n- [x] Mælk\n- [ ] Brød ⏰ 2030-01-02 09:30\n');
  await w.run();
  assert.strictEqual(w.tasks[0].done, true);
  assert.deepStrictEqual([w.tasks[1].text, w.tasks[1].remindAt, w.tasks[1].listId], ['Brød', at('2030-01-02 09:30'), 'L']);
  await w.settled();
  w.task(w.tasks[1].id, { done: true, remindAt: null });
  await w.run();
  assert.strictEqual(w.text('Opgaver/Indkøb.md'), '# Indkøb\n\nTil fest:\n- [x] Mælk\n- [x] Brød\n');
  await w.settled();
});

test('en ny fil bliver til en ny liste, og en tom fil venter', async () => {
  const w = world({ files: { 'Opgaver/Ferie.md': '- [ ] Pas\n- [ ] Billet\n', 'Opgaver/Tom.md': '\n', 'Opgaver/Under/X.md': '- [ ] nej\n', 'Note.md': '- [ ] nej\n' } });
  await w.run();
  assert.deepStrictEqual(w.lists.map((l) => l.name), ['Ferie']);
  assert.deepStrictEqual(w.live('ny0'), ['Pas', 'Billet']);
  assert.ok(w.tasks[0].createdAt < w.tasks[1].createdAt);
  assert.deepStrictEqual(w.writes, []);
  await w.settled();
});

test('en fil med samme navn som en liste lægges sammen med den', async () => {
  const w = world({ lists: [L('L', 'Indkøb')], tasks: [T('a', 'Mælk'), T('b', 'Ost')], files: { 'Opgaver/indkøb.md': '- [ ] Mælk\n- [ ] Brød\n' } });
  await w.run();
  assert.strictEqual(w.lists.length, 1);
  assert.deepStrictEqual(w.live(), ['Mælk', 'Ost', 'Brød']);
  assert.deepStrictEqual(w.paths(), ['Opgaver/indkøb.md']);
  assert.strictEqual(w.text('Opgaver/indkøb.md'), '- [ ] Mælk\n- [ ] Brød\n- [ ] Ost\n');
  await w.settled();
});

test('en fil, der er tom et øjeblik, ændrer intet', async () => {
  const w = world({ lists: [L('L', 'Indkøb')], tasks: [T('a', 'Mælk')] });
  await w.run();
  const text = w.text('Opgaver/Indkøb.md');
  w.put('Opgaver/Indkøb.md', '');
  await w.run();
  assert.deepStrictEqual(w.live(), ['Mælk']);
  assert.deepStrictEqual(w.writes, []);
  w.put('Opgaver/Indkøb.md', text);
  await w.settled();
});

test('nyt navn i appen flytter filen, og en omdøbt fil beholder listens navn', async () => {
  const w = world({ lists: [L('L', 'Indkøb')], tasks: [T('a', 'Mælk')] });
  await w.run();
  w.list('L', { name: 'Mad' });
  await w.run();
  assert.deepStrictEqual(w.paths(), ['Opgaver/Mad.md']);
  assert.strictEqual(w.text('Opgaver/Mad.md'), '# Mad\n\n- [ ] Mælk\n');
  const f = w.folder.files.get('Opgaver/Mad.md');
  w.folder.files.delete('Opgaver/Mad.md');
  w.put('Opgaver/Uge 3.md', `${f.text}- [ ] Brød\n`); // omdøbt og rettet
  await w.run();
  assert.deepStrictEqual([w.lists.length, w.lists[0].name, !!w.lists[0].trashedAt], [1, 'Mad', false]);
  assert.deepStrictEqual(w.live(), ['Mælk', 'Brød']);
  await w.settled();
  w.put('Opgaver/Uge 3.md', w.text('Opgaver/Uge 3.md').replace('# Mad', '# Middag'));
  await w.run();
  assert.strictEqual(w.lists[0].name, 'Middag');
  assert.deepStrictEqual(w.paths(), ['Opgaver/Uge 3.md']);
  await w.settled();
});

test('papirkurv fjerner filen, og en gendannet liste får også filens anden tekst igen', async () => {
  const w = world({ lists: [L('L', 'Indkøb'), L('M', 'Hus')], tasks: [T('a', 'Mælk')] });
  await w.run();
  w.put('Opgaver/Indkøb.md', '# Indkøb\n\nHusk poser\n\n- [ ] Mælk\n');
  await w.run();
  w.list('L', { trashedAt: 5 });
  await w.run();
  assert.deepStrictEqual(w.paths(), ['Opgaver/Hus.md']);
  await w.settled();
  w.list('L', { trashedAt: null });
  w.tasks.push(T('b', 'Ost'));
  await w.run();
  assert.strictEqual(w.text('Opgaver/Indkøb.md'), '# Indkøb\n\nHusk poser\n\n- [ ] Mælk\n- [ ] Ost\n');
  assert.strictEqual(w.index.size, 2);
  await w.settled();
});

test('en forsvundet fil spørger, når det er mange, og et ja gælder kun den', async () => {
  const lists = ['A', 'B', 'C', 'D', 'E'].map((n) => L(n, n));
  const w = world({ lists });
  await w.run();
  w.folder.files.delete('Opgaver/A.md');
  assert.deepStrictEqual((await w.run()).pendingRemovals, []); // én af fem
  assert.ok(w.lists[0].trashedAt);
  w.folder.files.delete('Opgaver/B.md');
  w.folder.files.delete('Opgaver/C.md');
  const r = await w.run();
  assert.deepStrictEqual(r.pendingRemovals, ['Opgaver/B.md', 'Opgaver/C.md']);
  assert.deepStrictEqual(w.writes, []);
  assert.ok(!w.lists[1].trashedAt);
  await w.run({ allowRemovals: ['Opgaver/B.md'] });
  assert.deepStrictEqual([!!w.lists[1].trashedAt, !!w.lists[2].trashedAt], [true, false]);
});

test('hele mappen væk eller ulæselig: intet kommer i papirkurven', async () => {
  const w = world({ lists: [L('L', 'Indkøb')], tasks: [T('a', 'Mælk')] });
  await w.run();
  const saved = w.folder.files.get('Opgaver/Indkøb.md');
  w.folder.files.delete('Opgaver/Indkøb.md');
  assert.deepStrictEqual((await w.run()).pendingRemovals, ['Opgaver/Indkøb.md']);
  assert.ok(!w.lists[0].trashedAt);
  w.folder.files.set('Opgaver/Indkøb.md', saved);
  w.folder.failNextList();
  await assert.rejects(w.run());
  await w.settled();
});

test('en forsvundet fil til en liste, der er rettet i appen, skrives igen', async () => {
  const w = world({ lists: [L('L', 'Indkøb'), L('M', 'M'), L('N', 'N'), L('O', 'O'), L('P', 'P')], tasks: [T('a', 'Mælk')] });
  await w.run();
  w.folder.files.delete('Opgaver/Indkøb.md');
  w.task('a', { text: 'Sødmælk' });
  await w.run();
  assert.strictEqual(w.text('Opgaver/Indkøb.md'), '# Indkøb\n\n- [ ] Sødmælk\n');
  await w.settled();
});

test('en opgave, der flyttes til en anden liste, skifter fil', async () => {
  const w = world({ lists: [L('L', 'Indkøb'), L('M', 'Hus')], tasks: [T('a', 'Mælk')] });
  await w.run();
  w.task('a', { listId: 'M' });
  await w.run();
  assert.deepStrictEqual([w.text('Opgaver/Indkøb.md'), w.text('Opgaver/Hus.md')], ['# Indkøb\n\n', '# Hus\n\n- [ ] Mælk\n']);
  assert.strictEqual(w.tasks.length, 1);
  await w.settled();
});

test('filen ændres, mens der skrives: intet overskrives, og næste kørsel samler op uden dubletter', async () => {
  const w = world({ lists: [L('L', 'Indkøb')], tasks: [T('a', 'Mælk')] });
  await w.run();
  w.put('Opgaver/Indkøb.md', '# Indkøb\n\n- [ ] Mælk\n- [ ] Brød\n');
  w.task('a', { done: true });
  const log = w.folder.during;
  w.folder.during = (op, p) => { w.folder.during = log; w.put(p, '# Indkøb\n\n- [ ] Mælk\n- [ ] Brød\n- [ ] Ost\n'); };
  await assert.rejects(w.run(), { code: 'changed' });
  assert.strictEqual(w.text('Opgaver/Indkøb.md').includes('Ost'), true);
  await w.run();
  assert.deepStrictEqual(w.live(), ['Mælk', 'Brød', 'Ost']);
  assert.strictEqual(w.text('Opgaver/Indkøb.md'), '# Indkøb\n\n- [x] Mælk\n- [ ] Brød\n- [ ] Ost\n');
  await w.settled();
});

test('stopper kørslen, efter en ny liste er oprettet, bliver den ikke oprettet igen', async () => {
  const w = world({ files: { 'Opgaver/Ferie.md': '- [ ] Pas\n' } });
  const { put } = w.store;
  w.store.put = async () => { throw new Error('fuld'); };
  await assert.rejects(w.run());
  w.store.put = put;
  await w.run();
  assert.deepStrictEqual([w.lists.length, w.tasks.length], [1, 1]);
  await w.settled();
});

test('en opgave rettes i appen, mens filen læses ind: kørslen stopper og tager begge med bagefter', async () => {
  const w = world({ lists: [L('L', 'Indkøb')], tasks: [T('a', 'Køb mælk')] });
  await w.run();
  w.put('Opgaver/Indkøb.md', '# Indkøb\n\n- [ ] Køb sødmælk\n');
  w.during = () => { w.during = null; w.task('a', { done: true }); };
  await assert.rejects(w.run(), { code: 'changed' });
  await w.run();
  assert.deepStrictEqual([w.tasks[0].text, w.tasks[0].done], ['Køb sødmælk', true]);
  assert.strictEqual(w.text('Opgaver/Indkøb.md'), '# Indkøb\n\n- [x] Køb sødmælk\n');
  await w.settled();
});

test('filer, der er for store eller ikke UTF-8, springes over og røres ikke', async () => {
  const w = world({ lists: [L('L', 'Indkøb')], tasks: [T('a', 'Mælk')] });
  await w.run();
  w.folder.files.set('Opgaver/Indkøb.md', { text: 'x', mtime: w.tick(), undecodable: true });
  w.folder.files.set('Opgaver/Stor.md', { text: '- [ ] a', size: 500000, mtime: 1 });
  w.task('a', { done: true });
  const r = await w.run();
  assert.deepStrictEqual(r.skippedReasons, { 'Opgaver/Indkøb.md': 'encoding', 'Opgaver/Stor.md': 'size' });
  assert.deepStrictEqual(w.writes, []);
  assert.strictEqual(w.lists.length, 1);
});

test('noter og lister deler indeks uden at forstyrre hinanden', async () => {
  const w = world({ lists: [L('L', 'Indkøb')], tasks: [T('a', 'Mælk')], files: { 'Note.md': '# Note\n' } });
  await w.run();
  const all = new Map([...w.index, ['Note.md', { id: 'n' }]]);
  assert.deepStrictEqual([...Opgaver.splitIndex(all).notes.keys()], ['Note.md']);
  assert.deepStrictEqual([...Opgaver.splitIndex(all).lists.keys()], ['Opgaver/Indkøb.md']);
});

test('tilfældige rettelser begge steder: alt falder til ro, og anden tekst bevares', async () => {
  let seed = 7;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
  const words = ['Køb mælk', 'Køb brød', 'Ring til Bo', 'Vask bil', 'Betal regning', 'Læs bog', 'Slå græs'];
  for (let round = 0; round < 150; round++) {
    const w = world({ lists: [L('L', 'Indkøb'), L('M', 'Hus')], tasks: [0, 1, 2, 3].map((i) => T(`t${i}`, words[rnd(7)], { createdAt: i, listId: rnd(3) ? 'L' : 'M' })) });
    await w.run();
    const p = 'Opgaver/Indkøb.md';
    let marks = 0;
    for (let step = 0; step < 6; step++) {
      const live = w.tasks.filter((t) => !t.trashedAt);
      const t = live[rnd(live.length)];
      const appEdit = [() => t && w.task(t.id, { done: !t.done, remindAt: null }), () => t && w.task(t.id, { text: words[rnd(7)] }),
        () => t && w.task(t.id, { details: rnd(2) ? 'a\n\n  b' : '' }), () => t && w.task(t.id, { trashedAt: w.tick() }),
        () => t && w.task(t.id, { listId: t.listId === 'L' ? 'M' : 'L' }), () => w.tasks.push(T(`n${round}-${step}`, words[rnd(7)], { createdAt: w.tick() }))][rnd(6)];
      const lines = w.text(p).split('\n');
      const pos = 2 + rnd(Math.max(1, lines.length - 2));
      const fileEdit = [() => lines.splice(pos, 0, `Fri tekst ${++marks}`), () => lines.splice(pos, 0, `* [ ] ${words[rnd(7)]} ⏰ 2030-01-02 08:00`),
        () => { if (/^[-*] \[/.test(lines[pos])) lines.splice(pos, 1); }, () => { lines[pos] = (lines[pos] ?? '').replace('[ ]', '[x]'); }][rnd(4)];
      if (rnd(3)) appEdit();
      if (rnd(3)) { fileEdit(); w.put(p, lines.join('\n')); }
      await w.run();
      await w.settled();
      const inFile = Opgaver.parse(w.text(p)).tasks.map((x) => `${x.text}|${x.state}|${x.details}`).sort();
      const inApp = w.tasks.filter((x) => x.listId === 'L' && !x.trashedAt).map((x) => { const s = Opgaver.snapshot(x); return `${s.text}|${s.state}|${s.details}`; }).sort();
      assert.deepStrictEqual(inApp, inFile);
      for (let m = 1; m <= marks; m++) assert.ok(w.text(p).includes(`Fri tekst ${m}`), `${m} mangler`);
    }
  }
});

test('en ny tidszone på computeren skriver ikke filerne om', async () => {
  const before = process.env.TZ;
  try {
    process.env.TZ = 'Europe/Copenhagen';
    const w = world({ lists: [L('L', 'Indkøb')], tasks: [T('a', 'Ring', { remindAt: at('2030-01-02 08:00') })] });
    await w.run();
    process.env.TZ = 'America/New_York';
    assert.notStrictEqual(Opgaver.remindText(w.tasks[0].remindAt), '2030-01-02 08:00');
    await w.settled();
  } finally {
    if (before === undefined) delete process.env.TZ; else process.env.TZ = before;
  }
});
