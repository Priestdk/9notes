// Kør med: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const Links = require('../links.js');

const urls = (s) => Links.find(s).map((l) => [s.slice(l.start, l.end), l.href]);

test('finder https-, http- og www-adresser', () => {
  assert.deepStrictEqual(urls('Se https://example.com/a?b=1 og http://x.dk samt www.dr.dk'), [
    ['https://example.com/a?b=1', 'https://example.com/a?b=1'],
    ['http://x.dk', 'http://x.dk'],
    ['www.dr.dk', 'https://www.dr.dk'],
  ]);
});

test('tegnsætning efter adressen hører ikke med', () => {
  assert.deepStrictEqual(urls('Læs www.dr.dk. Eller (https://x.dk/side), tak!'), [
    ['www.dr.dk', 'https://www.dr.dk'],
    ['https://x.dk/side', 'https://x.dk/side'],
  ]);
});

test('parenteser inde i adressen beholdes', () => {
  assert.deepStrictEqual(urls('https://da.wikipedia.org/wiki/Kat_(dyr)'), [
    ['https://da.wikipedia.org/wiki/Kat_(dyr)', 'https://da.wikipedia.org/wiki/Kat_(dyr)'],
  ]);
});

test('tekst uden adresse giver ingen links', () => {
  assert.deepStrictEqual(Links.find('Ring til mor kl. 8. Køb mælk.'), []);
  assert.deepStrictEqual(Links.find(''), []);
  assert.deepStrictEqual(Links.find('https://'), []);
});

test('first giver den første adresse eller null', () => {
  assert.strictEqual(Links.first('Opgave www.x.dk og https://y.dk'), 'https://www.x.dk');
  assert.strictEqual(Links.first('ingen'), null);
});
