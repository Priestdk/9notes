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

const changed = (what) => Object.assign(new Error(`Ændret: ${what}`), { code: 'changed' });

/* Appen i hukommelsen. noteList og sectionList er dens data; calls tæller de kald, der ændrer
 * noget. Som kontrakten i mappe.js kræver, afviser importNote og trashNote en note, hvis
 * updatedAt ikke længere er baseUpdatedAt, og saveSettings fletter felterne ind. during(navn)
 * kaldes først i importNote og trashNote, så testene kan ændre noter i samme øjeblik. */
function makeApp({ notes = [], sections = [], settings: s = settings(), now = () => 1000 } = {}) {
  const app = {
    noteList: notes,
    sectionList: sections,
    settings: s,
    calls: [],
    seq: 0,
    during: null,
    async notes() {
      return app.noteList;
    },
    async sections() {
      return app.sectionList;
    },
    async importNote(a) {
      if (app.during) await app.during('importNote', a.id);
      app.calls.push(['importNote', a]);
      if (a.id) {
        const live = app.noteList.find((n) => n.id === a.id);
        if (live && a.baseUpdatedAt !== undefined && live.updatedAt !== a.baseUpdatedAt) throw changed(a.id);
      }
      let target = a.id && app.noteList.find((n) => n.id === a.id);
      if (!target) app.noteList.push((target = { id: `ny${app.seq++}`, createdAt: a.createdAt }));
      const old = target.archivedAt;
      Object.assign(target, { html: a.html, frontmatter: a.frontmatter, sectionId: a.sectionId, archivedAt: a.archived ? old || now() : null, order: a.order, updatedAt: a.updatedAt });
      return target.id;
    },
    async trashNote(id, baseUpdatedAt) {
      if (app.during) await app.during('trashNote', id);
      app.calls.push(['trashNote', id]);
      const n = app.noteList.find((x) => x.id === id);
      if (n && baseUpdatedAt !== undefined && n.updatedAt !== baseUpdatedAt) throw changed(id);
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
    async saveSettings(patch) {
      app.calls.push(['saveSettings', patch]);
      app.settings = { ...app.settings, ...patch };
    },
  };
  return app;
}

// Lader skrivninger, flytninger og fjernelser i mappen blive talt.
function counting(folder) {
  folder.calls = [];
  for (const name of ['write', 'move', 'remove']) {
    const orig = folder[name];
    folder[name] = async (...args) => {
      folder.calls.push([name, ...args]);
      return orig(...args);
    };
  }
  return folder;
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
  w.run = (more = {}) => Mappe.sync({ folder: w.folder, index: w.index, app: w.app, settings: w.app.settings, busyId: null, allowRemovals: [], now: clock(), ...more });
  // Et ja til at fjerne alle kendte filer (allowRemovals er listen, brugeren har sagt ja til).
  w.all = () => [...w.index.map.keys()];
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

test('en fil, der ikke er UTF-8, springes over uden at stoppe resten', async () => {
  const w = world({ notes: [note('a', 'A', { body: 'fra appen' })], files: { 'Latin.md': '# Latin\n', 'B.md': '# B\n\nfra Claude\n' } });
  w.folder.files.get('Latin.md').undecodable = true;
  const r1 = await w.run();
  // B kommer ind, A skrives, og Latin.md bliver hverken læst ind eller rørt.
  assert.deepStrictEqual(r1.skipped, ['Latin.md']);
  assert.deepStrictEqual(r1.skippedReasons, { 'Latin.md': 'encoding' });
  assert.ok(w.app.noteList.some((n) => n.html === '<h1>B</h1><p>fra Claude</p>'));
  assert.ok(!w.app.noteList.some((n) => n.html.includes('Latin')));
  assert.ok(w.folder.files.has('A.md'));
  assert.ok(!w.folder.calls.some(([, p]) => p === 'Latin.md'));

  // En kendt fil, der bliver til noget andet end UTF-8: noten venter, kommer ikke i papirkurven,
  // og filen overskrives ikke, heller ikke når noten rettes i appen.
  const a = w.app.noteList.find((n) => n.id === 'a');
  w.folder.files.set('A.md', { text: '# A\n\nfra appen\n', mtime: w.clock(), undecodable: true });
  Object.assign(a, { html: '<h1>A</h1><p>rettet</p>', updatedAt: w.clock() });
  w.folder.calls.length = 0;
  w.app.calls.length = 0;
  const r2 = await w.run({ full: true });
  assert.deepStrictEqual(r2.skipped, ['A.md', 'Latin.md']);
  assert.deepStrictEqual(r2.pendingRemovals, []);
  assert.deepStrictEqual(w.folder.calls, []);
  assert.ok(!w.app.calls.some(([name]) => name === 'trashNote' || name === 'importNote'));
  assert.strictEqual(a.html, '<h1>A</h1><p>rettet</p>');

  // Bliver filen læselig igen, afstemmes den som andre.
  w.folder.files.get('A.md').undecodable = false;
  w.folder.files.get('A.md').mtime = w.clock();
  const r3 = await w.run();
  assert.deepStrictEqual(r3.skipped, ['Latin.md']);
});

test('en mappe, der ikke kan læses, giver en fejl og flytter intet', async () => {
  const notes = [note('a', 'A'), note('b', 'B')];
  const w = world({ notes });
  await w.run();
  w.app.calls.length = 0;
  w.folder.failNextList();
  await assert.rejects(w.run({ allowRemovals: w.all() }), /kan ikke læses/);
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
  r = await w.run({ allowRemovals: r.pendingRemovals });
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
  await w.run({ allowRemovals: w.all() });
  assert.ok(!a.trashedAt);
  assert.strictEqual(w.folder.files.get('A.md').text, '# A\n\nrettet\n');
  assert.deepStrictEqual([...w.index.map.keys()], ['A.md']);
});

/* ---------- Samtidige ændringer og fejl midt i en kørsel ---------- */

// Al tekst i levende noter og filer, til at se, om en bestemt tekst findes et sted.
const allText = (w) => [...w.app.noteList.filter((n) => !n.trashedAt && !n.deleted).map((n) => n.html), ...[...w.folder.files.values()].map((f) => f.text)].join(' | ');

// Kører sync igen, til den går igennem (en kørsel, der stopper ved en ændring, gentages).
async function settle(w, more = {}) {
  for (let i = 0; i < 5; i++) {
    try {
      return await w.run(more);
    } catch (err) {
      if (err.code !== 'changed') throw err;
    }
  }
  throw new Error('sync blev ikke færdig');
}

test('mappen tjekker filen lige før den skriver, flytter eller fjerner', async () => {
  const folder = createFakeFolder({ 'A.md': '# A\n' }, makeClock());
  const { mtime, size } = (await folder.list()).files[0];
  const code = (p) => p.then(() => 'ok', (err) => err.code);
  assert.strictEqual(await code(folder.write('A.md', '# A\n\nx\n', { mtime: mtime + 1, size })), 'changed');
  assert.strictEqual(await code(folder.write('a.md', '# a\n', null)), 'changed');
  assert.strictEqual(await code(folder.move('A.md', 'B.md', { mtime, size: size + 1 })), 'changed');
  assert.strictEqual(await code(folder.remove('A.md', null)), 'changed');
  assert.strictEqual(await code(folder.remove('A.md', { mtime, size })), 'ok');
});

test('en fil, der ændres udefra under sync, overskrives ikke', async () => {
  const a = note('a', 'A', { body: 'abc' });
  const w = world({ notes: [a] });
  await w.run();
  Object.assign(a, { html: '<h1>A</h1><p>app ny</p>', updatedAt: w.clock() });
  w.folder.during = async () => {
    w.folder.during = null;
    w.folder.files.set('A.md', { text: '# A\n\nClaude lige nu\n', mtime: w.clock() });
  };
  await assert.rejects(w.run(), (err) => err.code === 'changed');
  await settle(w);
  assert.match(allText(w), /Claude lige nu/);
  assert.match(allText(w), /app ny/);
});

test('en fil, der er ændret uden nyt tidspunkt eller ny størrelse, overskrives ikke', async () => {
  const a = note('a', 'A', { body: 'abc' });
  const w = world({ notes: [a] });
  await w.run();
  const f = w.folder.files.get('A.md');
  w.folder.files.set('A.md', { text: '# A\n\nxyz\n', mtime: f.mtime });
  await settle(w);
  Object.assign(a, { html: '<h1>A</h1><p>abc og mere</p>', updatedAt: w.clock() });
  await settle(w);
  assert.match(allText(w), /xyz/);
  assert.match(allText(w), /abc og mere/);
  // Bagefter er alt på plads, og intet sker ved næste kørsel.
  w.app.calls.length = 0;
  w.folder.calls.length = 0;
  await w.run();
  assert.deepStrictEqual([w.app.calls, w.folder.calls], [[], []]);
});

test('scan med full læser alle filer', async () => {
  const w = world({ notes: [note('a', 'A')] });
  await w.run();
  const f = w.folder.files.get('A.md');
  w.folder.files.set('A.md', { text: '# B\n', mtime: f.mtime });
  const { files } = await Mappe.scan(w.folder, await w.index.all(), { full: true });
  assert.strictEqual(files.get('A.md').text, '# B\n');
});

test('en rettelse i appen lige før import eller papirkurv går ikke tabt', async () => {
  // Filen er rettet udefra, og brugeren skriver i noten, lige før filens udgave læses ind.
  const a = note('a', 'A', { body: 'v1' });
  const w = world({ notes: [a] });
  await w.run();
  w.folder.files.set('A.md', { text: '# A\n\nfra Claude\n', mtime: w.clock() });
  w.app.during = async () => {
    w.app.during = null;
    Object.assign(a, { html: '<h1>A</h1><p>brugerens nye tekst</p>', updatedAt: w.clock() });
  };
  await settle(w);
  assert.match(allText(w), /brugerens nye tekst/);
  assert.match(allText(w), /fra Claude/);

  // Filen er slettet udefra, og brugeren retter noten, lige før den ville ryge i papirkurven.
  const b = note('b', 'B', { body: 'v1' });
  const w2 = world({ notes: [b, note('c', 'C'), note('d', 'D'), note('e', 'E'), note('f', 'F')] });
  await w2.run();
  w2.folder.files.delete('B.md');
  w2.app.during = async () => {
    w2.app.during = null;
    Object.assign(b, { html: '<h1>B</h1><p>rettet lige nu</p>', updatedAt: w2.clock() });
  };
  await settle(w2, { allowRemovals: w2.all() });
  assert.ok(!b.trashedAt);
  assert.strictEqual(w2.folder.files.get('B.md').text, '# B\n\nrettet lige nu\n');
});

test('en kørsel, der fejler efter en konfliktkopi, giver ikke to kopier', async () => {
  for (const failing of ['write', 'import']) {
    const a = note('a', 'A', { body: 'v1' });
    const w = world({ notes: [a] });
    await w.run();
    w.folder.files.set('A.md', { text: '# A\n\nfil\n', mtime: w.clock() });
    // Noten er nyest, når kopien skal skrives som fil; filen er nyest, når noten skal læses ind.
    Object.assign(a, { html: '<h1>A</h1><p>app</p>', updatedAt: failing === 'write' ? w.clock() + 1000 : 50 });
    let fail = true;
    if (failing === 'write') {
      const write = w.folder.write;
      w.folder.write = async (p, text, expect) => {
        if (fail && /konflikt/.test(p)) {
          fail = false;
          throw new Error('disken er fuld');
        }
        return write(p, text, expect);
      };
    } else {
      const importNote = w.app.importNote;
      w.app.importNote = async (x) => {
        if (fail && x.type === 'import') {
          fail = false;
          throw new Error('IndexedDB svarer ikke');
        }
        return importNote(x);
      };
    }
    await assert.rejects(w.run());
    await w.run();
    await w.run();
    const copies = w.app.noteList.filter((n) => /konflikt/.test(n.html));
    assert.strictEqual(copies.length, 1, failing);
    assert.strictEqual([...w.folder.files.keys()].filter((p) => /konflikt/.test(p)).length, 1, failing);
  }
});

test('en kørsel, der fejler efter en ny sektion, husker sektionens mappe og ventende fjernelser', async () => {
  // Mappenavnet kan ikke komme ud af sektionens navn ("#" er ikke tilladt), så det skal huskes.
  const w = world({ notes: [note('a', 'A'), note('b', 'B')] });
  await w.run();
  w.folder.files.delete('A.md');
  w.folder.files.delete('B.md');
  w.folder.files.set('Idéer #1/X.md', { text: '# X\n', mtime: w.clock() });
  w.folder.files.set('Idéer #1/Y.md', { text: '# Y\n', mtime: w.clock() });
  const importNote = w.app.importNote;
  let n = 0;
  w.app.importNote = async (x) => {
    if (n++ === 1) throw new Error('IndexedDB svarer ikke');
    return importNote(x);
  };
  await assert.rejects(w.run());
  assert.deepStrictEqual(w.app.settings.pendingRemovals, ['A.md', 'B.md']);
  const [s] = w.app.sectionList;
  assert.deepStrictEqual(w.app.settings.sectionFolders, { [s.id]: 'Idéer #1' });
  w.app.importNote = importNote;
  await w.run();
  await w.run();
  assert.deepStrictEqual(w.app.sectionList.map((x) => x.name), ['Idéer #1']);
});

test('en fil flyttet udefra og en rettelse i appen: rettelsen overlever, at skrivningen fejler', async () => {
  // Noten forbindes med filen på dens nye sted (link, eller import, når noten følger filen til
  // arkivet) og skal så skrives. Fejler skrivningen, må næste kørsel ikke tro, at filens gamle
  // tekst er nyest.
  for (const to of ['Andet navn.md', 'Arkiv/A.md']) {
    const a = note('a', 'A', { body: 'v1' });
    const w = world({ notes: [a] });
    await w.run();
    w.folder.files.set(to, w.folder.files.get('A.md'));
    w.folder.files.delete('A.md');
    Object.assign(a, { html: '<h1>A</h1><p>rettet i appen</p>', updatedAt: w.clock() });
    const write = w.folder.write;
    w.folder.write = async () => {
      w.folder.write = write;
      throw new Error('disken er fuld');
    };
    await assert.rejects(w.run(), /disken er fuld/);
    await w.run();
    assert.strictEqual(a.html, '<h1>A</h1><p>rettet i appen</p>', to);
    assert.strictEqual(w.folder.files.get(to).text, '# A\n\nrettet i appen\n', to);
  }
});

test('sync gemmer kun de indstillinger, den selv ændrer', async () => {
  const w = world({ files: { 'Idéer/X.md': '# X\n' } });
  w.app.during = async () => {
    w.app.during = null;
    w.app.settings = { ...w.app.settings, excluded: ['brugerens valg'] };
  };
  await w.run();
  assert.deepStrictEqual(w.app.settings.excluded, ['brugerens valg']);
  assert.deepStrictEqual(Object.keys(w.app.calls.find(([name]) => name === 'saveSettings')[1]).sort(), ['sectionFolders']);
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
    await w.run({ allowRemovals: w.all() });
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
      const allow = random() < 0.7;
      // Nogle gange ændres en fil udefra eller en note i appen, mens sync er i gang med en
      // handling. Sync stopper da med 'changed', og næste kørsel tager det med.
      const pick = (list) => list[Math.floor(random() * list.length)];
      // Den nye udgave afløser den forrige: brugeren har selv skrevet over den.
      let fired = false;
      const supersede = (what) => {
        fired = true;
        for (let i = wanted.length - 1; i >= 0; i--) if (wanted[i][0] === what) wanted.splice(i, 1);
      };
      if (random() < 0.3) {
        w.folder.during = async () => {
          w.folder.during = null;
          const paths = [...w.folder.files.keys()];
          if (!paths.length) return;
          const p = pick(paths);
          const text = `${w.folder.files.get(p).text}\nsamtidig ${seed}.${round}\n`;
          w.folder.files.set(p, { text, mtime: w.clock() });
          supersede(`filen ${p}`);
          wanted.push([`filen ${p}, rettet under sync`, key(Md.fileToNote(text).html)]);
        };
      }
      if (random() < 0.3) {
        w.app.during = async () => {
          w.app.during = null;
          const live = w.app.noteList.filter((n) => !n.trashedAt && !n.deleted);
          if (!live.length) return;
          const n = pick(live);
          Object.assign(n, { html: `<h1>${pick(TITLES)}</h1><p>samtidig ${seed}.${round}</p>`, updatedAt: w.clock() });
          supersede(`noten ${n.id}`);
          wanted.push([`noten ${n.id}, rettet under sync`, key(n.html)]);
        };
      }
      let first;
      for (let tries = 0; !first; tries++) {
        try {
          first = await w.run({ busyId, allowRemovals: allow ? w.all() : [] });
        } catch (err) {
          if (err.code !== 'changed' || tries > 3) throw err;
        }
      }
      w.folder.during = null;
      w.app.during = null;
      // En ændring under en kørsel, der gik igennem, kommer med i den næste.
      if (fired) first = await w.run({ busyId, allowRemovals: allow ? w.all() : [] });
      const have = present(w);
      for (const [what, k] of wanted) assert.ok(have.has(k), `${label}: ${what} er bevaret`);
      // Filer, der venter på svar, bliver ved med at vente, også efter nye filer er skrevet.
      if (first.pendingRemovals.length) {
        const waiting = new Set(first.pendingRemovals.map((p) => w.index.map.get(p).id));
        w.app.calls.length = 0;
        const next = await w.run({ allowRemovals: [] });
        assert.ok(!w.app.calls.some(([name, id]) => name === 'trashNote' && waiting.has(id)), `${label}: venter stadig`);
        assert.ok(first.pendingRemovals.every((p) => next.pendingRemovals.includes(p)), `${label}: stadig på listen`);
      }
      // Brugeren forlader noten eller svarer ja.
      if (busyId || first.pendingRemovals.length) await w.run({ allowRemovals: w.app.settings.pendingRemovals || [] });

      // Anden kørsel uden ændringer gør intet.
      w.app.calls.length = 0;
      w.folder.calls.length = 0;
      const again = await w.run({ allowRemovals: [] });
      assert.deepStrictEqual(w.app.calls, [], `${label}: appen røres ikke igen`);
      assert.deepStrictEqual(w.folder.calls, [], `${label}: mappen røres ikke igen`);
      assert.strictEqual(again.changed, false, label);
    }
  }
});

