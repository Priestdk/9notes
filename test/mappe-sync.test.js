// Kør med: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const Md = require('../md.js');
const Mappe = require('../mappe.js');
const { createFakeFolder } = require('./fake-mappe.js');

const settings = (extra) => ({ archive: 'Arkiv', tasks: 'Opgaver', sectionFolders: {}, excluded: [], ...extra });
const note = (id, title, extra = {}) => {
  const { body, ...rest } = extra;
  return { id, html: `<h1>${title}</h1>` + (body ? `<p>${body}</p>` : ''), createdAt: 1, updatedAt: 10, order: 10, ...rest };
};

// Et ur, der går et skridt frem, hver gang det aflæses.
function makeClock(start = 100) {
  let t = start;
  const clock = () => t++;
  clock.peek = () => t;
  return clock;
}

// Indekset i hukommelsen, som mappe-browser.js gemmer det i IndexedDB.
function makeIndex() {
  const map = new Map();
  return {
    map,
    async all() {
      return new Map(map);
    },
    async put(path, entry) {
      map.set(path, { ...entry });
    },
    async delete(path) {
      map.delete(path);
    },
  };
}

// Appen i hukommelsen. noteList og sectionList er dens data; calls tæller de kald, der ændrer noget.
function makeApp({ notes = [], sections = [], settings: s = settings(), now = () => 1000 } = {}) {
  const app = {
    noteList: notes,
    sectionList: sections,
    settings: s,
    calls: [],
    seq: 0,
    async notes() {
      return app.noteList;
    },
    async sections() {
      return app.sectionList;
    },
    async importNote(a) {
      app.calls.push(['importNote', a]);
      let target = a.id && app.noteList.find((n) => n.id === a.id);
      if (!target) app.noteList.push((target = { id: `ny${app.seq++}`, createdAt: a.createdAt }));
      const old = target.archivedAt;
      Object.assign(target, { html: a.html, frontmatter: a.frontmatter, sectionId: a.sectionId, archivedAt: a.archived ? old || now() : null, order: a.order, updatedAt: a.updatedAt });
      return target.id;
    },
    async trashNote(id) {
      app.calls.push(['trashNote', id]);
      const n = app.noteList.find((x) => x.id === id);
      if (n && !n.trashedAt && !n.deleted) Object.assign(n, { trashedAt: now(), archivedAt: null, updatedAt: now() });
    },
    async createSection(folder) {
      app.calls.push(['createSection', folder]);
      const id = `sek${app.seq++}`;
      app.sectionList.push({ id, name: folder, createdAt: now() });
      return id;
    },
    async renameSection(id, folder) {
      app.calls.push(['renameSection', id, folder]);
      app.sectionList.find((x) => x.id === id).name = folder;
    },
    async saveSettings(next) {
      app.calls.push(['saveSettings', next]);
      app.settings = next;
    },
  };
  return app;
}

// Lader skrivninger, flytninger og fjernelser i mappen blive talt.
function counting(folder) {
  const calls = [];
  const wrap = (name) => async (...args) => {
    calls.push([name, ...args]);
    return folder[name](...args);
  };
  return { ...folder, calls, write: wrap('write'), move: wrap('move'), remove: wrap('remove') };
}

// En mappe, et indeks og en app. run() kører sync med appens aktuelle indstillinger.
function world({ notes = [], sections = [], files = {} } = {}) {
  const clock = makeClock();
  const w = {
    clock,
    folder: counting(createFakeFolder(files, clock)),
    app: makeApp({ notes, sections, settings: settings(), now: () => clock.peek() }),
    index: makeIndex(),
  };
  w.run = (more = {}) => Mappe.sync({ folder: w.folder, index: w.index, app: w.app, settings: w.app.settings, busyId: null, allowRemovals: false, now: clock(), ...more });
  return w;
}

