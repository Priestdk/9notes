// Kør med: node --test test/
// Browserdelen af mappen mod en mappe i hukommelsen med samme metoder som FileSystemDirectoryHandle.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const named = (name) => Object.assign(new Error(name), { name });

function makeFile(name, text) {
  const file = {
    kind: 'file', name, data: Buffer.from(text), mtime: 1, fail: null,
    async getFile() {
      const { data, mtime } = file;
      return {
        lastModified: mtime, size: data.length,
        async arrayBuffer() {
          if (file.fail) throw named(file.fail);
          return Uint8Array.from(data).buffer;
        },
      };
    },
    async createWritable() {
      let next = Buffer.alloc(0);
      return {
        async write(d) { next = Buffer.from(d); },
        async close() { file.data = next; file.mtime++; },
        async abort() {},
      };
    },
  };
  return file;
}

function makeDir(name, content = {}) {
  const kids = new Map();
  const dir = {
    kind: 'directory', name, kids, failRemove: new Set(),
    async *entries() { yield* [...kids]; },
    async getDirectoryHandle(n, { create } = {}) {
      if (!kids.has(n) && create) kids.set(n, makeDir(n));
      if (!kids.has(n)) throw named('NotFoundError');
      return kids.get(n);
    },
    async getFileHandle(n, { create } = {}) {
      if (!kids.has(n) && create) kids.set(n, makeFile(n, ''));
      if (!kids.has(n)) throw named('NotFoundError');
      return kids.get(n);
    },
    async removeEntry(n) {
      if (!kids.has(n)) throw named('NotFoundError');
      if (dir.failRemove.has(n) || kids.get(n).kids?.size) throw named('InvalidModificationError');
      kids.delete(n);
    },
    async isSameEntry(other) { return other === dir; },
  };
  for (const [n, c] of Object.entries(content)) kids.set(n, typeof c === 'string' ? makeFile(n, c) : makeDir(n, c));
  return dir;
}

const tree = (dir) => Object.fromEntries([...dir.kids].map(([n, k]) => [n, k.kids ? tree(k) : k.data.toString()]));

// Et 9Notes-vindue. shared har kanalen, låsen og lagrene, som vinduerne deler.
function openWindow(shared, { ackDelay } = {}) {
  const listeners = {};
  const win = {
    console: { warn() {} }, TextEncoder, TextDecoder, crypto, setTimeout: (fn, ms) => { const t = setTimeout(fn, ackDelay && ms === 5000 ? ackDelay : ms); t.unref(); return t; }, clearTimeout,
    setInterval: () => 0,
    addEventListener: (type, fn) => { listeners[type] = fn; },
    matchMedia: () => ({ matches: false }),
    BroadcastChannel: class {
      constructor() { shared.channels.push(this); }
      postMessage(data) { for (const c of shared.channels) if (c !== this) queueMicrotask(() => c.onmessage?.({ data })); }
    },
    navigator: { locks: { request: async (_name, a, b) => {
      const fn = b ?? a;
      if (!shared.locked) { shared.locked = true; return fn({}); }
      if (b) return fn(null);
      return new Promise((resolve) => { shared.waiting = () => { shared.locked = true; resolve(fn({})); }; });
    } } },
    nineApp: {
      busyId: () => null, aiChosen: () => false,
      folderDefaults: () => ({ archive: 'Arkiv', tasks: 'Opgaver', fallback: 'Ny note', sectionFallback: 'Sektion', conflict: 'konflikt' }),
      folderApp: { notes: async () => shared.notes, sections: async () => [], importNote: async () => 'ny', trashNote: async () => {} },
      listApp: { lists: async () => shared.lists, tasks: async () => shared.tasks, createList: async ({ name }) => { shared.lists.push({ id: name, name, createdAt: 1, updatedAt: 1 }); return name; }, createTasks: async (listId, creates) => creates.map((c, i) => { shared.tasks.push({ id: `${listId}${i}`, listId, ...c }); return `${listId}${i}`; }) },
      local: {
        get: async () => shared.settings,
        getAll: async () => [...shared.files.values()],
        put: async (_s, rec) => { shared.files.set(rec.path, rec); },
        delete: async (_s, key) => { shared.files.delete(key); },
        clear: async () => { shared.files.clear(); },
        merge: async (_s, _k, patch) => { shared.settings = { ...shared.settings, ...patch }; },
      },
    },
  };
  win.window = win.self = win;
  vm.createContext(win);
  for (const f of ['md.js', 'net.js', 'ai.js', 'vejledning.js', 'mappe.js', 'opgaver.js', 'mappe-browser.js']) vm.runInContext(fs.readFileSync(path.join(__dirname, '..', f), 'utf8'), win);
  return win;
}
const makeShared = (extra) => ({ channels: [], locked: false, waiting: null, settings: undefined, files: new Map(), notes: [], lists: [], tasks: [], ...extra });
const folderOf = (root) => openWindow(makeShared()).NineMappe.createFolder(root, { tasks: 'Opgaver' });
const statOf = async (folder, p) => {
  const { mtime, size } = (await folder.list()).files.find((f) => f.path === p);
  return { mtime, size };
};
const until = async (fn) => {
  for (let i = 0; i < 200; i++) { if (fn()) return; await new Promise((r) => setTimeout(r, 5)); }
  assert.fail('ventede for længe');
};