test('en mappe med tegn, der ikke kan stå i et filnavn, bliver, hvor den er', async () => {
  const w = world({ files: {
    'Idéer #1/Idéer #1.md': '# Idéer #1\n\nførste tanke\n',
    'Idéer #1/sub/Y.md': '# Y\n',
    '[Projekter]/Plan.md': '# Plan\n',
  } });
  w.folder.files.set('Idéer #1/billede.png', { text: 'png', mtime: w.clock() });
  const before = [...w.folder.files.keys()].sort();
  for (let i = 0; i < 3; i++) await w.run();
  assert.deepStrictEqual([...w.folder.files.keys()].sort(), before);
  assert.deepStrictEqual(w.folder.calls, []);
  assert.deepStrictEqual(w.app.sectionList.map((s) => s.name).sort(), ['Idéer #1', '[Projekter]']);
  const ideer = w.app.sectionList.find((s) => s.name === 'Idéer #1');
  assert.strictEqual(w.app.settings.sectionFolders[ideer.id], 'Idéer #1');

  // Sektionen omdøbes i appen: nu følger mappen sektionens navn.
  Object.assign(ideer, { name: 'Idéer #2', updatedAt: w.clock() });
  await w.run();
  await w.run();
  const md = [...w.folder.files.keys()].filter((p) => p.endsWith('.md')).sort();
  assert.deepStrictEqual(md, ['Idéer 2/Idéer #1.md', 'Idéer 2/sub/Y.md', '[Projekter]/Plan.md']);
  assert.strictEqual(w.app.settings.sectionFolders[ideer.id], 'Idéer 2');
});

