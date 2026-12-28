// Kør med: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const Md = require('../md.js');
const Net = require('../net.js');
const V = require('../vejledning.js');

const find = (notes) => V.find(notes, { titleOf: Md.title, key: Net.key });
const note = (id, html, x = {}) => ({ id, html, ...x });

test('noten findes på titlen, dansk eller engelsk, men ikke i arkivet eller papirkurven', () => {
  assert.deepStrictEqual(find([note('a', '<h1>Andet</h1>')]).state, 'none');
  assert.deepStrictEqual(find([note('a', '<h1>vejledning til  AI</h1><p>x</p>')]), { state: 'one', note: note('a', '<h1>vejledning til  AI</h1><p>x</p>'), count: 1 });
  assert.strictEqual(find([note('a', '<h1>Guide for AI</h1>')]).note.id, 'a');
  const gone = [{ trashedAt: 5 }, { archivedAt: 5 }, { deleted: true }];
  assert.strictEqual(find(gone.map((x, i) => note(`g${i}`, '<h1>Vejledning til AI</h1>', x))).state, 'none');
  const many = find([note('a', '<h1>Guide for AI</h1>'), note('b', '<h1>Vejledning til AI</h1>')]);
  assert.deepStrictEqual([many.state, many.count, many.note], ['many', 2, null]);
});

test('startteksten går gennem md og tilbage uden at ændre sig og har den rigtige titel', () => {
  for (const lang of ['da', 'en']) {
    const { html } = Md.fileToNote(V.startText(lang));
    assert.ok(V.isTitle(Md.title(html), Net.key), lang);
    assert.strictEqual(Md.noteToFile({ html }), V.startText(lang));
  }
});

const base = { lang: 'da', archive: 'Arkiv', tasks: 'Opgaver', lists: true, rules: 'Om mig/Vejledning til AI.md' };

test('blokken nævner mappernes navne og stien til reglerne', () => {
  const b = V.block(base);
  assert.match(b, /^<!-- 9Notes:/);
  assert.ok(b.includes('`Om mig/Vejledning til AI.md`') && b.includes('`Arkiv/`') && b.includes('`Opgaver/`'));
  assert.ok(!V.block({ ...base, lists: false }).includes('- [ ]'));
  for (const missing of ['none', 'many', 'outside']) assert.ok(!V.block({ ...base, rules: null, missing }).includes('.md`'), missing);
  assert.match(V.block({ ...base, lang: 'en' }), /folder/);
});

test('blokken sættes ind uden at røre resten og kan fjernes igen tegn for tegn', () => {
  const one = V.block(base), two = V.block({ ...base, lists: false });
  for (const text of ['# Mit\r\n\r\nx  ', 'x\n', '\ufeffhej', 'a\n\n\n', '']) {
    const a = V.insert(text, one);
    assert.ok(a.text.startsWith(text));
    assert.strictEqual(a.state, 'write');
    assert.strictEqual(V.insert(a.text, one, a.rec).state, 'ok');
    const b = V.insert(a.text, two, a.rec);
    assert.strictEqual(b.state, 'write');
    assert.ok(b.text.includes(two) && !b.text.includes(one));
    assert.strictEqual(V.remove(b.text, b.rec).text, text);
  }
  const own = V.insert(null, one);
  assert.strictEqual(own.rec.created, true);
  assert.deepStrictEqual(V.remove(own.text, own.rec), { state: 'delete' });
  assert.deepStrictEqual(V.remove(`${own.text}Mit\n`, own.rec), { state: 'write', text: 'Mit\n' });
});

test('en blok, andre har rettet eller fjernet, bliver, som den er, indtil brugeren vælger den igen', () => {
  const one = V.block(base), two = V.block({ ...base, lists: false });
  const a = V.insert('Mit\n', one);
  const changed = a.text.replace('9Notes', '9Notes!').replace(/`Arkiv/, '`X');
  assert.strictEqual(V.insert(changed, two, a.rec).state, 'edited');
  assert.strictEqual(V.remove(changed, a.rec).state, 'edited');
  assert.strictEqual(V.insert('Mit\n', two, a.rec).state, 'edited');
  assert.strictEqual(V.insert(a.text.replace(/<!-- 9Notes: slut.*\n/, ''), two, a.rec, true).state, 'edited');
  const again = V.insert(a.text.replace('`Arkiv/`', '`X/`'), two, null, true);
  assert.strictEqual(again.state, 'write');
  assert.ok(again.text.startsWith('Mit\n') && again.text.includes(two));
  // Samme blok med Windows-linjeskift er ikke en rettelse.
  assert.strictEqual(V.insert(a.text.replace(/\n/g, '\r\n'), one, a.rec).state, 'ok');
  // En anden computer har allerede skrevet den nye blok.
  assert.strictEqual(V.insert(V.insert('Mit\n', two).text, two, a.rec).state, 'ok');
});

test('blokken viser samme mærker for links som ai.js', () => {
  const Ai = require('../ai.js');
  for (const lang of ['da', 'en']) {
    const text = V.block({ lang, archive: 'Arkiv', tasks: 'Opgaver', lists: true, rules: null, missing: 'none' });
    const part = text.slice(text.indexOf(Ai.OPEN), text.indexOf(Ai.CLOSE) + Ai.CLOSE.length);
    assert.match(Ai.fromFile(`# A\n\n${part}\n`).aiLinks, /^\[\[Tit(el|le)\]\]: /);
    assert.ok(text.includes(Ai.MARK.slice(0, Ai.MARK.indexOf(' ('))));
  }
});
