// Kør med: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const Md = require('../md.js');
const Mappe = require('../mappe.js');

const H = (text) => crypto.createHash('sha256').update(text).digest('hex');
const bytes = (text) => Buffer.byteLength(text);
const settings = (extra) => ({ archive: 'Arkiv', tasks: 'Opgaver', sectionFolders: {}, excluded: [], ...extra });
const note = (id, title, extra = {}) => {
  const { body, ...rest } = extra;
  return { id, html: `<h1>${title}</h1>` + (body ? `<p>${body}</p>` : ''), createdAt: 1, updatedAt: 10, order: 10, ...rest };
};
const textOf = (n) => Md.noteToFile(n);
// Det, sync gemmer om noten i indekset (noteUpdatedAt, title, noteKey).
const sync = (n) => Mappe.syncFields(n);

/* Tilstanden, som plan får. synced: { sti: noteId } er filer, som 9Notes skrev ved sidste
 * afstemning (filen er notens tekst, og indekset kender den). index: { sti: { id, text } } er
 * det samme med en anden tekst end notens; noten så ud som filen, da de sidst var ens.
 * files overskriver bagefter:
 * null fjerner filen, en tekst er filens nye indhold, et objekt giver også mtime eller size.
 * Som i Task 5 er text kun med, når filen er ny eller ændret i forhold til indekset. */
function state({ notes = [], sections = [], synced = {}, files = {}, index = {}, dirs, busyId = null, allowRemovals = [], now = 1000, ...extra } = {}) {
  const byId = new Map(notes.map((n) => [n.id, n]));
  const disk = new Map();
  const idx = new Map();
  for (const [path, id] of Object.entries(synced)) {
    const text = textOf(byId.get(id));
    disk.set(path, { text, mtime: 5 });
    idx.set(path, { id, hash: H(text), mtime: 5, size: bytes(text), ...sync(byId.get(id)) });
  }
  for (const [path, { text, ...e }] of Object.entries(index)) {
    disk.set(path, { text, mtime: 5 });
    idx.set(path, { mtime: 5, size: bytes(text), hash: H(text), ...sync({ ...Md.fileToNote(text), updatedAt: 10 }), ...e });
  }
  for (const [path, f] of Object.entries(files)) {
    if (f === null) disk.delete(path);
    else disk.set(path, typeof f === 'string' ? { text: f, mtime: 50 } : { mtime: 50, ...f });
  }
  const scanned = new Map([...disk].map(([path, f]) => {
    const hash = H(f.text);
    const known = idx.get(path)?.hash === hash;
    return [path, { mtime: f.mtime, size: f.size ?? bytes(f.text), hash, ...(known ? {} : { text: f.text }) }];
  }));
  const tops = [...new Set([...disk.keys()].filter((p) => p.includes('/')).map((p) => p.split('/')[0]))];
  return { notes, sections, settings: settings(extra), index: idx, files: scanned, dirs: dirs ?? tops, busyId, allowRemovals, now };
}

const plan = (s) => Mappe.plan(state(s));
const types = (r) => r.actions.map((a) => a.type);
const sorted = (list) => [...list].sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1));

test('ny note giver write, ny fil giver import', () => {
  const a = note('a', 'A');
  const b = note('b', 'B');
  const r = plan({ notes: [a, b], synced: { 'A.md': 'a' }, files: { 'C.md': { text: '# C\n\nfra Claude\n', mtime: 70 } } });
  assert.deepStrictEqual(sorted(r.actions), sorted([
    { type: 'write', id: 'b', path: 'B.md', text: '# B\n' },
    { type: 'import', id: null, path: 'C.md', html: '<h1>C</h1><p>fra Claude</p>', frontmatter: null, sectionFolder: null, sectionId: null, archived: false, createdAt: 70, order: 70, updatedAt: 1000 },
  ]));
  assert.deepStrictEqual(r.pendingRemovals, []);
  assert.deepStrictEqual(r.skipped, []);
});

test('kun filen ændret giver import med updatedAt = now og order = now', () => {
  const a = note('a', 'A', { createdAt: 3 });
  const r = plan({ notes: [a], synced: { 'A.md': 'a' }, files: { 'A.md': { text: '---\ntags: x\n---\n# A\n\nny tekst\n', mtime: 500 } } });
  assert.deepStrictEqual(r.actions, [{
    type: 'import', id: 'a', path: 'A.md', html: '<h1>A</h1><p>ny tekst</p>', frontmatter: '---\ntags: x\n---\n',
    sectionFolder: null, sectionId: null, archived: false, createdAt: 3, order: 1000, updatedAt: 1000,
  }]);
});

test('ny fil fra Claude får createdAt og order fra filens mtime', () => {
  const sections = [{ id: 's1', name: 'Arbejde', createdAt: 1 }];
  const r = plan({ sections, sectionFolders: { s1: 'Arbejde' }, notes: [note('a', 'A', { sectionId: 's1' })], synced: { 'Arbejde/A.md': 'a' },
    files: { 'Arbejde/Plan.md': { text: '# Plan\n', mtime: 321 } } });
  assert.deepStrictEqual(r.actions, [{
    type: 'import', id: null, path: 'Arbejde/Plan.md', html: '<h1>Plan</h1>', frontmatter: null,
    sectionFolder: 'Arbejde', sectionId: 's1', archived: false, createdAt: 321, order: 321, updatedAt: 1000,
  }]);
});

test('begge ændret: nyeste vinder, den anden bliver konflikt', () => {
  // Filen er nyest: notens udgave bliver en kopi, og filen læses ind.
  const a = note('a', 'A', { body: 'fra appen', updatedAt: 400 });
  let r = plan({ notes: [a], index: { 'A.md': { id: 'a', text: '# A\n' } }, files: { 'A.md': { text: '# A\n\nfra filen\n', mtime: 600 } } });
  assert.deepStrictEqual(types(r), ['conflict', 'import']);
  assert.deepStrictEqual(r.actions[0], {
    type: 'conflict', ofId: 'a', path: 'A (konflikt).md', html: '<h1>A (konflikt)</h1><p>fra appen</p>', frontmatter: null,
    sectionFolder: null, sectionId: null, archived: false,
  });
  assert.strictEqual(r.actions[1].html, '<h1>A</h1><p>fra filen</p>');

  // Noten er nyest: filens udgave bliver en kopi, og noten skrives.
  const b = note('b', 'B', { body: 'fra appen', updatedAt: 900 });
  r = plan({ notes: [b], index: { 'B.md': { id: 'b', text: '# B\n' } }, files: { 'B.md': { text: '# B\n\nfra filen\n', mtime: 600 } } });
  assert.deepStrictEqual(types(r), ['conflict', 'write']);
  assert.strictEqual(r.actions[0].html, '<h1>B (konflikt)</h1><p>fra filen</p>');
  assert.strictEqual(r.actions[0].path, 'B (konflikt).md');
  assert.deepStrictEqual(r.actions[1], { type: 'write', id: 'b', path: 'B.md', text: '# B\n\nfra appen\n' });
});

