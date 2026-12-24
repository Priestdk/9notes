// Kør med: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const Graf = require('../graf.js');
const Net = require('../net.js');
const Md = require('../md.js');

const N = (id, title, body, x = {}) => ({ id, html: `<h1>${title}</h1><p>${body || ''}</p>`, ...x });
const make = (notes) => Graf.graph(notes, Net.build(notes, { titleOf: Md.title }));
const ids = (g) => g.nodes.map((n) => n.id).sort();
const edges = (g) => g.edges.map(([a, b]) => [g.nodes[a].id, g.nodes[b].id].sort().join('-')).sort();

const four = [
  N('a', 'A', '[[B]] og [[B]] igen', { sectionId: 's1' }), N('b', 'B', '[[A]] [[C]]', { sectionId: 's2' }),
  N('c', 'C', '[[C]] [[Findes ikke]] [[Gammel]]'), N('d', 'D', ''), N('e', 'E', '[[C]]', { sectionId: 's1' }),
  N('g', 'Gammel', '[[A]]', { archivedAt: 5 }),
];

test('hver note er en prik, og to noter har højst én streg', () => {
  const g = make(four);
  assert.deepStrictEqual(ids(g), ['a', 'b', 'c', 'd', 'e']); // den arkiverede er ikke med
  assert.deepStrictEqual(edges(g), ['a-b', 'b-c', 'c-e']);
});

test('størrelsen følger antallet af noter, der linker til noten', () => {
  const g = make(four), by = Object.fromEntries(g.nodes.map((n) => [n.id, n.mentions]));
  assert.deepStrictEqual(by, { a: 1, b: 1, c: 2, d: 0, e: 0 });
  assert.ok(Graf.radius(5) > Graf.radius(1) && Graf.radius(1) > Graf.radius(0) && Graf.radius(1e6) <= 18);
});

test('noter uden links er skjult, til man slår dem til', () => {
  assert.deepStrictEqual(ids(Graf.view(make(four), {})), ['a', 'b', 'c', 'e']);
  assert.deepStrictEqual(ids(Graf.view(make(four), { lonely: true })), ['a', 'b', 'c', 'd', 'e']);
});

test('sektioner kan slås fra, og stregerne følger med', () => {
  const g = Graf.view(make(four), { off: new Set(['s2']) });
  assert.deepStrictEqual([ids(g), edges(g)], [['a', 'c', 'e'], ['c-e']]);
  assert.deepStrictEqual(ids(Graf.view(make(four), { off: new Set(['']) })), ['a', 'b', 'e']); // '' = uden sektion
});

test('kun om én note: ét eller to led', () => {
  assert.deepStrictEqual(ids(Graf.view(make(four), { center: 'a', depth: 1 })), ['a', 'b']);
  assert.deepStrictEqual(ids(Graf.view(make(four), { center: 'a', depth: 2 })), ['a', 'b', 'c']);
  assert.deepStrictEqual(edges(Graf.view(make(four), { center: 'c', depth: 1 })), ['b-c', 'c-e']);
});

test('noten i midten bliver, selv om den er alene, eller dens sektion er slået fra', () => {
  assert.deepStrictEqual(ids(Graf.view(make(four), { center: 'd', depth: 2 })), ['d']);
  assert.deepStrictEqual(ids(Graf.view(make(four), { center: 'a', depth: 1, off: new Set(['s1']) })), ['a', 'b']);
});

const settle = (g, old) => { const s = Graf.place(g, old); while (Graf.tick(s)); return s; };
test('placeringen er ens hver gang, og prikkerne ligger ikke oven i hinanden', () => {
  const g = Graf.view(make(four), { lonely: true }), s = settle(g), t = settle(g);
  assert.deepStrictEqual([...s.x], [...t.x]);
  for (let i = 0; i < g.nodes.length; i++) for (let j = 0; j < i; j++) {
    assert.ok(Math.hypot(s.x[i] - s.x[j], s.y[i] - s.y[j]) > 20, `${i} og ${j}`);
  }
});

test('noter med links ligger tættere end noter uden', () => {
  const notes = Array.from({ length: 12 }, (_, i) => N(`n${i}`, `N${i}`, i % 6 ? `[[N${i - i % 6}]]` : ''));
  const g = Graf.view(make(notes), {}), s = settle(g), d = (a, b) => Math.hypot(s.x[a] - s.x[b], s.y[a] - s.y[b]);
  const at = (id) => g.nodes.findIndex((n) => n.id === id);
  assert.ok(d(at('n0'), at('n3')) < d(at('n0'), at('n9')));
});

