// Kør med: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const Mappe = require('../mappe.js');

const settings = (extra) => ({ archive: 'Arkiv', tasks: 'Opgaver', sectionFolders: {}, excluded: [], ...extra });
const note = (id, title, extra) => ({ id, html: `<h1>${title}</h1>`, ...extra });
const paths = (notes, { sections = [], current = [], ...extra } = {}) =>
  Object.fromEntries(Mappe.desiredPaths(notes, { sections, settings: settings(extra), current: new Map(current) }));

test('ulovlige tegn fjernes og navnet forkortes', () => {
  assert.strictEqual(Mappe.safeName('Møde: plan/budget [udkast] #2?', 'Ny note'), 'Møde planbudget udkast 2');
  assert.strictEqual(Mappe.safeName('   ', 'Ny note'), 'Ny note');
  assert.strictEqual(Mappe.safeName('x'.repeat(150), 'Ny note').length, 100);
});
test('navnet kan ikke blive skjult, ende på punktum eller være for langt til filsystemet', () => {
  assert.strictEqual(Mappe.safeName('.obsidian tips.', 'Ny note'), 'obsidian tips');
  assert.strictEqual(Mappe.safeName('..', 'Ny note'), 'Ny note');
  assert.strictEqual(Mappe.safeName('a\tb', 'Ny note'), 'a b');
  assert.ok(Buffer.byteLength(Mappe.safeName('😀'.repeat(100), 'Ny note')) <= 240);
  assert.ok(Mappe.safeName('😀'.repeat(100), 'Ny note').isWellFormed());
});
test('navnesammenfald uden hensyn til store bogstaver og Unicode-form', () => {
  const taken = new Set([Mappe.nameKey('Æble.md')]);
  assert.strictEqual(Mappe.uniqueName('æble', '.md', taken), 'æble 2.md');
  assert.strictEqual(Mappe.uniqueName('æble', '.md', taken), 'æble 3.md');
  assert.strictEqual(Mappe.uniqueName('Café'.normalize('NFD'), '.md', new Set([Mappe.nameKey('café.md')])), 'Café'.normalize('NFD') + ' 2.md');
});
test('sektioner med reserverede eller ulovlige navne får egne mapper', () => {
  const m = Mappe.sectionFolders([{ id: 's1', name: 'Arkiv' }, { id: 's2', name: 'Arbejde/Privat' }, { id: 's3', name: 'opgaver' }], settings());
  assert.deepStrictEqual([...m.values()], ['Arkiv 2', 'ArbejdePrivat', 'opgaver 2']);
});
test('en husket mappe beholdes, så længe navnet passer', () => {
  const sections = [
    { id: 's1', name: 'Rejser', createdAt: 1 }, { id: 's2', name: 'rejser', createdAt: 2 },
    { id: 's3', name: 'Nyt navn', createdAt: 3 }, { id: 's4', name: 'Væk', deleted: true }, { id: 's5', name: 'Også væk', trashedAt: 1 },
  ];
  const m = Mappe.sectionFolders(sections, settings({ sectionFolders: { s2: 'Rejser', s3: 'Gammelt navn' } }));
  assert.deepStrictEqual(Object.fromEntries(m), { s1: 'Rejser 2', s2: 'Rejser', s3: 'Nyt navn' });
});
test('stier for sektion, arkiv, papirkurv og fravalgt sektion', () => {
  const notes = [
    { id: 'a', html: '<h1>A</h1>' }, { id: 'b', html: '<h1>B</h1>', sectionId: 's1' },
    { id: 'c', html: '<h1>C</h1>', archivedAt: 1 }, { id: 'd', html: '<h1>D</h1>', trashedAt: 1 },
    { id: 'e', html: '<h1>E</h1>', sectionId: 's2' }, { id: 'f', html: '<h1><br></h1>' },
  ];
  const p = Mappe.desiredPaths(notes, { sections: [{ id: 's1', name: 'Arbejde' }, { id: 's2', name: 'Privat' }], settings: settings({ excluded: ['s2'] }), current: new Map([['b', 'Arbejde/Kunder/B.md']]) });
  assert.deepStrictEqual(Object.fromEntries(p), { a: 'A.md', b: 'Arbejde/Kunder/B.md', c: 'Arkiv/C.md', d: null, e: null, f: null });
});
test('slettede noter og arkiverede noter i en fravalgt sektion får ingen fil; slettet sektion er ingen sektion', () => {
  const sections = [{ id: 's1', name: 'Privat' }, { id: 's2', name: 'Gammel', deleted: true }];
  assert.deepStrictEqual(paths([
    note('a', 'A', { deleted: true }), note('b', 'B', { sectionId: 's1', archivedAt: 1 }), note('c', 'C', { sectionId: 's2' }),
  ], { sections, excluded: ['s1'] }), { a: null, b: null, c: 'C.md' });
});
test('samme titel: ældste note får navnet, men en note med en passende sti går forud', () => {
  const notes = [note('b', 'Plan', { createdAt: 2 }), note('a', 'plan', { createdAt: 1 }), note('c', 'Plan', { createdAt: 3 })];
  assert.deepStrictEqual(paths(notes), { a: 'plan.md', b: 'Plan 2.md', c: 'Plan 3.md' });
  assert.deepStrictEqual(paths(notes, { current: [['c', 'Plan.md']] }), { c: 'Plan.md', a: 'plan 2.md', b: 'Plan 3.md' });
});
test('nuværende sti beholdes kun, hvis mappen og navnet passer', () => {
  const sections = [{ id: 's1', name: 'Arbejde' }];
  const one = (title, path, extra) => paths([note('a', title, extra)], { sections, current: [['a', path]] }).a;
  assert.strictEqual(one('Plan', 'Plan 2.md'), 'Plan 2.md');
  assert.strictEqual(one('Café', 'café.md'.normalize('NFD')), 'café.md'.normalize('NFD'));
  assert.strictEqual(one('C', 'Arkiv/2025/C.md', { archivedAt: 1 }), 'Arkiv/2025/C.md');
  assert.strictEqual(one('B', 'arbejde/B.md', { sectionId: 's1' }), 'arbejde/B.md');
  assert.strictEqual(one('Ny titel', 'Gammel titel.md'), 'Ny titel.md');
  assert.strictEqual(one('Møde', 'Møde 2025.md'), 'Møde.md');
  assert.strictEqual(one('A', 'Arbejde/A.md'), 'A.md');
  assert.strictEqual(one('B', 'B.md', { sectionId: 's1' }), 'Arbejde/B.md');
  assert.strictEqual(one('C', 'C.md', { archivedAt: 1 }), 'Arkiv/C.md');
});
test('noter øverst undgår navnene på mapper og CLAUDE.md og AGENTS.md', () => {
  const sections = [{ id: 's1', name: 'Arbejde' }];
  const notes = [note('a', 'arbejde'), note('b', 'Arkiv'), note('c', 'Opgaver'), note('d', 'claude'), note('e', 'AGENTS'),
    note('f', 'Arbejde', { sectionId: 's1' }), note('g', 'CLAUDE', { sectionId: 's1' })];
  assert.deepStrictEqual(paths(notes, { sections }), {
    a: 'arbejde 2.md', b: 'Arkiv 2.md', c: 'Opgaver 2.md', d: 'claude 2.md', e: 'AGENTS 2.md',
    f: 'Arbejde/Arbejde.md', g: 'Arbejde/CLAUDE.md',
  });
});
test('ny titel i en undermappe til en sektion bliver i undermappen', () => {
  const sections = [{ id: 's1', name: 'Arbejde' }];
  const notes = [note('a', 'C', { sectionId: 's1' }), note('b', 'Plan', { sectionId: 's1' }), note('c', 'Plan', { sectionId: 's1' })];
  assert.deepStrictEqual(paths(notes, { sections, current: [['a', 'Arbejde/Kunder/B.md'], ['b', 'Arbejde/Kunder/Plan.md'], ['c', 'Arbejde/Kunder/Gammel.md']] }),
    { a: 'Arbejde/Kunder/C.md', b: 'Arbejde/Kunder/Plan.md', c: 'Arbejde/Kunder/Plan 2.md' });
});
test('ny titel i en undermappe til arkivet bliver i undermappen', () => {
  assert.deepStrictEqual(paths([note('a', 'D', { archivedAt: 1 })], { current: [['a', 'Arkiv/2025/C.md']] }), { a: 'Arkiv/2025/D.md' });
});
test('en omdøbt sektionsmappe tager undermapperne med', () => {
  const sections = [{ id: 's1', name: 'Job' }];
  const notes = [
    note('a', 'B', { sectionId: 's1' }), note('b', 'Ny', { sectionId: 's1' }), note('c', 'C', { sectionId: 's1' }),
    note('d', 'D', { sectionId: 's1', archivedAt: 1 }), note('e', 'E', { sectionId: 's1', archivedAt: 1 }),
  ];
  const current = [['a', 'Arbejde/Kunder/B.md'], ['b', 'arbejde/Kunder/2025/Gammel.md'], ['c', 'Arbejde/C.md'],
    ['d', 'Arkiv/2025/D.md'], ['e', 'Arbejde/Kunder/E.md']];
  assert.deepStrictEqual(paths(notes, { sections, current, sectionFolders: { s1: 'Arbejde' } }),
    { a: 'Job/Kunder/B.md', b: 'Job/Kunder/2025/Ny.md', c: 'Job/C.md', d: 'Arkiv/2025/D.md', e: 'Arkiv/E.md' });
});
test('filnavnet har samme Unicode-form og længde, uanset hvordan titlen er skrevet', () => {
  const title = 'é'.repeat(120);
  assert.strictEqual(Mappe.safeName(title.normalize('NFD'), 'x'), Mappe.safeName(title, 'x'));
  assert.strictEqual(Mappe.safeName(title.normalize('NFD'), 'x').length, 100);
});
test('en sektion uden brugbare tegn i navnet får et navn på appens sprog', () => {
  const s = [{ id: 's1', name: '???' }];
  assert.deepStrictEqual([...Mappe.sectionFolders(s, settings()).values()], ['Sektion']);
  assert.deepStrictEqual([...Mappe.sectionFolders(s, settings({ sectionFallback: 'Section' })).values()], ['Section']);
});