test('en note i brug venter, og bagefter bliver filens udgave en konfliktkopi', () => {
  const a = note('a', 'A', { body: 'skriver stadig', updatedAt: 800 });
  const setup = { notes: [a], index: { 'A.md': { id: 'a', text: '# A\n' } }, files: { 'A.md': { text: '# A\n\nfra Claude\n', mtime: 600 } } };
  assert.deepStrictEqual(plan({ ...setup, busyId: 'a' }).actions, []);

  const r = plan(setup);
  assert.deepStrictEqual(types(r), ['conflict', 'write']);
  assert.match(r.actions[0].html, /fra Claude/);
  assert.strictEqual(Md.title(r.actions[0].html), 'A (konflikt)');
  assert.deepStrictEqual(r.actions[1], { type: 'write', id: 'a', path: 'A.md', text: '# A\n\nskriver stadig\n' });
});

test('en note i brug skrives, men omdøbes først, når man forlader den', () => {
  const a = note('a', 'A');
  const ny = { ...a, html: '<h1>Nyt navn</h1>', updatedAt: 800 };
  const busy = plan({ notes: [ny], index: { 'A.md': { id: 'a', text: textOf(a) } }, busyId: 'a' });
  assert.deepStrictEqual(busy.actions, [{ type: 'write', id: 'a', path: 'A.md', text: '# Nyt navn\n' }]);

  const after = plan({ notes: [ny], index: { 'A.md': { id: 'a', text: textOf(a) } } });
  assert.deepStrictEqual(after.actions, [
    { type: 'move', id: 'a', from: 'A.md', to: 'Nyt navn.md' },
    { type: 'write', id: 'a', path: 'Nyt navn.md', text: '# Nyt navn\n' },
  ]);
});

test('papirkurv, arkiv og ny sektion flytter eller fjerner filen', () => {
  const sections = [{ id: 's1', name: 'Arbejde', createdAt: 1 }];
  const a = note('a', 'A');
  const b = note('b', 'B');
  const c = note('c', 'C');
  const notes = [{ ...a, trashedAt: 900, updatedAt: 900 }, { ...b, archivedAt: 900, updatedAt: 900 }, { ...c, sectionId: 's1', updatedAt: 900 }];
  const index = Object.fromEntries([a, b, c].map((n) => [`${n.id.toUpperCase()}.md`, { id: n.id, text: textOf(n) }]));
  const r = plan({ notes, sections, index });
  assert.deepStrictEqual(sorted(r.actions), sorted([
    { type: 'remove', id: 'a', path: 'A.md' },
    { type: 'move', id: 'b', from: 'B.md', to: 'Arkiv/B.md' },
    { type: 'move', id: 'c', from: 'C.md', to: 'Arbejde/C.md' },
  ]));
  assert.deepStrictEqual(r.sectionFolders, { s1: 'Arbejde' });
});

test('flyttet fil med samme indhold er en flytning, ikke en ny note', () => {
  const a = note('a', 'A', { body: 'tekst' });
  const b = note('b', 'B');
  const r = plan({ notes: [a, b], synced: { 'A.md': 'a', 'B.md': 'b' },
    files: { 'A.md': null, 'Arkiv/A.md': textOf(a), 'B.md': null, 'Andet navn.md': textOf(b) } });
  assert.deepStrictEqual(sorted(r.actions), sorted([
    { type: 'import', id: 'a', path: 'Arkiv/A.md', html: a.html, frontmatter: null, sectionFolder: null, sectionId: null, archived: true, createdAt: 1, order: 10, updatedAt: 1000 },
    { type: 'link', id: 'b', path: 'Andet navn.md' },
  ]));
  assert.deepStrictEqual(r.pendingRemovals, []);
});

test('omdøbt sektionsmappe giver renameSection', () => {
  const sections = [{ id: 's1', name: 'Arbejde', createdAt: 1 }];
  const a = note('a', 'A', { sectionId: 's1' });
  const b = note('b', 'B', { sectionId: 's1' });
  const r = plan({ notes: [a, b], sections, sectionFolders: { s1: 'Arbejde' }, synced: { 'Arbejde/A.md': 'a', 'Arbejde/Kunder/B.md': 'b' },
    files: { 'Arbejde/A.md': null, 'Arbejde/Kunder/B.md': null, 'Job/A.md': textOf(a), 'Job/Kunder/B.md': textOf(b) } });
  assert.deepStrictEqual(r.actions, [
    { type: 'renameSection', id: 's1', folder: 'Job' },
    { type: 'link', id: 'a', path: 'Job/A.md' },
    { type: 'link', id: 'b', path: 'Job/Kunder/B.md' },
  ]);
  assert.deepStrictEqual(r.sectionFolders, { s1: 'Job' });

  // Omdøbt i appen: filerne flyttes med, og den nye mappe huskes efter kørslen. En fil, der er
  // omdøbt udefra, beholder sit navn.
  const ny = [{ ...sections[0], name: 'Job' }];
  const r2 = plan({ notes: [a, b], sections: ny, sectionFolders: { s1: 'Arbejde' }, synced: { 'Arbejde/A.md': 'a', 'Arbejde/Kunder/Mit navn.md': 'b' } });
  assert.deepStrictEqual(r2.actions, [
    { type: 'move', id: 'a', from: 'Arbejde/A.md', to: 'Job/A.md' },
    { type: 'move', id: 'b', from: 'Arbejde/Kunder/Mit navn.md', to: 'Job/Kunder/Mit navn.md' },
  ]);
  assert.deepStrictEqual(r2.sectionFolders, { s1: 'Job' });
});

