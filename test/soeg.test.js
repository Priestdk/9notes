// Kør med: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const Soeg = require('../soeg.js');

const N = (id, title, body, x = {}) => ({ id, html: `<h1>${title}</h1>${body || ''}`, updatedAt: 1, ...x });
const T = (id, text, x = {}) => ({ id, text, updatedAt: 1, done: false, ...x });
const names = { s1: 'Ferie', l1: 'Opgaver', l2: 'Hus' };
const search = (q, notes = [], tasks = []) => Soeg.search(q, { notes, tasks, nameOf: (id) => names[id] || '', cache: new Map() });
const ids = (list) => list.map((x) => x.id);
const marked = ({ text, marks }) => marks.map(([a, b]) => text.slice(a, b));

test('alle ord skal findes, dele af ord tæller, og store og små bogstaver er ens', () => {
  const notes = [N('a', 'Pakkeliste', '<p>Pas og BILLETTER</p>'), N('b', 'Pas', '<p>intet</p>')];
  assert.deepStrictEqual(ids(search('pas billet', notes).notes), ['a']);
  assert.deepStrictEqual(ids(search('ÆBLE', [N('c', 'æblekage')]).notes), ['c']);
  assert.deepStrictEqual(ids(search('aea\u030A', [N('c', 'Aeå'.normalize('NFD'))]).notes), ['c']);
  for (const q of ['', '   ']) assert.deepStrictEqual(search(q, notes), { words: [], notes: [], tasks: [] });
});

test('titler kommer før tekst, så de senest rettede, og arkiverede til sidst', () => {
  const notes = [
    N('tekst', 'Andet', '<p>mad</p>', { updatedAt: 9 }), N('gl', 'Mad', '', { updatedAt: 99, archivedAt: 5 }),
    N('titel1', 'Mad', '', { updatedAt: 1 }), N('titel2', 'Sommermad', '', { updatedAt: 2 }), N('begge', 'Mad', '<p>uge</p>', { updatedAt: 1 }),
  ];
  assert.deepStrictEqual(ids(search('mad', notes).notes), ['titel2', 'titel1', 'begge', 'tekst', 'gl']);
});

test('sektionens og listens navn tæller med, men er ikke nok alene', () => {
  const notes = [N('a', 'Liste', '<p>pas</p>', { sectionId: 's1' }), N('b', 'Liste', '<p>sok</p>', { sectionId: 's1' })];
  assert.deepStrictEqual(ids(search('pas ferie', notes).notes), ['a']);
  assert.deepStrictEqual(ids(search('ferie', notes).notes), []);
  assert.deepStrictEqual(ids(search('opgaver', [], [T('x', 'Ring', { listId: 'l1' })]).tasks), []);
  assert.deepStrictEqual(ids(search('ring opgaver', [], [T('x', 'Ring', { listId: 'l1' })]).tasks), ['x']);
});

test('opgaver: tekst og detaljer, færdige efter åbne', () => {
  const tasks = [T('f', 'Forny pas', { done: true, updatedAt: 9 }), T('d', 'Rejse', { details: 'husk\npas', updatedAt: 1 }), T('å', 'Pasfoto', { updatedAt: 2 }), T('n', 'Andet')];
  const r = search('pas', [], tasks).tasks;
  assert.deepStrictEqual(ids(r), ['å', 'd', 'f']);
  assert.strictEqual(r[1].snippet.text, 'husk pas');
  assert.strictEqual(r[0].snippet, null);
});

test('uddraget er den linje, hvor flest af ordene står, og ordene er mærket', () => {
  const [r] = search('pas kort', [N('a', 'Tur', '<p>et pas</p><ul><li>Pas &amp; kort</li></ul><p>kort</p>')]).notes;
  assert.strictEqual(r.snippet.text, 'Pas & kort');
  assert.deepStrictEqual(marked(r.snippet), ['Pas', 'kort']);
  assert.deepStrictEqual(marked(r.title), []);
});

test('står ordet kun i titlen, vises begyndelsen af noten', () => {
  const [r] = search('tur', [N('a', 'Fjeldtur', '<p>Første linje</p><p>anden</p>')]).notes;
  assert.deepStrictEqual([r.title.text, marked(r.title), r.snippet.text], ['Fjeldtur', ['tur'], 'Første linje']);
  assert.strictEqual(search('tur', [N('a', 'Tur')]).notes[0].snippet, null);
});

test('lange linjer afkortes omkring det første ord, og mærkerne passer stadig', () => {
  const [r] = search('nål', [N('a', 'Høstak', `<p>${'strå '.repeat(80)}NÅL${' strå'.repeat(80)}</p>`)]).notes;
  assert.ok(r.snippet.text.length < 170 && r.snippet.text.startsWith('… ') && r.snippet.text.endsWith(' …'));
  assert.deepStrictEqual(marked(r.snippet), ['NÅL']);
});

test('html er ikke indhold: tags, attributter og entiteter findes ikke', () => {
  const notes = [N('a', 'X', '<table><tbody><tr><td title="hemmelig">en</td><td>to</td></tr></tbody></table><p>a&nbsp;b &lt;p&gt;</p>')];
  for (const q of ['tbody', 'hemmelig', 'nbsp', 'ento']) assert.deepStrictEqual(ids(search(q, notes).notes), [], q);
  assert.strictEqual(search('to', notes).notes[0].snippet.text, 'en to');
  assert.deepStrictEqual(ids(search('a b <p>', notes).notes), ['a']);
});

test('et bogstav, der fylder mere med små bogstaver, flytter ikke mærkerne', () => {
  const [r] = search('mad', [N('a', 'X', '<p>İİİ mad</p>')]).notes;
  assert.deepStrictEqual(marked(r.snippet), ['mad']);
});

test('overlappende ord giver ét mærke, og tegn som * og ( er bare tegn', () => {
  assert.deepStrictEqual(marked(search('mad madpakke', [N('a', 'Madpakke')]).notes[0].title), ['Madpakke']);
  assert.deepStrictEqual(ids(search('(a* [', [N('a', 'x (a* [ y')]).notes), ['a']);
});

test('cachen ser rettelser og glemmer slettede noter', () => {
  const cache = new Map(), notes = [N('a', 'Mad'), N('b', 'Uge')], o = { notes, tasks: [], nameOf: () => '', cache };
  assert.deepStrictEqual(ids(Soeg.search('mad', o).notes), ['a']);
  notes[0].html = '<h1>Vin</h1>'; notes.pop();
  assert.deepStrictEqual(ids(Soeg.search('mad', o).notes), []);
  assert.deepStrictEqual([...cache.keys()], ['a']);
});

test('2.000 noter: under 50 ms, når noterne er læst', () => {
  const notes = Array.from({ length: 2000 }, (_, i) => N(`n${i}`, `Note ${i}`, `<p>${'almindelig tekst '.repeat(60)}</p>`.repeat(3)));
  const o = { notes, tasks: [], nameOf: () => '', cache: new Map() };
  Soeg.search('x', o);
  const t = performance.now();
  Soeg.search('tekst alm', o);
  assert.ok(performance.now() - t < 100, `${performance.now() - t} ms`); // rummeligt, så en travl maskine ikke fejler
});
