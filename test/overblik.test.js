// Alle data er opdigtede.
const test = require('node:test');
const assert = require('node:assert/strict');
const O = require('../overblik.js');
const Md = require('../md.js');
const html = (md) => Md.fileToNote(md).html;
const DAY = html(`# Briefing

**Mandag d. 4. maj 2026**, opdateret kl. 7.17

## Vigtigst i dag

- Vand & <planter>

## I dag

Ingen aftaler

## På vej

- Ons 6/5 kl. 12-15: frokost hos [[Venner|Ida]]
- Tor 7/5: tandlæge
- Husk: gave

## Tomt

## Virker ikke

Kalenderen svarer ikke
`);

test('hver overskrift bliver et kort, tomme udelades, og Virker ikke står først', () => {
  const o = O.parse(DAY);
  assert.deepEqual([o.date, o.meta], ['Mandag d. 4. maj 2026', 'opdateret kl. 7.17']);
  assert.deepEqual(o.cards.map((c) => [c.title, c.urgent, c.first, c.wide, c.short]), [
    ['Virker ikke', true, false, false, true], ['Vigtigst i dag', false, true, true, true],
    ['I dag', false, false, false, true], ['På vej', false, false, true, false]]);
  assert.deepEqual(o.cards[1].rows, [{ kind: 'li', when: '', parts: [{ text: 'Vand & <planter>' }] }]);
});

test('tid og links findes i linjerne', () => {
  const rows = O.parse(DAY).cards[3].rows;
  assert.deepEqual(rows[0], { kind: 'li', when: 'Ons 6/5 kl. 12-15', parts: [{ text: 'frokost hos ' }, { text: 'Ida', target: 'Venner' }] });
  assert.equal(rows[1].when, 'Tor 7/5');
  assert.deepEqual([rows[2].when, rows[2].parts], ['', [{ text: 'Husk: gave' }]]);
});

test('en note uden dato, overskrifter eller indhold giver ingen fejl', () => {
  assert.deepEqual(O.parse(''), { date: '', meta: '', cards: [] });
  assert.deepEqual(O.parse('<h1>Briefing</h1>').cards, []);
  const o = O.parse('<h1>Briefing</h1><p>Hej</p><ul><li><p>En</p><ul><li>To</li></ul></li></ul>');
  assert.equal(o.date, 'Hej');
  assert.deepEqual(o.cards.map((c) => [c.title, c.rows.map((r) => r.kind + r.parts[0].text)]), [['', ['liEn', 'liTo']]]);
});

test('noten findes på titlen; arkiv og papirkurv tæller ikke, og den nyeste gælder', () => {
  const n = (id, title, x = {}) => ({ id, html: `<h1>${title}</h1>`, updatedAt: 1, ...x });
  const all = [n('a', 'briefing'), n('b', 'Briefing', { updatedAt: 3 }), n('c', 'Briefing', { updatedAt: 9, trashedAt: 9 }), n('d', 'Briefing', { updatedAt: 9, archivedAt: 9 }), n('e', 'Briefing 2', { updatedAt: 9 })];
  assert.equal(O.find(all, Md.title).id, 'b');
  assert.equal(O.find(all.slice(2), Md.title), null);
});

test('datoen i teksten afgør, om briefingen er fra i dag', () => {
  const now = new Date(2026, 4, 4, 9);
  assert.equal(O.isToday('Mandag d. 4. maj 2026', 0, now), true);
  assert.equal(O.isToday('Søndag d. 3. maj 2026', now.getTime(), now), false);
  assert.equal(O.isToday('', now.getTime(), now), true);
  assert.equal(O.isToday('', now.getTime() - 864e5, now), false);
});

test('mærket skifter med indholdet', () => {
  assert.equal(O.mark(DAY), O.mark(DAY));
  assert.notEqual(O.mark(DAY), O.mark(DAY.replace('7.17', '7.18')));
});

const TODO = html(`# Briefing

**Mandag d. 4. maj 2026**, opdateret kl. 07.15

## Vigtigst i dag

- [[opgave:a1|Vand planterne]] i drivhuset
- Ring til Bo

## På vej

- Tor 7/5 kl. 8: [[opgave:b2|Bestil brænde]]

## Husk

- Løb en tur & stræk ud
- [[opgave:c3|Køb frø]]
- Se [[Pakkeliste]]
`);
const texts = (o) => o.cards.map((c) => [c.title, ...c.rows.map((r) => r.parts.map((p) => p.text).join(''))]);

test('en linje med et link til en opgave får opgavens id', () => {
  const [now, soon, keep] = O.parse(TODO).cards;
  assert.deepEqual(now.rows.map((r) => r.task), ['a1', undefined]);
  assert.deepEqual(soon.rows, [{ kind: 'li', when: 'Tor 7/5 kl. 8', parts: [{ text: 'Bestil brænde', target: 'opgave:b2' }], task: 'b2' }]);
  assert.deepEqual(keep.rows.map((r) => [r.task, !!r.cut]), [[undefined, true], ['c3', false], [undefined, true]]);
  assert.equal(O.taskId('Opgave: a1 '), 'a1');
  assert.equal(O.taskId('Opgaver'), null);
});

test('skjulte opgaver er væk, og et tomt kort udelades', () => {
  assert.deepEqual(texts(O.parse(TODO, (id) => id !== 'c3')),
    [['Vigtigst i dag', 'Ring til Bo'], ['Husk', 'Løb en tur & stræk ud', 'Køb frø', 'Se Pakkeliste']]);
  assert.equal(O.parse(TODO, (id) => id === 'a1').cards[0].wide, true);
});

test('en linje under Husk kan fjernes, og resten af noten er tegn for tegn den samme', () => {
  const row = O.parse(TODO).cards[2].rows[0];
  const after = O.remove(TODO, row.cut);
  assert.equal(after, TODO.replace('<li>Løb en tur &amp; stræk ud</li>', ''));
  assert.equal(O.mark(after), O.mark(TODO), 'er ikke en ny briefing');
  const one = '<h1>Briefing</h1><h2>Husk</h2><ul><li><p>En</p></li></ul><h2>Mail</h2><p>Tom</p>';
  const gone = O.remove(one, O.parse(one).cards[0].rows[0].cut);
  assert.equal(gone, '<h1>Briefing</h1><h2>Husk</h2><h2>Mail</h2><p>Tom</p>');
  assert.equal(O.mark(gone), O.mark(one));
});

test('et punkt med underpunkter kan ikke fjernes, men det kan underpunkterne', () => {
  const o = O.parse('<h1>Briefing</h1><h2>Husk</h2><ul><li>En<ul><li>To</li></ul></li></ul><p>Tre</p>');
  assert.deepEqual(o.cards[0].rows.map((r) => !!r.cut), [false, true, false]);
});

test('briefingens tidspunkt læses i teksten', () => {
  const at = (date, meta) => O.writtenAt(date, meta, 7);
  assert.equal(at('Mandag d. 4. maj 2026', 'opdateret kl. 07.15'), new Date(2026, 4, 4, 7, 15).getTime());
  assert.equal(at('Mandag d. 4. maj 2026', 'opdateret kl. 7:05'), new Date(2026, 4, 4, 7, 5).getTime());
  assert.equal(at('Mandag d. 4. maj 2026', ''), 7);
  assert.equal(at('', 'opdateret kl. 07.15'), 7);
});
