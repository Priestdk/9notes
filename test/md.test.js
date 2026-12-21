// Kør med: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const Md = require('../md.js');

test('overskrifter, afsnit og linjeskift', () => {
  assert.strictEqual(Md.toHtml('# Titel\n\nLinje et\nLinje to\n\n#### Lille\n'),
    '<h1>Titel</h1><p>Linje et<br>Linje to</p><h4>Lille</h4>');
  assert.strictEqual(Md.toMd('<h1>Titel</h1><p>Linje et<br>Linje to</p><h4>Lille</h4>'),
    '# Titel\n\nLinje et\nLinje to\n\n#### Lille\n');
});

test('fed, kursiv og understreget', () => {
  assert.strictEqual(Md.toHtml('**fed** *kursiv* __også fed__ _også kursiv_ <u>under</u>'),
    '<p><b>fed</b> <i>kursiv</i> <b>også fed</b> <i>også kursiv</i> <u>under</u></p>');
  assert.strictEqual(Md.toMd('<p><b>fed</b> <i>kursiv</i> <u>under</u></p>'), '**fed** *kursiv* <u>under</u>\n');
});

test('indlejret formatering går begge veje', () => {
  for (const html of [
    '<p><b><i>x</i></b></p>', '<p><i><b>x</b></i></p>', '<p><i>a <b>b</b></i></p>', '<p><b>a <i>b</i> c</b></p>',
    '<p><u><b>a</b></u> <b><u>b</u></b></p>', '<p><b>a<br>b</b></p>',
  ]) assert.strictEqual(Md.toHtml(Md.toMd(html)), html, html);
});

test('en * midt i et ord deler ikke et ** (markdowns 3-regel)', () => {
  for (const html of ['<p><b>a<i>b</i></b></p>', '<p><i>a<b>b</b></i></p>', '<p><i>a<b>b</b>c</i></p>'])
    assert.strictEqual(Md.toHtml(Md.toMd(html)), html, html);
  // Naboerne samles, før der skrives.
  assert.strictEqual(Md.toHtml(Md.toMd('<p><b>a</b><b><i>b</i></b></p>')), '<p><b>a<i>b</i></b></p>');
  assert.strictEqual(Md.toHtml('*foo**bar**baz*'), '<p><i>foo<b>bar</b>baz</i></p>');
});

test('stjerner og understreger, der ikke er formatering, står som tekst', () => {
  assert.strictEqual(Md.toHtml('2 * 3 * 4 og fil_navn_her **halv'), '<p>2 * 3 * 4 og fil_navn_her **halv</p>');
  assert.strictEqual(Md.toHtml('<u>uden slut **a**'), '<p>&lt;u&gt;uden slut <b>a</b></p>');
  assert.strictEqual(Md.toHtml('**a <u>b** c</u>'), '<p>**a <u>b** c</u></p>');
});

test('mellemrum og linjeskift flyttes uden for fed og kursiv, og ens naboer samles', () => {
  assert.strictEqual(Md.toMd('<p><b>fed </b>tekst<i><br></i></p>'), '**fed** tekst\n<br>\n');
  assert.strictEqual(Md.toMd('<p><b>a</b><b>b</b> <b><b>c</b></b></p>'), '**ab** **c**\n');
});

test('tomme afsnit og tomme linjer går begge veje', () => {
  for (const html of [
    '<h1><br></h1>', '<h1>T</h1><p><br></p><p>a</p><p><br></p>', '<p>a<br><br>b</p>', '<p>a<br></p>',
    '<p><br>a</p>', '<p><br><br></p>', '<h2>a<br>b</h2>',
  ]) assert.strictEqual(Md.toHtml(Md.toMd(html)), html, html);
});

test('tegn escapes i html og afkodes i md', () => {
  assert.strictEqual(Md.toHtml('a < b & c > d'), '<p>a &lt; b &amp; c &gt; d</p>');
  assert.strictEqual(Md.toMd('<p>a &lt; b &amp; c &gt; d&nbsp;e</p>'), 'a < b & c > d\u00a0e\n');
});

test('normalize fjerner attributter og pakker span, font og a ud', () => {
  assert.strictEqual(
    Md.normalize('<p style="a>b"><span class="x">A</span> <font color="red"><a href="https://x.dk">b</a></font><br/>&nbsp;</p>'),
    '<p>A b<br>\u00a0</p>');
});

test('frontmatter bevares ordret', () => {
  const text = '---\nopdateret: 2026-12-21\ntags: [a, b]\n---\n# Om\n';
  assert.deepStrictEqual(Md.splitFrontmatter(text), { frontmatter: '---\nopdateret: 2026-12-21\ntags: [a, b]\n---\n', body: '# Om\n' });
  assert.strictEqual(Md.noteToFile(Md.fileToNote(text)), text);
});

test('frontmatter uden slutlinje er almindelig tekst, og uden indhold tilføjes intet', () => {
  assert.deepStrictEqual(Md.splitFrontmatter('---\na: 1\n'), { frontmatter: null, body: '---\na: 1\n' });
  assert.strictEqual(Md.noteToFile(Md.fileToNote('---\na: 1\n---\n')), '---\na: 1\n---\n');
  assert.strictEqual(Md.noteToFile({ html: '<p>x</p>', frontmatter: '---\na: 1\n---' }), '---\na: 1\n---\nx\n');
});

test('titel er første tekstlinje', () => {
  assert.strictEqual(Md.title('<h1><br></h1><p>Første <b>linje</b></p>'), 'Første linje');
  assert.strictEqual(Md.title('<table><tbody><tr><td>a</td><td>b</td></tr><tr><td>c</td></tr></tbody></table>'), 'a b');
  assert.strictEqual(Md.title('<h1><br></h1>'), '');
});

test('CRLF og BOM fjernes ved læsning', () => {
  assert.strictEqual(Md.fileToNote('\uFEFF# A\r\n\r\nB\r\n').html, '<h1>A</h1><p>B</p>');
});