test('en fil, der kun har fået nyt tidspunkt, læses ikke igen og igen', async () => {
  const w = world({ notes: [note('a', 'A', { body: 'tekst' }), note('b', 'B')] });
  await w.run();
  const reads = [];
  const read = w.folder.read;
  w.folder.read = async (p) => (reads.push(p), read(p));
  // Fx Google Drive: samme indhold, nyt tidspunkt.
  w.folder.files.get('A.md').mtime = w.clock();
  const before = { ...w.app.noteList[0] };
  await w.run();
  assert.deepStrictEqual(reads, ['A.md']);
  assert.strictEqual(w.index.map.get('A.md').mtime, w.folder.files.get('A.md').mtime);
  assert.deepStrictEqual(w.app.noteList[0], before);
  assert.deepStrictEqual(w.folder.calls, [['write', 'A.md', '# A\n\ntekst\n', null], ['write', 'B.md', '# B\n', null]]);
  reads.length = 0;
  await w.run();
  assert.deepStrictEqual(reads, []);

  // Mærket mtime -1 (sat, når en fil var ændret lige før sync ville røre den) ryddes på samme måde,
  // når filen viser sig at være uændret.
  w.index.map.set('B.md', { ...w.index.map.get('B.md'), mtime: -1 });
  await w.run();
  assert.deepStrictEqual(reads, ['B.md']);
  assert.strictEqual(w.index.map.get('B.md').mtime, w.folder.files.get('B.md').mtime);
  reads.length = 0;
  await w.run();
  assert.deepStrictEqual(reads, []);
  assert.deepStrictEqual(w.app.calls.filter(([name]) => name !== 'saveSettings'), []);
});