test('list springer skjulte filer, andre filtyper, CLAUDE.md og opgavemappen over', async () => {
  const f = folderOf(makeDir('m', { 'A.md': 'a', 'CLAUDE.md': 'x', '.skjult.md': 'x', 'b.png': 'x', Opgaver: { 'O.md': 'x' }, Job: { 'CLAUDE.md': 'c', Kunder: { 'B.md': 'b' } } }));
  const { files, dirs } = await f.list();
  assert.deepStrictEqual(Array.from(files, (x) => x.path).sort(), ['A.md', 'Job/CLAUDE.md', 'Job/Kunder/B.md']);
  assert.deepStrictEqual([...dirs].sort(), ['Job', 'Opgaver']);
});

test('read skelner mellem en låst fil, en fil, der ikke er UTF-8, og manglende adgang', async () => {
  const root = makeDir('m', { 'A.md': 'a', 'B.md': 'b' });
  const f = folderOf(root);
  root.kids.get('A.md').fail = 'NotReadableError';
  await assert.rejects(f.read('A.md'), { code: 'unreadable' });
  root.kids.get('A.md').fail = 'NotAllowedError';
  await assert.rejects(f.read('A.md'), (e) => e.name === 'NotAllowedError' && e.code === undefined);
  root.kids.get('B.md').data = Buffer.from([0xff, 0xfe, 0x41]);
  await assert.rejects(f.read('B.md'), { code: 'undecodable' });
});

test('write og remove rører ikke en fil, der er ændret', async () => {
  const root = makeDir('m', { 'A.md': 'a' });
  const f = folderOf(root);
  const stat = await statOf(f, 'A.md');
  root.kids.get('A.md').mtime = 9;
  await assert.rejects(f.write('A.md', 'ny', stat), { code: 'changed' });
  await assert.rejects(f.remove('A.md', stat), { code: 'changed' });
  await assert.rejects(f.write('a.md', 'ny', null), { code: 'changed' }); // samme navn på macOS
  assert.deepStrictEqual(tree(root), { 'A.md': 'a' });
});

test('move kopierer, når browserens egen flytning ikke virker, og rydder den tomme mappe', async () => {
  for (const move of [undefined, async () => { throw named('NotSupportedError'); }]) {
    const root = makeDir('m', { Job: { 'A.md': 'a' } });
    root.kids.get('Job').kids.get('A.md').move = move;
    const f = folderOf(root);
    await f.move('Job/A.md', 'Arkiv/A.md', await statOf(f, 'Job/A.md'));
    assert.deepStrictEqual(tree(root), { Arkiv: { 'A.md': 'a' } });
  }
});

test('move efterlader ikke en kopi, når kilden ikke kan fjernes', async () => {
  const root = makeDir('m', { Job: { 'A.md': 'a' }, Arkiv: { 'X.md': 'x' } });
  root.kids.get('Job').failRemove.add('A.md');
  const f = folderOf(root);
  await assert.rejects(f.move('Job/A.md', 'Arkiv/A.md', await statOf(f, 'Job/A.md')), { name: 'InvalidModificationError' });
  assert.deepStrictEqual(tree(root), { Job: { 'A.md': 'a' }, Arkiv: { 'X.md': 'x' } });
});