test('ny mappe øverst giver newSection', () => {
  const r = plan({ notes: [], files: { 'Idéer/X.md': { text: '# X\n', mtime: 60 } } });
  assert.deepStrictEqual(r.actions, [
    { type: 'newSection', folder: 'Idéer' },
    { type: 'import', id: null, path: 'Idéer/X.md', html: '<h1>X</h1>', frontmatter: null, sectionFolder: 'Idéer', sectionId: null, archived: false, createdAt: 60, order: 60, updatedAt: 1000 },
  ]);
  // Reserverede og skjulte mapper bliver ikke til sektioner.
  assert.deepStrictEqual(plan({ files: { 'Arkiv/X.md': '# X\n', 'Opgaver/Indkøb.md': '# Indkøb\n', '.obsidian/a.md': '# a\n' } }).actions
    .map((a) => a.type), ['import']);
});

test('forsvundne filer: få giver trash, mange giver pendingRemovals', () => {
  const notes = Array.from({ length: 44 }, (_, i) => note(`n${i}`, `Note ${i}`));
  const synced = Object.fromEntries(notes.map((n, i) => [`Note ${i}.md`, n.id]));
  const gone = (k) => Object.fromEntries(notes.slice(0, k).map((_, i) => [`Note ${i}.md`, null]));

  const few = plan({ notes, synced, files: gone(2) });
  assert.deepStrictEqual(few.actions, [{ type: 'trash', id: 'n0', path: 'Note 0.md' }, { type: 'trash', id: 'n1', path: 'Note 1.md' }]);

  const many = plan({ notes, synced, files: gone(11) });
  assert.deepStrictEqual(many.actions, []);
  assert.strictEqual(many.pendingRemovals.length, 11);
  assert.ok(many.pendingRemovals.includes('Note 10.md'));

  const allowed = plan({ notes, synced, files: gone(11), allowRemovals: Object.keys(gone(11)) });
  assert.deepStrictEqual(types(allowed), Array(11).fill('trash'));

  // Mere end en fjerdedel af de kendte filer.
  const small = plan({ notes: notes.slice(0, 4), synced: { 'Note 0.md': 'n0', 'Note 1.md': 'n1', 'Note 2.md': 'n2', 'Note 3.md': 'n3' }, files: gone(2) });
  assert.deepStrictEqual(small.pendingRemovals, ['Note 0.md', 'Note 1.md']);
});

test('ændret fil fjernes ikke, før den er læst ind', () => {
  // Noten er lagt i papirkurven i appen, mens filen blev rettet: filens udgave bliver en ny note.
  const a = note('a', 'A');
  let r = plan({ notes: [{ ...a, trashedAt: 900, updatedAt: 900 }], index: { 'A.md': { id: 'a', text: textOf(a) } }, files: { 'A.md': { text: '# A\n\nrettet\n', mtime: 600 } } });
  assert.deepStrictEqual(r.actions, [{
    type: 'import', id: null, path: 'A.md', html: '<h1>A</h1><p>rettet</p>', frontmatter: null, sectionFolder: null, sectionId: null, archived: false, createdAt: 600, order: 600, updatedAt: 1000,
  }]);

  // Noten er rettet og arkiveret i appen og er nyest: filens udgave gemmes, før filen flyttes og skrives.
  const b = note('b', 'B');
  r = plan({ notes: [{ ...b, body: undefined, html: '<h1>B</h1><p>appen</p>', archivedAt: 900, updatedAt: 900 }], index: { 'B.md': { id: 'b', text: textOf(b) } }, files: { 'B.md': { text: '# B\n\nrettet\n', mtime: 600 } } });
  assert.deepStrictEqual(types(r), ['conflict', 'move', 'write']);
  assert.strictEqual(r.actions[0].path, 'B (konflikt).md');
  assert.deepStrictEqual(r.actions[1], { type: 'move', id: 'b', from: 'B.md', to: 'Arkiv/B.md' });
});

test('uændrede filer skrives aldrig, heller ikke med CRLF', () => {
  const a = { id: 'a', html: '<h1>A</h1><ul><li>punkt</li></ul>', createdAt: 1, updatedAt: 10 };
  const text = '\uFEFF# A\r\n\r\n* punkt\r\n';
  const r = plan({ notes: [a], index: { 'A.md': { id: 'a', text } }, files: { 'A.md': text } });
  assert.deepStrictEqual(r, { actions: [], pendingRemovals: [], skipped: [], sectionFolders: {} });
});

test('første afstemning forbinder filer og noter med samme indhold', () => {
  const a = note('a', 'A', { body: 'samme' });
  const b = note('b', 'B', { createdAt: 2 });
  const c = { id: 'c', html: '<h1>C</h1><ul><li>punkt</li></ul>', createdAt: 3, updatedAt: 10 };
  const r = plan({ notes: [a, b, c], files: { 'A.md': textOf(a), 'B.md': { text: '# B\n\nen anden B\n', mtime: 40 }, 'Andet navn.md': '# C\r\n\r\n* punkt\r\n' } });
  assert.deepStrictEqual(sorted(r.actions), sorted([
    { type: 'link', id: 'a', path: 'A.md' },
    { type: 'link', id: 'c', path: 'Andet navn.md' },
    { type: 'import', id: null, path: 'B.md', html: '<h1>B</h1><p>en anden B</p>', frontmatter: null, sectionFolder: null, sectionId: null, archived: false, createdAt: 40, order: 40, updatedAt: 1000 },
    { type: 'write', id: 'b', path: 'B 2.md', text: '# B\n' },
  ]));
});

test('store filer springes over', () => {
  const r = plan({ notes: [note('s', 'Stor')], files: { 'Stor.md': { text: '# Stor\n', size: 400001 } } });
  assert.deepStrictEqual(r.skipped, ['Stor.md']);
  assert.deepStrictEqual(r.actions, [{ type: 'write', id: 's', path: 'Stor 2.md', text: '# Stor\n' }]);
});

/* ---------- Egenskaber: tilfældige ændringer begge steder ----------
 * En lille verden (noter, sektioner, filer og indeks) afstemmes, ændres tilfældigt og
 * afstemmes igen. Handlingerne udføres, som sync i Task 5 skal udføre dem. */

const SECTIONS = ['Arbejde', 'Privat', 'Rejser'];
const TITLES = ['Plan', 'plan', 'Møde', 'Idé', 'Indkøb', 'Arkiv', 'Arbejde', 'Notat'];

function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

