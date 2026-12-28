// Kør med: node --test test/
// Låsen for AI i mappen: en låst note ændres aldrig af sin fil, og filen skrives tilbage.
const test = require('node:test');
const assert = require('node:assert');
const Ai = require('../ai.js');
const Mappe = require('../mappe.js');
const { createFakeFolder } = require('./fake-mappe.js');

const note = (id, title, extra = {}) => ({ id, html: `<h1>${title}</h1><p>min tekst</p>`, createdAt: 1, updatedAt: 10, order: 10, aiEdit: false, by: 'user', ...extra });
const FILE = (title, links = '') => Ai.toFile({ html: `<h1>${title}</h1><p>min tekst</p>`, aiLinks: links }, true);

function world({ notes = [], sections = [], files = {}, lockUnset = true } = {}) {
  let t = 100;
  const folder = createFakeFolder(files, () => t++);
  const map = new Map();
  const w = { folder, notes, sections, map, calls: [], seq: 0, lockUnset, settings: { archive: 'Arkiv', tasks: 'Opgaver', sectionFolders: {}, excluded: [] } };
  const changed = () => Object.assign(new Error('ændret'), { code: 'changed' });
  const index = { all: async () => new Map(map), put: async (p, e) => { map.set(p, { ...e }); }, delete: async (p) => { map.delete(p); } };
  const app = {
    notes: async () => w.notes, sections: async () => w.sections,
    async importNote(a) {
      w.calls.push(a.type);
      let n = w.notes.find((x) => x.id === a.id);
      if (n && n.updatedAt !== a.baseUpdatedAt) throw changed();
      if (!n) w.notes.push(n = { id: `ny${w.seq++}`, createdAt: a.createdAt, by: 'ai', aiEdit: true, ...(a.aiLinks && { aiLinks: a.aiLinks }) });
      Object.assign(n, { html: a.html, frontmatter: a.frontmatter, sectionId: a.sectionId, archivedAt: a.archived ? 1 : null, order: a.order, updatedAt: a.updatedAt });
      return n.id;
    },
    async trashNote(id) { w.calls.push('trash'); w.note(id).trashedAt = t; },
    async createSection(name) { const id = `sek${w.seq++}`; w.sections.push({ id, name, createdAt: t }); return id; },
    async renameSection(id, name) { w.calls.push('rename'); w.sections.find((s) => s.id === id).name = name; },
    async saveSettings(patch) { Object.assign(w.settings, patch); },
    async setAiLinks(id, aiLinks, { baseUpdatedAt, updatedAt }) {
      w.calls.push('aiLinks');
      if (w.note(id).updatedAt !== baseUpdatedAt) throw changed();
      Object.assign(w.note(id), { aiLinks, updatedAt });
    },
    async keepRejected({ html }) { w.calls.push('rejected'); w.notes.push({ id: `r${w.seq++}`, html, frontmatter: null, createdAt: t, updatedAt: t, trashedAt: t, by: 'ai', aiEdit: true }); },
  };
  w.note = (id) => w.notes.find((n) => n.id === id);
  w.text = (p) => folder.files.get(p)?.text;
  w.put = (p, text) => folder.files.set(p, { text, mtime: t++ });
  w.paths = () => [...folder.files.keys()].sort();
  w.run = (more) => Mappe.sync({ folder, index, app, settings: { ...w.settings, lockUnset: w.lockUnset }, busyId: null, allowRemovals: [], now: t++, ...more });
  w.settled = async () => {
    const before = JSON.stringify([w.notes, [...folder.files]]);
    await w.run();
    assert.strictEqual(JSON.stringify([w.notes, [...folder.files]]), before);
  };
  return w;
}

test('en låst note får mærket i sin fil, og en åben gør ikke', async () => {
  const w = world({ notes: [note('a', 'A'), note('b', 'B', { aiEdit: true, by: 'ai' }), note('c', 'C', { aiEdit: undefined })] });
  await w.run();
  assert.deepStrictEqual(['A', 'B', 'C'].map((x) => w.text(`${x}.md`).includes(Ai.MARK)), [true, false, true]);
  await w.settled();
  Object.assign(w.note('a'), { aiEdit: true, updatedAt: 50 });
  await w.run();
  assert.strictEqual(w.text('A.md'), '# A\nmin tekst\n'.replace('\nmin', w.text('B.md').includes('\n\nmin') ? '\n\nmin' : '\nmin'));
  await w.settled();
});

