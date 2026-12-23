// Kør med: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const Sprog = require('../sprog.js');

test('læser kommaseparerede rækker med citationstegn og linjeskift', () => {
  const tab = Sprog.parse('nøgle,hvor,da,en\nhej,Forside,"Hej, ""du""","Hi\nthere"\n');
  assert.deepStrictEqual(tab.langs, ['da', 'en']);
  assert.strictEqual(tab.rows.hej.da, 'Hej, "du"');
  assert.strictEqual(tab.rows.hej.en, 'Hi\nthere');
});

test('læser Excels semikolon, BOM og CRLF', () => {
  const tab = Sprog.parse('﻿nøgle;hvor;da;en\r\nslet;Knap;Slet;Delete\r\n');
  assert.deepStrictEqual(tab.langs, ['da', 'en']);
  assert.strictEqual(tab.rows.slet.en, 'Delete');
});

test('vælger enhedens sprog og ellers dansk', () => {
  assert.strictEqual(Sprog.pickLanguage(['da', 'en'], ['en-GB', 'da']), 'en');
  assert.strictEqual(Sprog.pickLanguage(['da', 'en'], ['de-DE', 'en-US']), 'en');
  assert.strictEqual(Sprog.pickLanguage(['da', 'en'], ['fr-FR']), 'da');
  assert.strictEqual(Sprog.pickLanguage(['da', 'en'], []), 'da');
});

test('datoformatet følger enhedens variant af sproget', () => {
  assert.strictEqual(Sprog.locale('en', ['en-GB', 'da']), 'en-GB');
  assert.strictEqual(Sprog.locale('da', ['fr-FR']), 'da');
});

test('manglende oversættelse bruger dansk, ukendt nøgle sig selv', () => {
  const t = Sprog.translator(Sprog.parse('nøgle;hvor;da;en\na;;Arkiv;\nb;;Hej {navn};Hi {navn}\n'), 'en');
  assert.strictEqual(t('a'), 'Arkiv');
  assert.strictEqual(t('b', { navn: 'Bo' }), 'Hi Bo');
  assert.strictEqual(t('findes_ikke'), 'findes_ikke');
});

test('ental og flertal er to rækker', () => {
  const t = Sprog.translator(Sprog.parse('nøgle;hvor;da\nx_1;;1 opgave\nx_n;;{n} opgaver\n'), 'da');
  assert.strictEqual(t.count('x', 1), '1 opgave');
  assert.strictEqual(t.count('x', 3), '3 opgaver');
});

test('tekster.csv dækker alle nøgler, koden bruger, på alle sprog', () => {
  const dir = path.join(__dirname, '..');
  const tab = Sprog.parse(fs.readFileSync(path.join(dir, 'tekster.csv'), 'utf8'));
  const used = new Set();
  const code = ['index.html', 'app.js', 'sync.js', 'fortrolighed.js', 'sw.js'].map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');
  for (const m of code.matchAll(/data-t(?:-[a-z]+)?="([^"]+)"/g)) used.add(m[1]);
  // Også txt(betingelse ? 'a' : 'b'): alle nøgler mellem parenteserne tæller.
  for (const m of code.matchAll(/\btxt\(([^)]*)\)/g)) for (const k of m[1].matchAll(/'([^']+)'/g)) used.add(k[1]);
  for (const m of code.matchAll(/\btxt\.count\('([^']+)'/g)) { used.add(`${m[1]}_1`); used.add(`${m[1]}_n`); }
  for (const m of code.matchAll(/\btxt\.all\('([^']+)'/g)) used.add(m[1]);
  // ask(..., { okKey: 'slet' }): knappens tekstnøgle gives som streng.
  for (const m of code.matchAll(/\b(?:ok|cancel)Key: '([^']+)'/g)) used.add(m[1]);
  const missing = [...used].filter((k) => !tab.rows[k]);
  assert.deepStrictEqual(missing, []);
  const untranslated = Object.entries(tab.rows).flatMap(([k, r]) => tab.langs.filter((l) => !r[l]).map((l) => `${k}:${l}`));
  assert.deepStrictEqual(untranslated, []);
  const unused = Object.keys(tab.rows).filter((k) => !used.has(k));
  assert.deepStrictEqual(unused, []);
});
