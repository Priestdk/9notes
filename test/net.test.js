// Kør med: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const Net = require('../net.js');
const Md = require('../md.js');
const Mappe = require('../mappe.js');

const build = (notes, opts) => Net.build(notes, { titleOf: Md.title, ...opts });
const N = (id, title, body = '', extra = {}) => ({ id, html: `<h1>${title}</h1>${body}`, ...extra });

test('finder [[links]] med anden tekst og overskrift', () => {
  const t = 'Se [[Pakkeliste]] og [[Fjeldtur#Dag 2|turen]].';
  assert.deepStrictEqual(Net.find(t).map((l) => [t.slice(l.start, l.end), l.target, t.slice(l.from, l.to)]), [
    ['[[Pakkeliste]]', 'Pakkeliste', 'Pakkeliste'],
    ['[[Fjeldtur#Dag 2|turen]]', 'Fjeldtur', 'turen'],
  ]);
});

test('tomme, halve og indlejrede links er almindelig tekst', () => {
  for (const s of ['[[]]', '[[ ]]', '[[Pakke', 'Pakke]]', '[[#Overskrift]]', '[[|tekst]]', '![[billede.png]]', '[Pakke]', '[[a\nb]]']) assert.deepStrictEqual(Net.find(s), [], s);
  assert.strictEqual(Net.find('[[[Pakke]]]')[0].target, 'Pakke');
  assert.strictEqual(Net.find('[[a [[Pakke]]')[0].target, 'Pakke');
});

test('navnet i et link er det samme som filens navn', () => {
  for (const s of ['Pakkeliste', 'Idé #1: hvad nu?', '  a   b  ', 'A/B [test]', 'x'.repeat(130), 'Slut.', 'Ae\u0301']) assert.strictEqual(Net.name(s), Mappe.safeName(s, ''), s);
});

test('store og små bogstaver, ulovlige tegn, sti og .md er ligegyldige', () => {
  const net = build([N('a', 'Idé #1: Hvad nu?'), N('b', 'Ae\u0301')]);
  for (const s of ['idé 1 hvad nu', 'Idé #1: Hvad nu?', 'Mappe/Idé 1 Hvad nu', 'Idé 1 Hvad nu.md']) assert.deepStrictEqual(net.ids(s), ['a'], s);
  assert.deepStrictEqual(net.ids('AÉ'), ['b']);
  assert.deepStrictEqual(net.ids('findes ikke'), []);
});

test('en titel med skråstreg er ikke en sti', () => {
  assert.deepStrictEqual(build([N('a', 'Ris/pasta'), N('b', 'pasta')]).ids('Ris/pasta'), ['a']);
});

test('filens navn virker, når ingen note har den titel', () => {
  const names = new Map([['a', 'Om mig'], ['b', 'Mad']]);
  const net = build([N('a', 'Hvem er jeg'), N('b', 'Noget andet'), N('c', 'Mad')], { names });
  assert.deepStrictEqual(net.ids('Om mig'), ['a']);
  assert.deepStrictEqual(net.ids('Mad'), ['c']);
});

test('samme titel giver flere noter, og en arkiveret note kun, når den er alene', () => {
  const net = build([N('a', 'Mad'), N('b', 'mad'), N('c', 'Mad', '', { archivedAt: 5 }), N('d', 'Gammel', '', { archivedAt: 5 })]);
  assert.deepStrictEqual(net.ids('Mad'), ['a', 'b']);
  assert.deepStrictEqual(net.ids('Gammel'), ['d']);
});

test('nævnt i: hver note én gang, uden noten selv, med teksten omkring linket', () => {
  const net = build([
    N('a', 'Mad', '<p>Selv: [[Mad]]</p>'),
    N('b', 'Uge', '<p>Mandag &amp; <b>tirsdag</b>: [[Mad]] og ris</p><p>[[mad]] igen</p>'),
    N('c', 'Andet', '<ul><li>[[Rejse]]</li></ul>'),
  ]);
  assert.deepStrictEqual(net.mentions('a'), [{ id: 'b', text: 'Mandag & tirsdag: [[Mad]] og ris' }]);
  assert.deepStrictEqual(net.mentions('b'), []);
  assert.deepStrictEqual(net.links('b'), ['Mad']);
});

