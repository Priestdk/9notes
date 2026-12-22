// Kør med: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const Opgaver = require('../opgaver.js');

const at = (s) => Opgaver.remindMs(s);
const T = (id, text, extra = {}) => ({ id, text, done: false, listId: 'L', createdAt: 1, updatedAt: 10, ...extra });
const short = (text) => Opgaver.parse(text).tasks.map((t) => [t.text, t.state, t.details]);

test('parse læser opgaver, påmindelser og detaljer', () => {
  const p = Opgaver.parse('# Indkøb\n\n- [ ] Mælk\n- [ ] Ring ⏰ 2030-01-02 08:00\n    Linje 1\n\n      Linje 2\n* [X] Æg\n1. [ ] Brød ⏰ 2030-01-02\n');
  assert.strictEqual(p.heading, 'Indkøb');
  assert.deepStrictEqual(p.tasks.map((t) => [t.text, t.state, t.details]), [
    ['Mælk', '', ''], ['Ring', '2030-01-02 08:00', 'Linje 1\n\n  Linje 2'], ['Æg', 'x', ''], ['Brød', '2030-01-02 08:00', '']]);
});

test('parse springer det over, der ikke er opgaver', () => {
  assert.deepStrictEqual(short('---\na: 1\n- [ ] nej\n---\n- punkt\n- [ ]\n- [/] i gang\n```\n- [ ] kode\n```\n> - [ ] citat\n- [ ] ja\n'), [['ja', '', '']]);
  assert.deepStrictEqual(short('```js```\n- [ ] ja\n'), [['ja', '', '']]);
  assert.strictEqual(Opgaver.parse('tekst\n# Senere\n').heading, null);
  assert.deepStrictEqual(short('- [ ] a ⏰ 2030-02-31 08:00\n'), [['a ⏰ 2030-02-31 08:00', '', '']]);
});

test('en opgave under et almindeligt punkt er en opgave, og en underopgave er detaljer', () => {
  assert.deepStrictEqual(short('- gruppe\n  - [ ] a\n    - [ ] under\n  - [ ] b\n'), [['a', '', '- [ ] under'], ['b', '', '']]);
});

test('render skriver åbne, ventende og færdige opgaver', () => {
  const now = at('2030-01-01 12:00');
  const text = Opgaver.render('Indkøb', [
    T('c', 'Æg', { done: true, updatedAt: 5 }), T('b', 'Ring', { remindAt: at('2030-01-02 08:00'), details: 'Nr. 1\n\nNr. 2' }),
    T('d', 'Brød', { createdAt: 2 }), T('a', 'Mælk'), T('e', 'Ost', { done: true, updatedAt: 9 })], now).text;
  assert.strictEqual(text, '# Indkøb\n\n- [ ] Mælk\n- [ ] Brød\n- [ ] Ring ⏰ 2030-01-02 08:00\n    Nr. 1\n\n    Nr. 2\n- [x] Ost\n- [x] Æg\n');
});

// En afstemning: base er filen ved sidste afstemning, tasks var ens med den.
function base(text, tasks) {
  return { text, name: Opgaver.parse(text).heading, tasks: tasks.map((t) => Opgaver.snapshot(t)) };
}
const merge = (o) => Opgaver.merge({ list: { id: 'L', name: 'L', updatedAt: 1 }, now: 1000, mtime: 500, ...o });

test('uændret giver intet, også med CRLF, BOM og anden tekst', () => {
  const text = '\ufeff# L\r\n\r\nNoget tekst\r\n* [ ] a\r\n\tdetalje\r\n- punkt';
  const tasks = [T('a', 'a', { details: 'detalje' })];
  const r = merge({ base: base(text, tasks), text, tasks });
  assert.strictEqual(r.text, text);
  assert.deepStrictEqual([r.creates, r.updates, r.trash], [[], [], []]);
});

test('appens ændringer retter kun opgavens linje', () => {
  const text = '# L\r\n\r\nIntro\r\n* [ ] a\r\n\tdetalje\r\nMidt\r\n- [ ] b\r\n- [ ] c\r\n\r\nSlut\r\n';
  const before = [T('a', 'a', { details: 'detalje' }), T('b', 'b'), T('c', 'c')];
  const tasks = [{ ...before[0], done: true, updatedAt: 20 }, { ...before[1], trashedAt: 20, updatedAt: 20 }, { ...before[2], text: 'c2', updatedAt: 20 }, T('d', 'ny', { details: 'x' })];
  const r = merge({ base: base(text, before), text, tasks });
  assert.strictEqual(r.text, '# L\r\n\r\nIntro\r\n* [x] a\r\n\tdetalje\r\nMidt\r\n- [ ] c2\r\n- [ ] ny\r\n    x\r\n\r\nSlut\r\n');
  assert.deepStrictEqual(r.ids, ['a', 'c', 'd']);
  assert.deepStrictEqual([r.creates, r.updates, r.trash], [[], [], []]);
});

test('filens ændringer kommer ind i appen', () => {
  const old = '# L\n\n- [ ] Køb mælk\n- [ ] Ring til tandlægen\n- [ ] Vask bil\n';
  const tasks = [T('a', 'Køb mælk'), T('b', 'Ring til tandlægen'), T('c', 'Vask bil')];
  const text = '# L\n\n- [x] Køb mælk\n- [ ] Ring til tandlægen i dag ⏰ 2030-01-02 08:00\n- [ ] Skriv brev\n    til Bo\n';
  const r = merge({ base: base(old, tasks), text, tasks });
  assert.strictEqual(r.text, text);
  assert.deepStrictEqual(r.updates, [{ id: 'a', fields: { done: true, remindAt: null } }, { id: 'b', fields: { text: 'Ring til tandlægen i dag', remindAt: at('2030-01-02 08:00') } }]);
  assert.deepStrictEqual(r.creates, [{ text: 'Skriv brev', done: false, details: 'til Bo' }]);
  assert.deepStrictEqual(r.trash, ['c']);
});