// Udfører handlingerne på verden, som Task 5 og 6 gør, og opdaterer indekset.
function apply(world, result) {
  const { notes, sections, files, index } = world;
  const now = world.now;
  const folderId = new Map(Object.entries(world.settings.sectionFolders).map(([id, f]) => [Mappe.nameKey(f), id]));
  const resolve = (a) => a.sectionId ?? (a.sectionFolder ? folderId.get(Mappe.nameKey(a.sectionFolder)) ?? null : null);
  const byId = (id) => notes.find((n) => n.id === id);
  // keep: postens note-felter fra før (move).
  const put = (path, id, keep) => {
    for (const [p, e] of index) if (e.id === id) index.delete(p);
    const f = files.get(path);
    index.set(path, { id, hash: H(f.text), mtime: f.mtime, size: bytes(f.text), ...(keep ?? Mappe.syncFields(byId(id))) });
  };
  const created = {};
  let n = 0;
  for (const a of result.actions) {
    if (a.type === 'newSection') {
      const id = `ny${world.seq++}`;
      sections.push({ id, name: a.folder, createdAt: now + n++ });
      folderId.set(Mappe.nameKey(a.folder), id);
      created[id] = a.folder;
    } else if (a.type === 'renameSection') {
      sections.find((s) => s.id === a.id).name = a.folder;
      folderId.set(Mappe.nameKey(a.folder), a.id);
    } else if (a.type === 'import') {
      let target = a.id && byId(a.id);
      if (!target) notes.push(target = { id: `ny${world.seq++}`, createdAt: a.createdAt, deleted: false });
      const old = target.archivedAt;
      Object.assign(target, { html: a.html, frontmatter: a.frontmatter, sectionId: resolve(a), archivedAt: a.archived ? old || now : null, order: a.order, updatedAt: a.updatedAt });
      put(a.path, target.id);
    } else if (a.type === 'conflict') {
      const copy = { id: `ny${world.seq++}`, html: a.html, frontmatter: a.frontmatter, sectionId: resolve(a), archivedAt: a.archived ? now : null, createdAt: now, order: now, updatedAt: now, deleted: false };
      notes.push(copy);
      if (a.path) {
        files.set(a.path, { text: Md.noteToFile(copy), mtime: now });
        put(a.path, copy.id);
      }
    } else if (a.type === 'write') {
      files.set(a.path, { text: a.text, mtime: now });
      put(a.path, a.id);
    } else if (a.type === 'move') {
      const { id: oldId, noteUpdatedAt, title, noteKey } = index.get(a.from);
      files.set(a.to, files.get(a.from));
      files.delete(a.from);
      index.delete(a.from);
      put(a.to, a.id ?? oldId, { noteUpdatedAt, title, noteKey });
    } else if (a.type === 'remove') {
      files.delete(a.path);
      index.delete(a.path);
    } else if (a.type === 'trash') {
      const t = byId(a.id);
      if (t && !t.trashedAt && !t.deleted) Object.assign(t, { trashedAt: now, archivedAt: null, updatedAt: now });
      index.delete(a.path);
    } else if (a.type === 'link') {
      put(a.path, a.id);
    }
  }
  world.settings.sectionFolders = { ...result.sectionFolders, ...created };
  world.settings.pendingRemovals = result.pendingRemovals;
}

// Som scan i Task 5: text kun for nye og ændrede filer. Mapper uden filer findes ikke.
// allowRemovals true: et ja til alle kendte filer.
function scan(world, { busyId = null, allowRemovals: allow = true } = {}) {
  const allowRemovals = allow ? [...world.index.keys()] : [];
  const files = new Map([...world.files].map(([path, f]) => {
    const hash = H(f.text);
    const known = world.index.get(path)?.hash === hash;
    return [path, { mtime: f.mtime, size: f.size ?? bytes(f.text), hash, ...(known ? {} : { text: f.text }) }];
  }));
  const dirs = [...new Set([...world.files.keys()].filter((p) => p.includes('/')).map((p) => p.split('/')[0]))];
  return {
    notes: structuredClone(world.notes), sections: structuredClone(world.sections), settings: structuredClone(world.settings),
    index: new Map(world.index), files, dirs, busyId, allowRemovals, now: world.now,
  };
}

function makeWorld(random) {
  const sections = SECTIONS.slice(0, 1 + Math.floor(random() * 3)).map((name, i) => ({ id: `s${i}`, name, createdAt: i, deleted: false }));
  const world = { notes: [], sections, settings: settings(), files: new Map(), index: new Map(), now: 100, seq: 0 };
  const count = 2 + Math.floor(random() * 6);
  for (let i = 0; i < count; i++) {
    const pick = random();
    world.notes.push({
      id: `n${i}`, html: `<h1>${TITLES[Math.floor(random() * TITLES.length)]}</h1><p>tekst ${i}</p>`, createdAt: i, updatedAt: 50, order: 50, deleted: false,
      sectionId: pick < 0.5 ? sections[Math.floor(random() * sections.length)].id : null, archivedAt: pick > 0.85 ? 40 : null,
    });
  }
  // Filer, der ligger i mappen i forvejen: kopier af noter et vilkårligt sted og andre filer.
  if (random() < 0.5) world.settings.excluded = [sections[0].id];
  for (let i = 0, extra = Math.floor(random() * 4); i < extra; i++) {
    const n = world.notes[Math.floor(random() * world.notes.length)];
    const dir = ['', 'Arkiv/', `${sections[0].name}/`, 'Foo/'][Math.floor(random() * 4)];
    const text = random() < 0.6 ? Md.noteToFile(n) : `# ${TITLES[Math.floor(random() * TITLES.length)]}\n\nfandtes ${i}\n`;
    const path = `${dir}Fandtes ${i}.md`;
    world.files.set(path, { text, mtime: 30 + i });
  }
  apply(world, Mappe.plan(scan(world)));
  return world;
}