test('move overskriver ikke en fil, der er kommet til', async () => {
  const root = makeDir('m', { 'A.md': 'a', 'B.md': 'b' });
  const f = folderOf(root);
  await assert.rejects(f.move('A.md', 'B.md', await statOf(f, 'A.md')), { code: 'changed' });
  assert.deepStrictEqual(tree(root), { 'A.md': 'a', 'B.md': 'b' });
});

test('et vindue uden låsen får besked, når ændringen er udført', async () => {
  const shared = makeShared({ notes: [{ id: 'a', html: '<h1>A</h1>', createdAt: 1, updatedAt: 1 }] });
  const one = openWindow(shared);
  const two = openWindow(shared);
  one.NineMappe.start();
  two.NineMappe.start();
  const root = makeDir('Noter');
  await two.NineMappe.connect(root);
  assert.strictEqual(shared.settings.connected, true);
  await until(() => two.NineMappe.status().lastSync);
  assert.deepStrictEqual(tree(root), { 'A.md': '# A\n' });
  assert.strictEqual(two.NineMappe.status().progress, null);
});

test('svarer vinduet med låsen ikke, meldes en fejl', async () => {
  const shared = makeShared({ locked: true });
  const two = openWindow(shared, { ackDelay: 20 });
  two.NineMappe.start();
  const alive = setTimeout(() => {}, 1000);
  await assert.rejects(two.NineMappe.connect(makeDir('Noter')), /svarer ikke/);
  clearTimeout(alive);
});

test('en ændring, der venter, udføres, når vinduet selv får låsen', async () => {
  const shared = makeShared({ locked: true });
  const two = openWindow(shared);
  two.NineMappe.start();
  const done = two.NineMappe.connect(makeDir('Noter'));
  await until(() => shared.waiting);
  shared.waiting();
  await done;
  assert.strictEqual(shared.settings.connected, true);
});

test('en fejl to gange i træk tælles og nulstilles, når mappen kan læses igen', async () => {
  const root = makeDir('Noter', { 'A.md': 'a' });
  const w = openWindow(makeShared({ settings: { handle: root, connected: true, archive: 'Arkiv', tasks: 'Opgaver' } }));
  const entries = root.entries;
  root.entries = async function* () { throw named('UnknownError'); };
  w.NineMappe.start();
  await until(() => w.NineMappe.status().failures === 1);
  await w.NineMappe.confirmRemovals([]);
  assert.strictEqual(w.NineMappe.status().failures, 2);
  root.entries = entries;
  await w.NineMappe.confirmRemovals([]);
  assert.strictEqual(w.NineMappe.status().failures, 0);
  assert.strictEqual(w.NineMappe.status().state, 'ok');
});

test('listTasks finder opgavemappen uanset store bogstaver og kun filerne direkte i den', async () => {
  const f = folderOf(makeDir('m', { opgaver: { 'A.md': 'a', 'b.png': 'x', '.c.md': 'x', Under: { 'D.md': 'd' } } }));
  const { dir, files } = await f.listTasks('Opgaver');
  assert.strictEqual(dir, 'opgaver');
  assert.deepStrictEqual(Array.from(files, (x) => x.path), ['opgaver/A.md']);
  assert.strictEqual((await folderOf(makeDir('m')).listTasks('Opgaver')).dir, null);
});

test('opgavelisterne kommer kun med, når de er slået til, og bliver liggende, når de slås fra', async () => {
  const shared = makeShared({
    notes: [{ id: 'a', html: '<h1>A</h1>', createdAt: 1, updatedAt: 1 }],
    lists: [{ id: 'L', name: 'Indkøb', createdAt: 1, updatedAt: 1 }],
    tasks: [{ id: 't', listId: 'L', text: 'Mælk', done: false, createdAt: 1, updatedAt: 1 }],
  });
  const { NineMappe: m } = openWindow(shared);
  const root = makeDir('Noter', { Opgaver: { 'Ferie.md': '- [ ] Pas\n' } });
  m.start();
  await m.connect(root);
  assert.strictEqual(shared.lists.length, 1);
  assert.strictEqual(await m.newListFiles(), 1);
  await m.setLists(true);
  assert.deepStrictEqual(tree(root), { 'A.md': '# A\n', Opgaver: { 'Ferie.md': '- [ ] Pas\n', 'Indkøb.md': '# Indkøb\n\n- [ ] Mælk\n' } });
  assert.deepStrictEqual([shared.lists.length, m.status().fileCount, m.status().state], [2, 3, 'ok']);
  await m.setLists(false);
  shared.tasks[0].text = 'Ost';
  shared.tasks[0].updatedAt = 5;
  await m.confirmRemovals([]);
  assert.strictEqual(tree(root).Opgaver['Indkøb.md'], '# Indkøb\n\n- [ ] Mælk\n');
  await m.setLists(true);
  assert.strictEqual(tree(root).Opgaver['Indkøb.md'], '# Indkøb\n\n- [ ] Ost\n');
});