test('før brugeren har valgt, virker mappen som hidtil for de gamle noter', async () => {
  const w = world({ notes: [note('a', 'A', { aiEdit: undefined, by: undefined })], lockUnset: false });
  await w.run();
  assert.ok(!w.text('A.md').includes('9notes-ai'));
  w.put('A.md', '# A\n\nrettet\n');
  await w.run();
  assert.match(w.note('a').html, /rettet/);
});

test('valget sætter mærket på uden at røre resten af filen', async () => {
  const text = '# A\n\n* et\n* to\n\n\n__fed__\n';
  const w = world({ files: { 'A.md': text }, lockUnset: false });
  await w.run();
  Object.assign(w.notes[0], { by: undefined, aiEdit: undefined });
  const before = JSON.stringify(w.notes);
  w.lockUnset = true;
  await w.run();
  assert.strictEqual(w.text('A.md'), `---\n${Ai.MARK}\n---\n${text}`);
  assert.strictEqual(JSON.stringify(w.notes), before);
  await w.settled();
});

test('en rettet, tømt, slettet, flyttet eller omdøbt fil ændrer ikke en låst note', async () => {
  const edits = {
    rettet: (w) => w.put('Job/A.md', FILE('A').replace('min tekst', 'AI skrev')),
    tømt: (w) => w.put('Job/A.md', ''),
    slettet: (w) => w.folder.files.delete('Job/A.md'),
    flyttet: (w) => { w.put('Arkiv/A.md', w.text('Job/A.md')); w.folder.files.delete('Job/A.md'); },
    omdøbt: (w) => { w.put('Job/Andet.md', w.text('Job/A.md')); w.folder.files.delete('Job/A.md'); },
    mærket_fjernet: (w) => w.put('Job/A.md', w.text('Job/A.md').replace(`${Ai.MARK}\n`, '')),
    mappen_omdøbt: (w) => { for (const x of ['A', 'C']) { w.put(`Ny/${x}.md`, w.text(`Job/${x}.md`)); w.folder.files.delete(`Job/${x}.md`); } },
  };
  for (const [name, edit] of Object.entries(edits)) {
    const w = world({ notes: [note('a', 'A', { sectionId: 's' }), note('b', 'B'), note('c', 'C', { sectionId: 's' })], sections: [{ id: 's', name: 'Job', createdAt: 1 }] });
    await w.run();
    const mine = JSON.stringify(w.notes);
    edit(w);
    await w.run();
    assert.strictEqual(JSON.stringify(w.notes.slice(0, 3)), mine, name);
    assert.deepStrictEqual(w.paths(), ['B.md', 'Job/A.md', 'Job/C.md'], name);
    assert.strictEqual(w.text('Job/A.md'), FILE('A'), name);
    assert.deepStrictEqual(w.sections.map((s) => s.name), ['Job'], name);
    const kept = w.notes.slice(3);
    assert.strictEqual(kept.length, name === 'rettet' ? 1 : 0, name);
    if (kept[0]) assert.ok(kept[0].trashedAt && kept[0].html.includes('AI skrev'));
    await w.settled();
  }
});

test('samme rettelse igen giver ikke en kopi mere', async () => {
  const w = world({ notes: [note('a', 'A')] });
  await w.run();
  for (let i = 0; i < 3; i++) {
    w.put('A.md', '# A\n\nAI skrev\n');
    await w.run();
  }
  assert.strictEqual(w.notes.length, 2);
});

test('er alle filer væk på én gang, spørges der, og intet skrives', async () => {
  const w = world({ notes: [note('a', 'A'), note('b', 'B')] });
  await w.run();
  w.folder.files.clear();
  assert.deepStrictEqual((await w.run()).pendingRemovals, ['A.md', 'B.md']);
  assert.deepStrictEqual(w.paths(), []);
  assert.ok(w.notes.every((n) => !n.trashedAt));
});