// Tilfældige ændringer i mappen og i appen mellem to afstemninger.
function mutate(world, random) {
  const pick = (list) => list[Math.floor(random() * list.length)];
  const time = () => world.now + 1 + Math.floor(random() * 400);
  const k = world.seq++;
  for (let step = 0, steps = 1 + Math.floor(random() * 5); step < steps; step++) {
    const paths = [...world.files.keys()];
    const live = world.notes.filter((n) => !n.trashedAt && !n.deleted);
    const r = random();
    if (r < 0.12 && paths.length) {
      const p = pick(paths);
      const text = random() < 0.15 ? pick(['', '\n', '---\na: 1\n---\n']) : world.files.get(p).text + `\nrettet ${k}\n`;
      world.files.set(p, { text, mtime: time() });
    } else if (r < 0.2 && paths.length) {
      world.files.delete(pick(paths));
    } else if (r < 0.32 && paths.length) {
      const p = pick(paths);
      const name = p.split('/').pop();
      const to = pick([`Arkiv/${name}`, `${pick(SECTIONS)}/${name}`, `Flyttet ${k}.md`, `Ny mappe ${k}/${name}`, name]);
      if (!world.files.has(to) && ![...world.files.keys()].some((q) => Mappe.nameKey(q) === Mappe.nameKey(to))) {
        world.files.set(to, world.files.get(p));
        world.files.delete(p);
      }
    } else if (r < 0.42) {
      const to = pick([`${pick(TITLES)}.md`, `Ny ${k}.md`, `${pick(SECTIONS)}/${pick(TITLES)}.md`, `Ny mappe ${k}/Fil.md`, `Arkiv/${pick(TITLES)}.md`]);
      if (![...world.files.keys()].some((q) => Mappe.nameKey(q) === Mappe.nameKey(to))) {
        world.files.set(to, { text: pick([`# ${pick(TITLES)}\n\nny ${k}\n`, `\r\n* punkt ${k}\r\n`, '', `---\na: 1\n---\n# ${pick(TITLES)}\n`]), mtime: time(), ...(random() < 0.1 ? { size: 500000 } : {}) });
      }
    } else if (r < 0.46 && paths.length) {
      const p = pick(paths);
      world.files.set(`Kopi ${k}.md`, { ...world.files.get(p) });
    } else if (r < 0.5 && world.index.size) {
      // En fil flyttes udefra, og en ny fil får et navn, der kun afviger i store bogstaver eller
      // Unicode-form fra den gamle sti (kun mulig, fordi den gamle er væk).
      const old = pick([...world.index.keys()]);
      const parts = old.split('/');
      const name = parts.pop();
      const variant = random() < 0.5 ? name.normalize('NFD') : name[0] === name[0].toLowerCase() ? name[0].toUpperCase() + name.slice(1) : name[0].toLowerCase() + name.slice(1);
      const to = [...parts, variant].join('/');
      if (world.files.has(old) && to !== old) {
        world.files.set(`Flyttet ${k}.md`, world.files.get(old));
        world.files.delete(old);
        world.files.set(to, { text: pick(['', '---\ntags: x\n---\n', `# ${name.slice(0, -3)}\n\nbrugerens ${k}\n`]), mtime: time() });
        // Noten får en titel, der kun afviger i store bogstaver, så den ønsker den gamle sti igen.
        const owner = world.notes.find((n) => n.id === world.index.get(old).id);
        const t = name.slice(0, -3);
        if (owner && random() < 0.6) Object.assign(owner, { html: `<h1>${t[0] === t[0].toLowerCase() ? t[0].toUpperCase() : t[0].toLowerCase()}${t.slice(1)}</h1><p>retitel ${k}</p>`, updatedAt: time() });
      }
    } else if (r < 0.62 && live.length) {
      Object.assign(pick(live), { html: `<h1>${pick(TITLES)}</h1><p>appen ${k}</p>`, updatedAt: time() });
    } else if (r < 0.68 && live.length) {
      Object.assign(pick(live), { trashedAt: world.now, archivedAt: null, updatedAt: time() });
    } else if (r < 0.75 && live.length) {
      const n = pick(live);
      Object.assign(n, { archivedAt: n.archivedAt ? null : world.now, updatedAt: time() });
    } else if (r < 0.82 && live.length) {
      Object.assign(pick(live), { sectionId: random() < 0.3 ? null : pick(world.sections).id, updatedAt: time() });
    } else if (r < 0.88) {
      pick(world.sections).name = `${pick(SECTIONS)} ${k}`;
    } else if (r < 0.94) {
      const s = pick(world.sections);
      const from = world.settings.sectionFolders[s.id];
      const moved = paths.filter((p) => from && Mappe.nameKey(p.split('/')[0]) === Mappe.nameKey(from) && p.includes('/'));
      for (const p of moved) {
        world.files.set(`Omdøbt ${k}/${p.split('/').slice(1).join('/')}`, world.files.get(p));
        world.files.delete(p);
      }
    } else if (r < 0.955) {
      const s = pick(world.sections);
      const ex = new Set(world.settings.excluded);
      if (ex.has(s.id)) ex.delete(s.id); else ex.add(s.id);
      world.settings.excluded = [...ex];
    } else if (r < 0.97) {
      const t = world.notes.filter((n) => n.trashedAt && !n.deleted);
      if (t.length) Object.assign(pick(t), random() < 0.5 ? { trashedAt: null, updatedAt: time() } : { deleted: true, trashedAt: null, html: '', updatedAt: time() });
    } else if (r < 0.975) {
      Object.assign(pick(world.sections), { deleted: true });
    } else {
      world.notes.push({ id: `app${k}-${step}`, html: `<h1>${pick(TITLES)}</h1><p>ny i appen ${k}</p>`, createdAt: time(), updatedAt: time(), order: time(), deleted: false,
        sectionId: random() < 0.5 ? pick(world.sections).id : null, ...(random() < 0.2 ? { frontmatter: '---\ntags: app\n---\n' } : {}) });
    }
  }
  world.now += 500;
}