test('lange linjer afkortes omkring linket', () => {
  const [m] = build([N('a', 'Mad'), N('b', 'Uge', `<p>${'ord '.repeat(60)}[[Mad]]${' ord'.repeat(60)}</p>`)]).mentions('a');
  assert.ok(m.text.length < 140 && m.text.startsWith('…') && m.text.endsWith('…') && m.text.includes('[[Mad]]'), m.text);
});

test('links tælles kun, hvor editoren også viser dem: inden for samme tekststykke', () => {
  const net = build([N('a', 'Mad'), N('b', 'Uge', '<p>[[<b>Mad</b>]]</p>'), N('c', 'Dag', '<p><b>[[Mad]]</b></p>'), N('d', 'Nat', '<p>[[Mad</p><p>x]]</p>')]);
  assert.deepStrictEqual(net.mentions('a').map((m) => m.id), ['c']);
});

test('ny titel: kun selve linkene ændres, resten er tegn for tegn det samme', () => {
  const html = '<h1>Uge &amp; dag</h1><p title="[[Mad]]">[[mad]], [[Mad|spise]], [[Mad#Ris &amp; ko]] [[Madro]] &#91;&nbsp;x</p>';
  assert.strictEqual(Net.rename(html, 'Mad', 'Kost: øl & <vin>?'),
    '<h1>Uge &amp; dag</h1><p title="[[Mad]]">[[Kost øl &amp; vin]], [[Kost øl &amp; vin|spise]], [[Kost øl &amp; vin#Ris &amp; ko]] [[Madro]] &#91;&nbsp;x</p>');
  assert.strictEqual(Net.rename(html, 'Findes ikke', 'x'), html);
});

test('ny titel: et link til en titel med &-tegn og med mappe foran rettes også', () => {
  assert.strictEqual(Net.rename('<p>[[Salt &amp; peber]] [[Om mig/Salt &amp; peber]]</p>', 'Salt & peber', 'Krydderi'), '<p>[[Krydderi]] [[Krydderi]]</p>');
});

test('cachen giver det samme svar og ser rettelser', () => {
  const cache = new Map();
  const notes = [N('a', 'Mad'), N('b', 'Uge', '<p>[[Mad]]</p>')];
  assert.strictEqual(build(notes, { cache }).mentions('a').length, 1);
  notes[1].html = '<h1>Uge</h1><p>intet</p>';
  assert.strictEqual(build(notes, { cache }).mentions('a').length, 0);
  notes.pop();
  build(notes, { cache });
  assert.deepStrictEqual([...cache.keys()], ['a']);
});

test('md-filen og tilbage ændrer ikke links', () => {
  const html = '<h1>Uge</h1><p>[[Mad|spise]] og [[Ris &amp; ko]]</p>';
  assert.strictEqual(Md.normalize(Md.fileToNote(Md.noteToFile({ html })).html), Md.normalize(html));
});

test('2.000 noter: hurtigt nok til at køre, mens man skriver', () => {
  const notes = Array.from({ length: 2000 }, (_, i) => N(`n${i}`, `Note ${i}`, `<p>${'tekst '.repeat(100)}[[Note ${(i * 7) % 2000}]] [[Note ${i % 50}]]</p>`));
  const cache = new Map();
  build(notes, { cache });
  const t = performance.now();
  build(notes, { cache }).mentions('n3');
  assert.ok(performance.now() - t < 100, `${performance.now() - t} ms`);
});

test('links fra en note står i den rækkefølge, de først nævnes', () => {
  const net = build([N('a', 'Mad', '<p>[[Uge]], [[Andet]] og [[uge]]</p>')]);
  assert.deepStrictEqual(net.links('a'), ['Uge', 'Andet']);
});