const RULES = { id: 'r', html: '<h1>Vejledning til AI</h1><p>Søg først.</p>', createdAt: 1, updatedAt: 1 };

test('vejledningen lægges kun i mappen, når den er slået til, og fjernes igen', async () => {
  const shared = makeShared({ notes: [{ ...RULES }] });
  const { NineMappe: m } = openWindow(shared);
  const root = makeDir('Noter', { 'CLAUDE.md': '# Mine egne\n' });
  m.start();
  await m.connect(root);
  assert.deepStrictEqual(Object.keys(tree(root)).sort(), ['CLAUDE.md', 'Vejledning til AI.md']);
  assert.strictEqual(tree(root)['CLAUDE.md'], '# Mine egne\n');
  assert.deepStrictEqual([...await m.guideFiles()], ['CLAUDE.md']);

  await m.setGuide(true);
  assert.ok(tree(root)['CLAUDE.md'].startsWith('# Mine egne\n'));
  assert.ok(tree(root)['AGENTS.md'].includes('`Vejledning til AI.md`'));
  assert.deepStrictEqual({ ...m.status().guide }, { 'CLAUDE.md': 'ok', 'AGENTS.md': 'ok' });
  assert.strictEqual(m.status().fileCount, 1); // de to filer er ikke noter
  const mtime = root.kids.get('AGENTS.md').mtime;
  await m.confirmRemovals([]);
  assert.strictEqual(root.kids.get('AGENTS.md').mtime, mtime); // skrives kun, når noget er ændret

  shared.notes[0].trashedAt = 9;
  shared.notes[0].updatedAt = 9;
  await m.confirmRemovals([]);
  assert.ok(!tree(root)['AGENTS.md'].includes('Vejledning til AI.md'));

  await m.setGuide(false);
  assert.deepStrictEqual(tree(root), { 'CLAUDE.md': '# Mine egne\n' });
  assert.deepStrictEqual({ ...m.status().guide }, {});
});

test('en rettet vejledning eller en fil, der ikke kan læses, røres ikke og stopper ikke noterne', async () => {
  const shared = makeShared({ notes: [{ ...RULES }] });
  const { NineMappe: m } = openWindow(shared);
  const root = makeDir('Noter');
  m.start();
  await m.connect(root);
  await m.setGuide(true);
  const file = root.kids.get('CLAUDE.md');
  file.data = Buffer.from(file.data.toString().replace('`Arkiv/`', '`Andet/`'));
  file.mtime++;
  root.kids.get('AGENTS.md').data = Buffer.from([0xff, 0xfe]);
  shared.notes.push({ id: 'n', html: '<h1>Ny</h1>', createdAt: 1, updatedAt: 1 });
  await m.confirmRemovals([]);
  assert.deepStrictEqual({ ...m.status().guide }, { 'CLAUDE.md': 'edited', 'AGENTS.md': 'error' });
  assert.strictEqual(m.status().state, 'ok');
  assert.ok(tree(root)['Ny.md'] && tree(root)['CLAUDE.md'].includes('`Andet/`'));
  await m.setGuide(false);
  assert.ok(tree(root)['CLAUDE.md'].includes('`Andet/`'));
  await m.setGuide(true); // brugeren har valgt den igen
  assert.ok(tree(root)['CLAUDE.md'].includes('`Arkiv/`'));
});

test('en ny mappe får ikke vejledningen af sig selv, men den samme mappe beholder valget', async () => {
  const shared = makeShared({ notes: [{ ...RULES }] });
  const { NineMappe: m } = openWindow(shared);
  const root = makeDir('Noter'), other = makeDir('Andre');
  m.start();
  await m.connect(root);
  await m.setGuide(true);
  await m.disconnect();
  root.kids.delete('CLAUDE.md');
  await m.connect(root);
  assert.ok(tree(root)['CLAUDE.md']);
  await m.connect(other);
  assert.deepStrictEqual(Object.keys(tree(other)), ['Vejledning til AI.md']);
});