test('prikker, der var der før, bliver, hvor de var', () => {
  const s = Graf.place(make(four), new Map([['c', [120, -40]]]));
  const i = s.nodes.findIndex((n) => n.id === 'c');
  assert.deepStrictEqual([s.x[i], s.y[i]], [120, -40]);
});

test('rammen om alle prikker, også når der er nul eller én', () => {
  const f = Graf.fit(settle(make(four)), 800, 600);
  const s = settle(make(four));
  for (let i = 0; i < s.x.length; i++) {
    const x = s.x[i] * f.k + f.x, y = s.y[i] * f.k + f.y;
    assert.ok(x > 0 && x < 800 && y > 0 && y < 600);
  }
  for (const g of [make([]), make([N('a', 'A')])]) assert.ok(Object.values(Graf.fit(settle(g), 300, 300)).every(Number.isFinite));
});

test('et tryk rammer den nærmeste prik inden for rækkevidde', () => {
  const s = Graf.place(make(four), new Map([['a', [0, 0]], ['b', [30, 0]], ['c', [500, 0]], ['d', [500, 90]], ['e', [500, 180]]]));
  assert.strictEqual(s.nodes[Graf.hit(s, 12, 0, 20)].id, 'a');
  assert.strictEqual(s.nodes[Graf.hit(s, 18, 0, 20)].id, 'b');
  assert.strictEqual(Graf.hit(s, 250, 0, 20), -1);
});

test('2.000 noter: et trin er hurtigt nok til at trække i grafen', () => {
  const notes = Array.from({ length: 2000 }, (_, i) => N(`n${i}`, `N${i}`, `[[N${(i * 7) % 500}]] [[N${(i * 13) % 2000}]]`));
  const g = make(notes), s = Graf.place(g);
  for (let i = 0; i < 20; i++) Graf.tick(s);
  const t = performance.now();
  for (let i = 0; i < 10; i++) Graf.tick(s);
  const ms = (performance.now() - t) / 10;
  assert.ok(ms < 40, `${ms} ms`); // rummeligt, så en travl maskine ikke fejler
  assert.ok([...s.x, ...s.y].every(Number.isFinite));
});

test('samme noter og streger kan tegnes videre; nye noter eller links kræver en ny opstilling', () => {
  const a = make(four), retitled = make(four.map((n) => (n.id === 'd' ? N('d', 'Nyt navn', '') : n)));
  assert.ok(Graf.same(a, retitled)); // kun en titel er anderledes
  assert.ok(!Graf.same(a, make([...four, N('f', 'F', '')])));
  assert.ok(!Graf.same(a, make(four.map((n) => (n.id === 'd' ? N('d', 'D', '[[A]]') : n)))));
  assert.ok(!Graf.same(null, a));
});

test('en streg ved, hvilken vej linket går, og om det går begge veje', () => {
  const way = (g) => g.edges.map(([a, b, both]) => `${g.nodes[a].id}${both ? '<>' : '>'}${g.nodes[b].id}`).sort();
  const g = make(four);
  assert.deepStrictEqual(way(g), ['a<>b', 'b>c', 'e>c']);
  assert.deepStrictEqual(way(Graf.view(g, { center: 'c', depth: 1 })), ['b>c', 'e>c']);
  // Går linket pludselig begge veje, skal der tegnes om.
  assert.ok(!Graf.same(g, make(four.map((n) => (n.id === 'c' ? N('c', 'C', '[[E]] [[C]] [[Findes ikke]] [[Gammel]]', {}) : n)))));
});

test('dybden kan være op til fem led', () => {
  const row = make(Array.from({ length: 8 }, (_, i) => N(`n${i}`, `T${i}`, i < 7 ? `[[T${i + 1}]]` : '')));
  for (const depth of [1, 2, 3, 4, 5]) assert.strictEqual(Graf.view(row, { center: 'n0', depth }).nodes.length, depth + 1);
});

test('noter, der mangler, kan vises som én prik pr. titel', () => {
  const notes = [N('a', 'A', '[[Findes ikke]] [[B]]'), N('b', 'B', '[[findes  IKKE|her]]'), N('g', 'Gammel', '', { archivedAt: 5 }), N('c', 'C', '[[Gammel]]')];
  const net = Net.build(notes, { titleOf: Md.title });
  const missing = (t) => ({ key: Net.key(t), title: t });
  assert.deepStrictEqual(ids(Graf.graph(notes, net)), ['a', 'b', 'c']);
  const g = Graf.graph(notes, net, { missing }), gone = g.nodes.filter((n) => n.missing);
  assert.strictEqual(gone.length, 1); // den arkiverede mangler ikke
  assert.strictEqual(gone[0].title, 'Findes ikke');
  assert.strictEqual(gone[0].mentions, 2);
  assert.strictEqual(g.edges.length, 3);
});