test('et ja til fjernelser gælder kun de filer, brugeren blev spurgt om', async () => {
  const notes = Array.from({ length: 20 }, (_, i) => note(`n${i}`, `Note ${i}`));
  const w = world({ notes });
  await w.run();
  for (let i = 0; i < 12; i++) w.folder.files.delete(`Note ${i}.md`);
  let r = await w.run();
  const asked = r.pendingRemovals;
  assert.strictEqual(asked.length, 12);
  // Seks filer mere forsvinder, før brugeren svarer ja til de tolv.
  for (let i = 12; i < 18; i++) w.folder.files.delete(`Note ${i}.md`);
  w.app.calls.length = 0;
  r = await w.run({ allowRemovals: asked });
  const trashed = w.app.calls.filter(([name]) => name === 'trashNote').map(([, id]) => id).sort();
  assert.deepStrictEqual(trashed, Array.from({ length: 12 }, (_, i) => `n${i}`).sort());
  assert.deepStrictEqual(r.pendingRemovals, Array.from({ length: 6 }, (_, i) => `Note ${i + 12}.md`).sort());
  assert.ok(w.app.noteList.filter((n) => n.trashedAt).length === 12);
});

test('en ulæselig fil springes over, og resten afstemmes', async () => {
  const w = world({ notes: [note('a', 'A'), note('b', 'B')] });
  await w.run();
  w.folder.files.get('A.md').text = '# A\n\nudefra\n';
  w.folder.files.get('A.md').mtime = 900;
  w.folder.files.get('B.md').text = '# B\n\nudefra\n';
  w.folder.files.get('B.md').mtime = 900;
  const read = w.folder.read;
  w.folder.read = async (path) => {
    if (path === 'A.md') throw Object.assign(new Error('Låst'), { code: 'unreadable' });
    return read(path);
  };
  const r = await w.run();
  assert.deepStrictEqual(r.skipped, ['A.md']);
  assert.deepStrictEqual(r.skippedReasons, { 'A.md': 'unreadable' });
  assert.match(w.app.noteList.find((n) => n.id === 'b').html, /udefra/);
  assert.ok(!w.app.noteList.find((n) => n.id === 'a').trashedAt);
  w.folder.read = read; // filen kan læses igen
  await w.run();
  assert.match(w.app.noteList.find((n) => n.id === 'a').html, /udefra/);
});

test('sync fortæller, hvor langt den er', async () => {
  const w = world({ notes: [note('a', 'A'), note('b', 'B')] });
  const seen = [];
  await w.run({ onProgress: (done, total) => seen.push([done, total]) });
  assert.deepStrictEqual(seen, [[0, 2], [1, 2], [2, 2]]);
});

test('første forbindelse med sektionen og mappen "Idéer #1" flytter ingen noter', async () => {
  const sections = [{ id: 's1', name: 'Idéer #1', createdAt: 1 }];
  const w = world({ notes: [note('a', 'A', { sectionId: 's1' })], sections, files: { 'Idéer #1/A.md': '# A\n', 'Idéer #1/Fra Claude.md': '# Fra Claude\n' } });
  await w.run();
  assert.strictEqual(w.app.sectionList.length, 1);
  assert.ok(w.app.noteList.every((n) => n.sectionId === 's1'));
  assert.deepStrictEqual([...w.folder.files.keys()].sort(), ['Idéer #1/A.md', 'Idéer #1/Fra Claude.md']);
  assert.strictEqual((await w.run()).changed, false);
});