// Sikkerhedsreglerne for én plan.
function checkSafety(s, result, label) {
  const owner = new Map([...s.index].map(([p, e]) => [p, e.id]));
  const changed = (p) => s.files.has(p) && s.index.get(p)?.hash !== s.files.get(p).hash;
  const saved = new Set(); // stier, hvis indhold er læst ind
  const savedIds = new Set(); // noter, hvis fil har fået en konfliktkopi
  const created = new Set();
  const exists = (p) => [...s.files.keys(), ...created].some((q) => Mappe.nameKey(q) === Mappe.nameKey(p));
  const skipped = new Set(result.skipped);
  const knownHashes = new Set([...s.index.values()].map((e) => e.hash));
  const imported = new Set();
  const linked = new Set();
  // En fil, som indekset ikke kendte, fjernes kun, når den er læst ind, eller når dens indhold er
  // kendt (en fil, der er flyttet udefra). Flyttes må den også, når den er forbundet med en note
  // (fx når sektionens mappe får nyt navn).
  const mayLeave = (p, move) => !s.files.has(p) || s.index.has(p) || imported.has(p) || knownHashes.has(s.files.get(p).hash) || (move && linked.has(p));
  const mayChange = (p, id) => {
    if (!s.files.has(p)) return created.has(p);
    if (owner.get(p) !== id) return false;
    return !changed(p) || saved.has(p) || savedIds.has(id);
  };
  for (const a of result.actions) {
    const where = `${label}: ${JSON.stringify(a)}`;
    for (const p of [a.path, a.from, a.to].filter(Boolean)) assert.ok(!skipped.has(p), `store filer røres ikke: ${where}`);
    if (s.busyId) {
      assert.ok(!(['import', 'move'].includes(a.type) && a.id === s.busyId), `noten i brug: ${where}`);
      assert.ok(!(a.type === 'conflict' && a.ofId === s.busyId), `noten i brug: ${where}`);
    }
    if (a.type === 'import') {
      saved.add(a.path);
      imported.add(a.path);
      owner.set(a.path, a.id);
    } else if (a.type === 'link') {
      owner.set(a.path, a.id);
      saved.add(a.path);
      linked.add(a.path);
    } else if (a.type === 'conflict') {
      assert.ok(!a.path || !exists(a.path), `konfliktkopien overskriver intet: ${where}`);
      created.add(a.path);
      savedIds.add(a.ofId);
    } else if (a.type === 'write') {
      // En eksisterende fil med samme navn (store bogstaver, Unicode-form) skal være notens egen, på præcis denne sti.
      const same = [...s.files.keys()].filter((q) => Mappe.nameKey(q) === Mappe.nameKey(a.path));
      assert.ok(same.every((q) => q === a.path && owner.get(q) === a.id), `write rammer ikke en andens fil: ${where}`);
      assert.ok(!exists(a.path) || mayChange(a.path, a.id), `write overskriver kun egne, uændrede filer: ${where}`);
      created.add(a.path);
    } else if (a.type === 'move') {
      assert.ok(mayChange(a.from, a.id ?? owner.get(a.from)), `move tager kun egne, uændrede filer: ${where}`);
      assert.ok(mayLeave(a.from, true), `move tager ikke ukendte filer: ${where}`);
      assert.ok(!exists(a.to), `move overskriver intet: ${where}`);
      created.add(a.to);
      owner.set(a.to, a.id);
    } else if (a.type === 'remove') {
      assert.ok(mayChange(a.path, a.id), `remove fjerner kun egne, uændrede filer: ${where}`);
      assert.ok(mayLeave(a.path), `remove fjerner ikke ukendte filer: ${where}`);
    } else if (a.type === 'trash') {
      assert.ok(!s.files.has(a.path), `trash kun for forsvundne filer: ${where}`);
    }
  }
}

// Intet indhold går tabt: ændrede noter og nye eller ændrede filer findes bagefter i en levende
// note eller en fil. En rettet note ryger ikke i papirkurven, fordi dens fil er slettet udefra.
function checkNothingLost(before, world, label) {
  const key = (html) => Md.normalize(html).replace(/ \(konflikt\)/g, '');
  const live = (n) => !n.trashedAt && !n.deleted;
  const have = new Set([...world.notes.filter(live).map((n) => key(n.html)), ...[...world.files.values()].map((f) => key(Md.fileToNote(f.text).html))]);
  for (const n of before.notes) {
    const e = [...before.index.values()].find((x) => x.id === n.id);
    // Kun levende noter, hvis tekst er rettet siden sidste afstemning (ny placering alene tæller ikke).
    if (live(n) && Md.normalize(n.html) && (!e || Mappe.syncFields(n).noteKey !== e.noteKey)) assert.ok(have.has(key(n.html)), `${label}: noten ${n.id} er bevaret`);
  }
  const known = new Set([...before.index.values()].map((e) => e.hash));
  for (const [p, f] of before.files) {
    if (f.text === undefined || f.size > 400000 || known.has(f.hash)) continue; // flyttede filer er kendte
    if (!Md.normalize(Md.fileToNote(f.text).html)) continue; // en tom fil har intet at miste
    assert.ok(have.has(key(Md.fileToNote(f.text).html)), `${label}: filen ${p} er bevaret`);
  }
}

test('egenskab: planen overskriver eller fjerner aldrig noget, der ikke er læst ind', () => {
  for (let seed = 1; seed <= 300; seed++) {
    const random = rng(seed);
    const world = makeWorld(random);
    for (let round = 0; round < 3; round++) {
      mutate(world, random);
      const busy = random() < 0.4 ? world.notes[Math.floor(random() * world.notes.length)].id : null;
      const s = scan(world, { busyId: busy, allowRemovals: random() < 0.5 });
      const result = Mappe.plan(s);
      checkSafety(s, result, `frø ${seed}, runde ${round}`);
      const before = structuredClone(s);
      apply(world, result);
      checkNothingLost(before, world, `frø ${seed}, runde ${round}`);
      // En fil, der venter på svar, bliver ved med at vente, også når indekset er vokset.
      if (result.pendingRemovals.length && !s.allowRemovals.length) {
        const again = Mappe.plan(scan(world, { allowRemovals: false }));
        for (const a of again.actions) assert.ok(!(a.type === 'trash' && result.pendingRemovals.includes(a.path)), `frø ${seed}, runde ${round}: ${a.path} venter stadig`);
        assert.ok(result.pendingRemovals.every((p) => again.pendingRemovals.includes(p)), `frø ${seed}, runde ${round}: stadig på listen`);
      }
    }
  }
});

test('egenskab: efter én afstemning er der intet at gøre', () => {
  for (let seed = 1; seed <= 300; seed++) {
    const random = rng(seed * 7919);
    const world = makeWorld(random);
    assert.deepStrictEqual(Mappe.plan(scan(world)).actions, [], `frø ${seed}: første afstemning er færdig`);
    for (let round = 0; round < 3; round++) {
      mutate(world, random);
      const s = scan(world);
      const result = Mappe.plan(s);
      checkSafety(s, result, `frø ${seed}, runde ${round}`);
      apply(world, result);
      world.now += 1;
      const again = Mappe.plan(scan(world));
      assert.deepStrictEqual(again.actions, [], `frø ${seed}, runde ${round}: ${JSON.stringify(result.actions)}`);
    }
  }
});

/* ---------- Rettelser efter review ---------- */

test('en fil med samme indhold som en note i en sektion, der er holdt ude, får lov at ligge', () => {
  const sections = [{ id: 's1', name: 'Privat', createdAt: 1 }];
  const a = note('a', 'Hemmelig', { sectionId: 's1' });
  const r = plan({ notes: [a], sections, excluded: ['s1'], files: { 'Hemmelig.md': textOf(a) } });
  assert.deepStrictEqual(r.actions, []);
});