test('AI kan lægge links i en låst note gennem filen, men ikke sammen med en rettelse', async () => {
  const w = world({ notes: [note('a', 'A'), note('b', 'B')] });
  await w.run();
  w.put('A.md', FILE('A', '[[B]]: samme emne'));
  await w.run();
  assert.deepStrictEqual([w.note('a').aiLinks, w.note('a').html, w.note('a').aiEdit], ['[[B]]: samme emne', '<h1>A</h1><p>min tekst</p>', false]);
  await w.settled();
  w.put('A.md', FILE('A', '[[B]]: nyt').replace('min tekst', 'AI skrev'));
  await w.run();
  assert.strictEqual(w.note('a').aiLinks, '[[B]]: samme emne');
  assert.strictEqual(w.text('A.md'), FILE('A', '[[B]]: samme emne'));
  // Brugeren fjerner linket i appen: det forsvinder fra filen, også når AI har rettet det samtidig.
  Object.assign(w.note('a'), { aiLinks: '', updatedAt: 9000 });
  w.put('A.md', FILE('A', '[[B]]: igen'));
  await w.run();
  assert.deepStrictEqual([w.note('a').aiLinks, w.text('A.md')], ['', FILE('A')]);
  await w.settled();
});

test('en ny fil er AI\'s egen note og kan rettes, og links i en åben note kommer også med', async () => {
  const w = world({ files: { 'Ny.md': '# Ny\n\ntekst\n' } });
  await w.run();
  w.put('Ny.md', Ai.toFile({ html: '<h1>Ny</h1><p>rettet</p>', aiLinks: '[[X]]' }, false));
  await w.run();
  assert.deepStrictEqual([w.notes[0].html, w.notes[0].aiLinks], ['<h1>Ny</h1><p>rettet</p>', '[[X]]']);
  await w.settled();
});

test('rettet i appen og i filen samtidig: den låste note gælder, og filens udgave ligger i papirkurven', async () => {
  const w = world({ notes: [note('a', 'A')] });
  await w.run();
  Object.assign(w.note('a'), { html: '<h1>A2</h1><p>min nye</p>', updatedAt: 105 });
  w.put('A.md', '# A\n\nAI skrev\n');
  await w.run();
  assert.deepStrictEqual(w.paths(), ['A2.md']);
  assert.match(w.text('A2.md'), /min nye/);
  assert.deepStrictEqual(w.calls, ['rejected']);
  await w.settled();
});

test('en fil flyttes, mens dens sektion holdes ude: filen fjernes, og noten bliver', async () => {
  const w = world({ notes: [note('a', 'A', { sectionId: 's' }), note('b', 'B')], sections: [{ id: 's', name: 'Job', createdAt: 1 }] });
  await w.run();
  w.put('A.md', w.text('Job/A.md'));
  w.folder.files.delete('Job/A.md');
  w.settings.excluded = ['s'];
  await w.run();
  assert.deepStrictEqual(w.paths(), ['B.md']);
  assert.strictEqual(w.notes.length, 2);
  assert.ok(!w.note('a').trashedAt);
});

test('egenskab: hvad der end sker i mappen, er de låste noter og deres filer de samme bagefter', async () => {
  let seed = 11;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
  for (let round = 0; round < 200; round++) {
    const w = world({ notes: [0, 1, 2, 3, 4].map((i) => note(`n${i}`, `T${i}`, { createdAt: i, sectionId: rnd(2) ? 's' : null, ...(rnd(3) ? {} : { aiEdit: true, by: 'ai' }) })), sections: [{ id: 's', name: 'Job', createdAt: 1 }] });
    await w.run();
    const mine = () => JSON.stringify(w.notes.filter((n) => n.id.startsWith('n') && !n.id.startsWith('ny') && n.aiEdit === false));
    const before = mine();
    const files = new Map([...w.folder.files].filter(([, f]) => f.text.includes(Ai.MARK)).map(([p, f]) => [p, f.text]));
    for (let step = 0; step < 4; step++) {
      for (let k = rnd(3); k >= 0; k--) {
        const ps = w.paths();
        const p = ps[rnd(ps.length)];
        if (!p) continue;
        const to = ['X.md', 'Job/X.md', 'Arkiv/X.md', 'Ny/X.md', 'T1.md', 'Job/T2.md'][rnd(6)];
        [() => w.put(p, `# R${step}\n\nAI ${round}.${step}.${k}\n`), () => ps.length > 2 && w.folder.files.delete(p), () => { if (!w.text(to)) { w.put(to, w.text(p)); w.folder.files.delete(p); } },
          () => { if (!w.text(to)) w.put(to, w.text(p)); }, () => w.put(p, '')][rnd(5)]();
      }
      if (!w.folder.files.size) break;
      await w.run();
      await w.run();
      assert.strictEqual(mine(), before, `${round}.${step}`);
      const now = [...w.folder.files.values()].map((f) => f.text);
      for (const [p, text] of files) assert.ok(now.includes(text), `${round}.${step} ${p}`);
      await w.settled();
    }
  }
});