test('en slettet og en ny, helt anden opgave er to opgaver', () => {
  const tasks = [T('a', 'Køb mælk')];
  const r = merge({ base: base('- [ ] Køb mælk\n', tasks), text: '- [ ] Ring til banken\n', tasks });
  assert.deepStrictEqual(r.trash, ['a']);
  assert.strictEqual(r.creates[0].text, 'Ring til banken');
});

test('forskellige felter flettes, og samme felt følger den nyeste ændring', () => {
  const old = '- [ ] Køb mælk\n';
  const was = [T('a', 'Køb mælk')];
  const text = '- [ ] Køb sødmælk\n';
  const both = merge({ base: base(old, was), text, tasks: [{ ...was[0], done: true, updatedAt: 600 }] });
  assert.strictEqual(both.text, '- [x] Køb sødmælk\n');
  assert.deepStrictEqual(both.updates, [{ id: 'a', fields: { text: 'Køb sødmælk' } }]);
  const app = merge({ base: base(old, was), text, tasks: [{ ...was[0], text: 'Køb minimælk', updatedAt: 600 }] });
  assert.strictEqual(app.text, '- [ ] Køb minimælk\n');
  assert.deepStrictEqual(app.updates, []);
  const file = merge({ base: base(old, was), text, tasks: [{ ...was[0], text: 'Køb minimælk', updatedAt: 400 }] });
  assert.strictEqual(file.text, text);
  assert.deepStrictEqual(file.updates, [{ id: 'a', fields: { text: 'Køb sødmælk' } }]);
});

test('fjernet i filen, men rettet i appen: opgaven skrives igen', () => {
  const was = [T('a', 'Køb mælk'), T('b', 'b')];
  const r = merge({ base: base('- [ ] Køb mælk\n- [ ] b\n', was), text: '- [ ] b\n', tasks: [{ ...was[0], details: 'økologisk', updatedAt: 20 }, was[1]] });
  assert.deepStrictEqual(r.trash, []);
  assert.strictEqual(r.text, '- [ ] b\n- [ ] Køb mælk\n    økologisk\n');
});

test('uden sidste afstemning lægges fil og liste sammen uden dubletter', () => {
  const r = merge({ base: null, text: '# L\n- [ ] a\n- [ ] b\n', tasks: [T('1', 'b'), T('2', 'c')] });
  assert.strictEqual(r.text, '# L\n- [ ] a\n- [ ] b\n- [ ] c\n');
  assert.deepStrictEqual(r.creates.map((c) => c.text), ['a']);
  assert.deepStrictEqual(r.ids, [null, '1', '2']);
  assert.deepStrictEqual([r.updates, r.trash], [[], []]);
});

test('en gammel påmindelse bliver ikke til en ny, og linjen ændres ikke', () => {
  const text = '- [ ] a ⏰ 2020-01-02 08:00\n';
  const r = merge({ base: null, text, tasks: [], now: at('2030-01-01 08:00') });
  assert.deepStrictEqual(r.creates, [{ text: 'a', done: false }]);
  assert.strictEqual(r.text, text);
});

test('navnet følger overskriften, og et nyt navn i appen retter den', () => {
  const b = { ...base('# L\n', []), name: 'L' };
  assert.strictEqual(merge({ base: b, text: '# Ny\n', tasks: [] }).name, 'Ny');
  const r = merge({ base: b, text: '# L\n', tasks: [], list: { id: 'L', name: 'Bedre', updatedAt: 20 } });
  assert.strictEqual(r.name, null);
  assert.strictEqual(r.text, '# Bedre\n');
});

test('en ny opgave i en fil uden afsluttende linjeskift', () => {
  const was = [T('a', 'a')];
  assert.strictEqual(merge({ base: base('- [ ] a', was), text: '- [ ] a', tasks: [...was, T('b', 'b')] }).text, '- [ ] a\n- [ ] b\n');
  assert.strictEqual(merge({ base: base('# L\nTekst\n', []), text: '# L\nTekst\n', tasks: [T('b', 'b')] }).text, '# L\nTekst\n\n- [ ] b\n');
});

test('en kodeblok, der ikke er lukket, skjuler ikke opgaverne under den', () => {
  const was = [T('a', 'a'), T('b', 'b')];
  const text = '- [ ] a\n```\n- [ ] b\n';
  const r = merge({ base: base('- [ ] a\n- [ ] b\n', was), text, tasks: was });
  assert.deepStrictEqual([r.trash, r.text], [[], text]);
  assert.strictEqual(merge({ base: null, text: 'ord\n```\n', tasks: [T('c', 'c')] }).text, 'ord\n```\n\n- [ ] c\n');
});

test('en streg, der rykker op øverst, bliver ikke til frontmatter', () => {
  const was = [T('a', 'a'), T('b', 'b')];
  const text = '- [ ] a\n---\n- [ ] b\n---\n';
  const r = merge({ base: base(text, was), text, tasks: [{ ...was[0], trashedAt: 20, updatedAt: 20 }, was[1]] });
  assert.strictEqual(r.text, '\n---\n- [ ] b\n---\n');
});