test('første afstemning: en fil med samme indhold beholder sin plads, og noten følger med', () => {
  const b = note('b', 'B', { order: 7 });
  const c = note('c', 'C');
  const r = plan({ notes: [b, c], files: { 'Foo/B.md': textOf(b), 'Arkiv/C.md': textOf(c) } });
  assert.deepStrictEqual(r.actions, [
    { type: 'newSection', folder: 'Foo' },
    { type: 'import', id: 'c', path: 'Arkiv/C.md', html: c.html, frontmatter: null, sectionFolder: null, sectionId: null, archived: true, createdAt: 1, order: 10, updatedAt: 1000 },
    { type: 'import', id: 'b', path: 'Foo/B.md', html: b.html, frontmatter: null, sectionFolder: 'Foo', sectionId: null, archived: false, createdAt: 1, order: 7, updatedAt: 1000 },
  ]);
  // En mappe, hvor den eneste fil forbindes med en note på samme plads, giver ingen ny sektion.
  const sections = [{ id: 's1', name: 'Arbejde', createdAt: 1 }];
  const d = note('d', 'D', { sectionId: 's1' });
  assert.deepStrictEqual(plan({ notes: [d], sections, files: { 'Arbejde/D.md': textOf(d) } }).actions, [{ type: 'link', id: 'd', path: 'Arbejde/D.md' }]);
});

test('en rettelse i appen omdøber ikke en fil, der er omdøbt udefra; en ny titel gør', () => {
  const b = note('b', 'B');
  const edited = { ...b, html: '<h1>B</h1><p>rettet i appen</p>', updatedAt: 900 };
  const r = plan({ notes: [edited], index: { 'B.md': { id: 'b', text: textOf(b) } }, files: { 'B.md': null, 'Omdøbt.md': textOf(b) } });
  assert.deepStrictEqual(r.actions, [
    { type: 'link', id: 'b', path: 'Omdøbt.md' },
    { type: 'write', id: 'b', path: 'Omdøbt.md', text: '# B\n\nrettet i appen\n' },
  ]);
  // Ny titel: filen får titlens navn, også når det er notens egen, forsvundne sti.
  const p = { id: 'p', html: '<h1>Plan</h1>', createdAt: 1, updatedAt: 900 };
  const r2 = plan({ notes: [p], index: { 'Plan.md': { id: 'p', text: '# plan\n' } }, files: { 'Plan.md': null, 'X.md': '# plan\n' } });
  assert.deepStrictEqual(r2.actions, [
    { type: 'link', id: 'p', path: 'X.md' },
    { type: 'move', id: 'p', from: 'X.md', to: 'Plan.md' },
    { type: 'write', id: 'p', path: 'Plan.md', text: '# Plan\n' },
  ]);
});

test('kun ny placering i appen giver ingen konfliktkopi', () => {
  const sections = [{ id: 's1', name: 'Arbejde', createdAt: 1, deleted: true }];
  const a = note('a', 'A', { sectionId: 's1' });
  const r = plan({ notes: [{ ...a, archivedAt: 900, updatedAt: 900 }], sections, sectionFolders: { s1: 'Arbejde' },
    index: { 'Arbejde/A.md': { id: 'a', text: textOf(a) } }, files: { 'Arbejde/A.md': { text: '# A\n\nfra Claude\n', mtime: 600 } } });
  assert.deepStrictEqual(r.actions, [
    { type: 'import', id: 'a', path: 'Arbejde/A.md', html: '<h1>A</h1><p>fra Claude</p>', frontmatter: null, sectionFolder: null, sectionId: 's1', archived: true, createdAt: 1, order: 1000, updatedAt: 1000 },
    { type: 'move', id: 'a', from: 'Arbejde/A.md', to: 'Arkiv/A.md' },
  ]);
});

test('en tom eller titelløs fil tømmer ikke noten og bliver ikke overskrevet', () => {
  const a = note('a', 'A', { body: 'vigtigt' });
  for (const text of ['', '\n\n', '---\na: 1\n---\n']) {
    assert.deepStrictEqual(plan({ notes: [a], synced: { 'A.md': 'a' }, files: { 'A.md': { text, mtime: 600 } } }).actions, [], JSON.stringify(text));
    const edited = { ...a, html: '<h1>A</h1><p>nyt</p>', updatedAt: 900 };
    assert.deepStrictEqual(plan({ notes: [edited], index: { 'A.md': { id: 'a', text: textOf(a) } }, files: { 'A.md': { text, mtime: 600 } } }).actions, [], JSON.stringify(text));
  }
});

test('en note flyttes aldrig over en fil, hvis navn kun afviger i store bogstaver eller Unicode-form', () => {
  // Filen er flyttet udefra, og brugeren har lavet en tom Plan.md. Noten får ny titel.
  const p = { id: 'p', html: '<h1>Plan</h1>', createdAt: 1, updatedAt: 900 };
  const r = plan({ notes: [p], index: { 'plan.md': { id: 'p', text: '# plan\n' } }, files: { 'plan.md': null, 'X.md': '# plan\n', 'Plan.md': '' } });
  assert.deepStrictEqual(r.actions, [
    { type: 'link', id: 'p', path: 'X.md' },
    { type: 'move', id: 'p', from: 'X.md', to: 'Plan 2.md' },
    { type: 'write', id: 'p', path: 'Plan 2.md', text: '# Plan\n' },
  ]);

  // Samme med Café.md i NFC i indekset og en fil med kun frontmatter i NFD.
  const nfc = 'Café.md'.normalize('NFC');
  const nfd = 'Café.md'.normalize('NFD');
  const c = { id: 'c', html: '<h1>Café</h1>', createdAt: 1, updatedAt: 900 };
  const r2 = plan({ notes: [c], index: { [nfc]: { id: 'c', text: '# café\n' } }, files: { [nfc]: null, 'Y.md': '# café\n', [nfd]: '---\ntags: x\n---\n' } });
  for (const a of r2.actions) for (const path of [a.path, a.to]) assert.notStrictEqual(path && Mappe.nameKey(path), Mappe.nameKey(nfc), JSON.stringify(a));
  assert.strictEqual(r2.actions.find((a) => a.type === 'move').to, 'Café 2.md');
});

