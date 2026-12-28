// Kør med: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const Ai = require('../ai.js');
const Md = require('../md.js');

test('en note er låst, medmindre brugeren har åbnet den', () => {
  assert.strictEqual(Ai.mayEdit({}), false);
  assert.strictEqual(Ai.mayEdit({ aiEdit: false }), false);
  assert.strictEqual(Ai.mayEdit({ aiEdit: true }), true);
});

test('en åben note uden links står i filen som før', () => {
  for (const n of [{ html: '<h1>A</h1><p>b</p>' }, { html: '<h1>A</h1>', frontmatter: '---\nx: 1\n---\n' }]) {
    assert.strictEqual(Ai.toFile(n, false), Md.noteToFile(n));
  }
});

test('mærket og AI\'s links kommer med i filen og ikke ind i noten', () => {
  const links = '[[B]]: hører sammen\n[[C]]';
  for (const frontmatter of [null, '---\nx: 1\n---\n']) {
    for (const aiLinks of ['', links]) for (const locked of [true, false]) {
      const n = { html: '<h1>A</h1><p>tekst</p>', frontmatter, aiLinks };
      const text = Ai.toFile(n, locked);
      assert.strictEqual(text.includes(Ai.MARK), locked);
      const back = Ai.fromFile(text.replace(/\n/g, '\r\n'));
      assert.deepStrictEqual({ ...back, html: Md.normalize(back.html) }, { html: Md.normalize(n.html), frontmatter, aiLinks, marked: locked });
    }
  }
});

test('kun linjer med et link er gyldige; ellers bliver delen stående som tekst', () => {
  assert.strictEqual(Ai.parseLinks('- [[B]]: hvorfor\n\n* [[C|c]]\n- [[C|c]]\n'), '[[B]]: hvorfor\n[[C|c]]');
  assert.strictEqual(Ai.parseLinks('- se også [[B]]'), null);
  assert.strictEqual(Ai.parseLinks('fri tekst'), null);
  assert.strictEqual(Ai.parseLinks(`[[B]] ${'x'.repeat(500)}`), null);
  const text = `# A\n\ntekst\n\n${Ai.OPEN}\nfri tekst\n${Ai.CLOSE}\n`;
  const n = Ai.fromFile(text);
  assert.strictEqual(n.aiLinks, '');
  assert.match(n.html, /fri tekst/);
});

test('links kan omdøbes og tælles med', () => {
  assert.strictEqual(Ai.renameLinks('[[A & B]]: x < y\n[[C]]', 'A & B', 'Ny & bedre'), '[[Ny & bedre]]: x < y\n[[C]]');
  assert.strictEqual(Ai.withLinks({ html: '<h1>A</h1>', aiLinks: '[[B]]: <i>' }).html, '<h1>A</h1><p>[[B]]: &lt;i&gt;</p>');
  const n = { html: '<h1>A</h1>' };
  assert.strictEqual(Ai.withLinks(n), n);
});

test('retag retter kun mærket og AI\'s links, og resten af filen bliver, som den er skrevet', () => {
  for (const text of ['# A\n\n* et\n* to\n\n\n\nslut', '---\ntags: x\n---\n\n# A\n__fed__\n', '\ufeff# A\r\n\r\n+ et\r\n', '']) {
    const locked = Ai.retag(text, { aiLinks: '[[B]]: hvorfor' }, true);
    const was = Ai.fromFile(text);
    const now = Ai.fromFile(locked);
    assert.deepStrictEqual([now.html, now.frontmatter, now.aiLinks, now.marked], [was.html, was.frontmatter, '[[B]]: hvorfor', true]);
    assert.strictEqual(Ai.retag(locked, { aiLinks: '[[B]]: hvorfor' }, true), locked);
    const open = Ai.retag(locked, {}, false);
    assert.strictEqual(open.trimEnd(), text.trimEnd());
  }
});