test('Mappe.hash giver SHA-256 som hex', async () => {
  assert.strictEqual(await Mappe.hash('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('sync skriver nye noter og læser nye filer', async () => {
  const w = world({ notes: [note('a', 'A', { body: 'fra appen' })], files: { 'B.md': '# B\n\nfra Claude\n' } });
  const r = await w.run();
  assert.strictEqual(r.changed, true);
  assert.strictEqual(w.folder.files.get('A.md').text, '# A\n\nfra appen\n');
  const b = w.app.noteList.find((n) => n.id !== 'a');
  assert.strictEqual(b.html, '<h1>B</h1><p>fra Claude</p>');
  // Indekset kender begge filer med kontrolsum, tidspunkt og størrelse.
  const idx = w.index.map;
  assert.deepStrictEqual([...idx.keys()].sort(), ['A.md', 'B.md']);
  assert.strictEqual(idx.get('A.md').id, 'a');
  assert.strictEqual(idx.get('A.md').hash, await Mappe.hash('# A\n\nfra appen\n'));
  assert.strictEqual(idx.get('A.md').mtime, w.folder.files.get('A.md').mtime);
  assert.strictEqual(idx.get('A.md').size, Buffer.byteLength('# A\n\nfra appen\n'));
  assert.deepStrictEqual(idx.get('A.md'), { ...idx.get('A.md'), ...Mappe.syncFields(w.app.noteList[0]) });
  assert.strictEqual(idx.get('B.md').id, b.id);
});

test("9Notes' egne skriverier læses ikke ind igen", async () => {
  const w = world({ notes: [note('a', 'A'), note('b', 'B', { body: 'x' })] });
  await w.run();
  w.app.calls.length = 0;
  w.folder.calls.length = 0;
  const r = await w.run();
  assert.deepStrictEqual(w.app.calls, []);
  assert.deepStrictEqual(w.folder.calls, []);
  assert.strictEqual(r.changed, false);
});

test('en mappe, der ikke kan læses, giver en fejl og flytter intet', async () => {
  const notes = [note('a', 'A'), note('b', 'B')];
  const w = world({ notes });
  await w.run();
  w.app.calls.length = 0;
  w.folder.failNextList();
  await assert.rejects(w.run({ allowRemovals: true }), /kan ikke læses/);
  assert.deepStrictEqual(w.app.calls, []);
  assert.deepStrictEqual(w.app.noteList.map((n) => n.trashedAt), [undefined, undefined]);
  assert.strictEqual(w.index.map.size, 2);
});

test('remove fjerner tom sektionsmappe, men ikke en mappe med andre filer', async () => {
  const folder = createFakeFolder({ 'Arbejde/A.md': '# A\n', 'Privat/B.md': '# B\n', 'Privat/billede.png': 'png' });
  await folder.remove('Arbejde/A.md');
  await folder.remove('Privat/B.md');
  assert.deepStrictEqual((await folder.list()).dirs, ['Privat']);

  // Det samme, når sync lægger sektionens sidste note i papirkurven.
  const sections = [{ id: 's1', name: 'Arbejde', createdAt: 1 }];
  const a = note('a', 'A', { sectionId: 's1' });
  const w = world({ notes: [a], sections });
  await w.run();
  assert.deepStrictEqual((await w.folder.list()).dirs, ['Arbejde']);
  Object.assign(a, { trashedAt: 900, updatedAt: 900 });
  await w.run();
  assert.deepStrictEqual((await w.folder.list()).dirs, []);
});

test('samme fil rettet to gange mellem to sync giver én import', async () => {
  const w = world({ notes: [note('a', 'A')] });
  await w.run();
  w.app.calls.length = 0;
  w.folder.files.set('A.md', { text: '# A\n\nførste\n', mtime: w.clock() });
  w.folder.files.set('A.md', { text: '# A\n\nanden\n', mtime: w.clock() });
  await w.run();
  assert.deepStrictEqual(w.app.calls.map(([name]) => name), ['importNote']);
  assert.strictEqual(w.app.noteList[0].html, '<h1>A</h1><p>anden</p>');
  w.app.calls.length = 0;
  await w.run();
  assert.deepStrictEqual(w.app.calls, []);
});

test('scan læser kun filer, hvis tidspunkt eller størrelse er ændret', async () => {
  const w = world({ notes: [note('a', 'A'), note('b', 'B')] });
  await w.run();
  const reads = [];
  const folder = { ...w.folder, read: async (p) => (reads.push(p), w.folder.read(p)) };
  w.folder.files.set('B.md', { text: '# B\n\nny\n', mtime: w.clock() });
  w.folder.files.set('C.md', { text: '# C\n', mtime: w.clock() });
  const { files, dirs } = await Mappe.scan(folder, await w.index.all());
  assert.deepStrictEqual(reads.sort(), ['B.md', 'C.md']);
  assert.deepStrictEqual(dirs, []);
  assert.deepStrictEqual(files.get('A.md'), { mtime: w.index.map.get('A.md').mtime, size: w.index.map.get('A.md').size, hash: w.index.map.get('A.md').hash });
  assert.strictEqual(files.get('B.md').text, '# B\n\nny\n');
  assert.strictEqual(files.get('B.md').hash, await Mappe.hash('# B\n\nny\n'));
});

test('tekst, der skrives under en sync, går ikke tabt', async () => {
  // Brugeren skriver videre, mens filen skrives. Indekset skal huske den udgave, der kom i
  // filen, så næste sync skriver den nye tekst.
  const a = note('a', 'A', { body: 'først' });
  const w = world({ notes: [a] });
  const write = w.folder.write;
  w.folder.write = async (path, text) => {
    const res = await write(path, text);
    Object.assign(a, { html: '<h1>A</h1><p>først og så mere</p>', updatedAt: 5000 });
    return res;
  };
  await w.run();
  assert.strictEqual(w.folder.files.get('A.md').text, '# A\n\nførst\n');
  w.folder.write = write;
  await w.run();
  assert.strictEqual(w.folder.files.get('A.md').text, '# A\n\nførst og så mere\n');
});

test('ny mappe bliver ny sektion, og sektionsmapperne gemmes', async () => {
  const w = world({ files: { 'Idéer/X.md': '# X\n' } });
  await w.run();
  const [s] = w.app.sectionList;
  assert.strictEqual(s.name, 'Idéer');
  assert.strictEqual(w.app.noteList[0].sectionId, s.id);
  assert.deepStrictEqual(w.app.settings.sectionFolders, { [s.id]: 'Idéer' });
  w.app.calls.length = 0;
  await w.run();
  assert.deepStrictEqual(w.app.calls, []);
});

test('en handling, der fejler, stopper sync, og indekset har kun de udførte', async () => {
  const w = world({ notes: [note('a', 'A', { createdAt: 1 }), note('b', 'B', { createdAt: 2 })] });
  const write = w.folder.write;
  w.folder.write = async (path, text) => {
    if (path === 'B.md') throw new Error('disken er fuld');
    return write(path, text);
  };
  await assert.rejects(w.run(), /disken er fuld/);
  assert.deepStrictEqual([...w.index.map.keys()], ['A.md']);
  w.folder.write = write;
  await w.run();
  assert.deepStrictEqual([...w.index.map.keys()].sort(), ['A.md', 'B.md']);
});

test('flytning af en fil, der lige er læst ind, finder noten i indekset', async () => {
  // Filen ligger øverst, men noten med samme titel er ny og skal arkiveres: id null i move.
  const w = world({ files: { 'X.md': '# X\n' } });
  await w.run();
  const x = w.app.noteList[0];
  Object.assign(x, { archivedAt: 2000, updatedAt: 2000 });
  await w.run();
  assert.deepStrictEqual([...w.folder.files.keys()], ['Arkiv/X.md']);
  assert.strictEqual(w.index.map.get('Arkiv/X.md').id, x.id);
});

test('en fil, der venter på svar, venter stadig, når der er kommet nye filer til', async () => {
  // Én af tre filer forsvinder: sync spørger. Bagefter skrives nye noter, så én af fem er under
  // grænsen, men filen skal stadig vente, til brugeren svarer ja.
  const w = world({ notes: [note('a', 'A'), note('b', 'B'), note('c', 'C')] });
  await w.run();
  w.folder.files.delete('A.md');
  w.app.calls.length = 0;
  let r = await w.run();
  assert.deepStrictEqual(r.pendingRemovals, ['A.md']);
  assert.deepStrictEqual(w.app.settings.pendingRemovals, ['A.md']);
  w.app.noteList.push(note('d', 'D', { updatedAt: w.clock() }), note('e', 'E', { updatedAt: w.clock() }));
  r = await w.run();
  assert.deepStrictEqual(r.pendingRemovals, ['A.md']);
  r = await w.run();
  assert.deepStrictEqual(r.pendingRemovals, ['A.md']);
  assert.ok(!w.app.calls.some(([name]) => name === 'trashNote'));
  // Brugeren svarer ja.
  r = await w.run({ allowRemovals: true });
  assert.deepStrictEqual(r.pendingRemovals, []);
  assert.deepStrictEqual(w.app.settings.pendingRemovals, []);
  assert.ok(w.app.noteList.find((n) => n.id === 'a').trashedAt);
});

test('en rettet note, hvis fil er slettet udefra, skrives igen', async () => {
  const a = note('a', 'A');
  const w = world({ notes: [a] });
  await w.run();
  w.folder.files.delete('A.md');
  Object.assign(a, { html: '<h1>A</h1><p>rettet</p>', updatedAt: w.clock() });
  await w.run({ allowRemovals: true });
  assert.ok(!a.trashedAt);
  assert.strictEqual(w.folder.files.get('A.md').text, '# A\n\nrettet\n');
  assert.deepStrictEqual([...w.index.map.keys()], ['A.md']);
});

/* ---------- Egenskab: tilfældige ændringer begge steder, udført med sync ---------- */

const TITLES = ['Plan', 'plan', 'Møde', 'Idé', 'Indkøb', 'Notat'];
const FOLDERS = ['Arbejde', 'Privat', 'Arkiv'];

function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

function mutate(w, random, k) {
  const pick = (list) => list[Math.floor(random() * list.length)];
  const notes = w.app.noteList;
  const files = w.folder.files;
  const free = (to) => ![...files.keys()].some((q) => Mappe.nameKey(q) === Mappe.nameKey(to));
  for (let step = 0, steps = 1 + Math.floor(random() * 4); step < steps; step++) {
    const live = notes.filter((n) => !n.trashedAt && !n.deleted);
    const paths = [...files.keys()];
    const r = random();
    const t = w.clock();
    if (r < 0.15 && live.length) {
      Object.assign(pick(live), { html: `<h1>${pick(TITLES)}</h1><p>appen ${k}.${step}</p>`, updatedAt: t });
    } else if (r < 0.25) {
      notes.push({ id: `app${k}.${step}`, html: `<h1>${pick(TITLES)}</h1><p>ny ${k}.${step}</p>`, createdAt: t, order: t, updatedAt: t,
        sectionId: random() < 0.4 && w.app.sectionList.length ? pick(w.app.sectionList).id : null });
    } else if (r < 0.32 && live.length) {
      Object.assign(pick(live), { trashedAt: t, archivedAt: null, updatedAt: t });
    } else if (r < 0.4 && live.length) {
      const n = pick(live);
      Object.assign(n, { archivedAt: n.archivedAt ? null : t, updatedAt: t });
    } else if (r < 0.45 && live.length && w.app.sectionList.length) {
      Object.assign(pick(live), { sectionId: random() < 0.3 ? null : pick(w.app.sectionList).id, updatedAt: t });
    } else if (r < 0.62 && paths.length) {
      const p = pick(paths);
      const text = random() < 0.1 ? '' : `${files.get(p).text}\nrettet ${k}.${step}\n`;
      files.set(p, { text, mtime: t });
    } else if (r < 0.7 && paths.length) {
      files.delete(pick(paths));
    } else if (r < 0.82 && paths.length) {
      const p = pick(paths);
      const name = p.split('/').pop();
      const to = pick([`${pick(FOLDERS)}/${name}`, `Flyttet ${k}.${step}.md`, name, `Ny ${k}/${name}`]);
      if (to !== p && free(to)) {
        files.set(to, files.get(p));
        files.delete(p);
      }
    } else if (r < 0.9) {
      const to = pick([`${pick(TITLES)}.md`, `${pick(FOLDERS)}/${pick(TITLES)}.md`, `Fil ${k}.${step}.md`]);
      const text = pick([`# ${pick(TITLES)}\n\nfil ${k}.${step}\n`, `\uFEFF# ${pick(TITLES)}\r\n\r\n* punkt ${k}\r\n`, '---\na: 1\n---\n']);
      if (free(to)) files.set(to, { text, mtime: t, ...(random() < 0.1 ? { size: 500000 } : {}) });
    } else if (r < 0.93 && w.app.sectionList.length) {
      // Sektionens mappe omdøbes udefra.
      const s = pick(w.app.sectionList);
      const from = w.app.settings.sectionFolders[s.id];
      for (const p of paths.filter((x) => from && x.startsWith(`${from}/`))) {
        files.set(`Omdøbt ${k}.${step}/${p.slice(from.length + 1)}`, files.get(p));
        files.delete(p);
      }
    } else if (r < 0.96 && w.app.sectionList.length) {
      const id = pick(w.app.sectionList).id;
      const ex = new Set(w.app.settings.excluded);
      if (ex.has(id)) ex.delete(id);
      else ex.add(id);
      w.app.settings = { ...w.app.settings, excluded: [...ex] };
    } else if (w.app.sectionList.length) {
      pick(w.app.sectionList).name = `${pick(FOLDERS)} ${k}`;
    }
  }
}

// Al tekst, der findes bagefter: levende noter og filer. " (konflikt)" ses bort fra. En rettet
// note må ikke ryge i papirkurven, fordi dens fil er slettet udefra.
const key = (html) => Md.normalize(html).replace(/ \(konflikt\)/g, '');
function present(w) {
  return new Set([
    ...w.app.noteList.filter((n) => !n.trashedAt && !n.deleted).map((n) => key(n.html)),
    ...[...w.folder.files.values()].map((f) => key(Md.fileToNote(f.text).html)),
  ]);
}

test('egenskab: sync mister ingen tekst og er færdig efter én kørsel', async () => {
  for (let seed = 1; seed <= 150; seed++) {
    const random = rng(seed * 104729);
    const notes = Array.from({ length: 2 + Math.floor(random() * 4) }, (_, i) => note(`n${i}`, TITLES[i % TITLES.length], { body: `tekst ${i}`, createdAt: i }));
    const sections = random() < 0.6 ? [{ id: 's0', name: 'Arbejde', createdAt: 0 }] : [];
    const w = world({ notes, sections, files: random() < 0.5 ? { 'Gammel.md': '# Gammel\n\nfandtes\n' } : {} });
    await w.run({ allowRemovals: true });
    for (let round = 0; round < 4; round++) {
      const label = `frø ${seed}, runde ${round}`;
      mutate(w, random, `${seed}.${round}`);
      // Den seneste udgave af hver note og fil, der er rettet siden sidste sync (ikke tomme).
      const idx = w.index.map;
      const synced = new Map([...idx.values()].map((e) => [e.id, e]));
      const wanted = [];
      for (const n of w.app.noteList) {
        if (n.trashedAt || n.deleted) continue;
        const e = synced.get(n.id);
        if (!e || e.noteKey !== Mappe.syncFields(n).noteKey) wanted.push([`noten ${n.id}`, key(n.html)]);
      }
      // En fil med kendt indhold er blot flyttet; dens tekst er ikke ny.
      const known = new Set([...idx.values()].map((e) => e.hash));
      for (const [p, f] of w.folder.files) {
        const html = Md.fileToNote(f.text).html;
        if (Md.normalize(html) && !known.has(await Mappe.hash(f.text))) wanted.push([`filen ${p}`, key(html)]);
      }

      // Nogle gange skriver brugeren i en note, eller sync spørger, før noter ryger i papirkurven.
      const live = w.app.noteList.filter((n) => !n.trashedAt && !n.deleted);
      const busyId = live.length && random() < 0.3 ? live[Math.floor(random() * live.length)].id : null;
      const allowRemovals = random() < 0.7;
      const first = await w.run({ busyId, allowRemovals });
      const have = present(w);
      for (const [what, k] of wanted) assert.ok(have.has(k), `${label}: ${what} er bevaret`);
      // Filer, der venter på svar, bliver ved med at vente, også efter nye filer er skrevet.
      if (first.pendingRemovals.length) {
        const waiting = new Set(first.pendingRemovals.map((p) => w.index.map.get(p).id));
        w.app.calls.length = 0;
        const next = await w.run({ allowRemovals: false });
        assert.ok(!w.app.calls.some(([name, id]) => name === 'trashNote' && waiting.has(id)), `${label}: venter stadig`);
        assert.ok(first.pendingRemovals.every((p) => next.pendingRemovals.includes(p)), `${label}: stadig på listen`);
      }
      // Brugeren forlader noten eller svarer ja.
      if (busyId || first.pendingRemovals.length) await w.run({ allowRemovals: true });

      // Anden kørsel uden ændringer gør intet.
      w.app.calls.length = 0;
      w.folder.calls.length = 0;
      const again = await w.run({ allowRemovals: true });
      assert.deepStrictEqual(w.app.calls, [], `${label}: appen røres ikke igen`);
      assert.deepStrictEqual(w.folder.calls, [], `${label}: mappen røres ikke igen`);
      assert.strictEqual(again.changed, false, label);
    }
  }
});