test('en note, der er rettet i appen, vinder over en fil, der er slettet udefra', () => {
  const a = note('a', 'A');
  const edited = { ...a, html: '<h1>A</h1><p>rettet i appen</p>', updatedAt: 900 };
  const r = plan({ notes: [edited], index: { 'A.md': { id: 'a', text: textOf(a) } }, files: { 'A.md': null } });
  assert.deepStrictEqual(r.actions, [{ type: 'write', id: 'a', path: 'A.md', text: '# A\n\nrettet i appen\n' }]);
  assert.deepStrictEqual(r.pendingRemovals, []);

  // Kun ny placering tæller ikke som en rettelse: noten ryger i papirkurven som før.
  const moved = { ...a, archivedAt: 900, updatedAt: 900 };
  assert.deepStrictEqual(plan({ notes: [moved, note('b', 'B'), note('c', 'C'), note('d', 'D'), note('e', 'E')],
    synced: { 'B.md': 'b', 'C.md': 'c', 'D.md': 'd', 'E.md': 'e' }, index: { 'A.md': { id: 'a', text: textOf(a) } }, files: { 'A.md': null } }).actions,
  [{ type: 'trash', id: 'a', path: 'A.md' }]);

  // Også når mange filer forsvinder på én gang: den rettede skrives, de andre venter på svar.
  const notes = Array.from({ length: 44 }, (_, i) => note(`n${i}`, `Note ${i}`));
  const synced = Object.fromEntries(notes.map((n, i) => [`Note ${i}.md`, n.id]));
  const gone = Object.fromEntries(notes.slice(0, 12).map((_, i) => [`Note ${i}.md`, null]));
  delete synced['Note 0.md'];
  const index = { 'Note 0.md': { id: 'n0', text: textOf(notes[0]) } };
  notes[0] = { ...notes[0], html: '<h1>Note 0</h1><p>ny</p>', updatedAt: 900 };
  const many = plan({ notes, synced, index, files: gone });
  assert.deepStrictEqual(many.actions, [{ type: 'write', id: 'n0', path: 'Note 0.md', text: '# Note 0\n\nny\n' }]);
  assert.strictEqual(many.pendingRemovals.length, 11);
  assert.ok(!many.pendingRemovals.includes('Note 0.md'));
});

test('en forsvundet fil, der venter på svar, bliver ved med at vente', () => {
  const notes = Array.from({ length: 44 }, (_, i) => note(`n${i}`, `Note ${i}`));
  const synced = Object.fromEntries(notes.map((n, i) => [`Note ${i}.md`, n.id]));
  const files = { 'Note 0.md': null };
  // Alene ville én af 44 gå direkte i papirkurven, men brugeren er allerede spurgt.
  const r = plan({ notes, synced, files, pendingRemovals: ['Note 0.md'] });
  assert.deepStrictEqual(r.actions, []);
  assert.deepStrictEqual(r.pendingRemovals, ['Note 0.md']);
  // Svarer brugeren ja, ryger den i papirkurven.
  assert.deepStrictEqual(plan({ notes, synced, files, pendingRemovals: ['Note 0.md'], allowRemovals: ['Note 0.md'] }).actions, [{ type: 'trash', id: 'n0', path: 'Note 0.md' }]);
  // Dukker filen op igen, venter intet.
  assert.deepStrictEqual(plan({ notes, synced, pendingRemovals: ['Note 0.md'] }), { actions: [], pendingRemovals: [], skipped: [], sectionFolders: {} });
});

// En sektion fra appen uden husket mappe (første forbindelse, eller efter skift af mappe) og en
// mappe på disken med præcis samme navn, også når navnet har tegn, som safeName fjerner.
test('en sektion uden husket mappe bruger mappen med præcis samme navn', () => {
  const sections = [{ id: 's1', name: 'Idéer #1', createdAt: 1 }];
  const a = note('a', 'A', { sectionId: 's1' });
  const b = note('b', 'B', { sectionId: 's1' });
  for (const dir of ['Idéer #1', 'Idéer #1'.normalize('NFD'), 'idéer #1']) {
    const r = plan({ notes: [a, b], sections, files: { [`${dir}/A.md`]: textOf(a), [`${dir}/C.md`]: '# C\n' }, sectionFolders: {} });
    assert.deepStrictEqual(sorted(types(r)), ['import', 'link', 'write'], dir);
    assert.strictEqual(r.actions.find((x) => x.type === 'import').sectionId, 's1');
    assert.strictEqual(r.actions.find((x) => x.type === 'write').path, `${dir}/B.md`);
    assert.deepStrictEqual(r.sectionFolders, { s1: dir });
  }
});

test('mappen med præcis samme navn går forud for en ældre sektion, der får samme sikre navn', () => {
  const sections = [{ id: 's1', name: 'Idéer: 1', createdAt: 1 }, { id: 's2', name: 'Idéer 1', createdAt: 2 }];
  const r = plan({ sections, files: { 'Idéer 1/A.md': '# A\n' } });
  assert.strictEqual(r.actions[0].sectionId, 's2');
  assert.deepStrictEqual(r.sectionFolders, { s1: 'Idéer 1 2', s2: 'Idéer 1' });
});

test('en omdøbning, der kun ændrer Unicode-form, flytter ikke mappen', () => {
  const a = note('a', 'A', { sectionId: 's1' });
  const sections = [{ id: 's1', name: 'Idéer #1'.normalize('NFD'), createdAt: 1 }];
  const r = plan({ notes: [a], sections, synced: { 'Idéer #1/A.md': 'a' }, sectionFolders: { s1: 'Idéer #1' } });
  assert.deepStrictEqual(r.actions, []);
  assert.deepStrictEqual(r.sectionFolders, { s1: 'Idéer #1' });
});

// Er en fil omdøbt og samtidig blevet ulæselig, ligner den en forsvundet fil. Så spørges der.
test('en forsvundet fil, der kan være omdøbt til en ulæst fil, venter på svar', () => {
  const notes = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => note(id, id.toUpperCase()));
  const synced = Object.fromEntries(notes.map((n) => [`${n.id.toUpperCase()}.md`, n.id]));
  const s = state({ notes, synced, files: { 'A.md': null, 'Nyt navn.md': '# A\n' } });
  s.files.get('Nyt navn.md').undecodable = true;
  const r = Mappe.plan(s);
  assert.deepStrictEqual(r.actions, []);
  assert.deepStrictEqual(r.pendingRemovals, ['A.md']);
  // Med et ja kommer noten i papirkurven, og en ulæst fil et helt andet sted har ingen betydning.
  assert.deepStrictEqual(types(Mappe.plan({ ...s, allowRemovals: ['A.md'] })), ['trash']);
  const t = state({ notes, synced, files: { 'A.md': null, 'Andet/X.md': '# X\n' } });
  t.files.get('Andet/X.md').undecodable = true;
  assert.deepStrictEqual(types(Mappe.plan(t)), ['trash']);
});
