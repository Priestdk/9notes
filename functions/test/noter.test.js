import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { FakeFirestore } from './fake-firestore.js';
import { laesbartLager, MAKS_NOTE_BYTES } from '../src/lager.js';
import { opretNote, visNoter, laesNote, tilfoejTilNote, tekstTilHtml, htmlTilLinjer } from '../src/noter.js';
import { OpgaveFejl } from '../src/opgaver.js';

const UID = 'u1';
const N = (id) => `users/${UID}/notes/${id}`;

// newRecord fra appens egen kode, så testen fanger det, hvis en post ændrer form.
function newRecord() {
  const src = readFileSync(new URL('../../app.js', import.meta.url), 'utf8');
  const fn = src.match(/function newRecord\(fields\) \{[\s\S]*?\n\}/)[0];
  const ctx = { crypto: globalThis.crypto };
  vm.runInNewContext(`${fn}\nthis.newRecord = newRecord;`, ctx);
  return ctx.newRecord;
}

test('ny note har præcis de felter, appen selv giver en note', async () => {
  const db = new FakeFirestore();
  const before = Date.now();
  const r = await opretNote(laesbartLager(db, UID), { titel: ' Indkøb ', indhold: 'mælk\n\n- brød\n* ost\nslut' });
  const note = db.read(N(r.id));
  assert.deepEqual(Object.keys(note).sort(), Object.keys(newRecord()({ html: '', by: 'user', aiEdit: false })).sort());
  assert.equal(note.html, '<h1>Indkøb</h1><p>mælk</p><ul><li>brød</li><li>ost</li></ul><p>slut</p>');
  assert.equal(note.deleted, false);
  assert.deepEqual([note.by, note.aiEdit], ['ai', true]);
  assert.ok(note.createdAt >= before && note.updatedAt === note.createdAt);
  assert.equal(r.titel, 'Indkøb');
  assert.match(note.id, /^[0-9a-f-]{36}$/);
});

test('uden titel er første linje titlen; HTML i teksten bliver ikke til tags', async () => {
  const db = new FakeFirestore();
  const r = await opretNote(laesbartLager(db, UID), { indhold: 'Idé: <b>fed</b> & mere\nlinje 2' });
  assert.equal(db.read(N(r.id)).html, '<p>Idé: &lt;b&gt;fed&lt;/b&gt; &amp; mere</p><p>linje 2</p>');
  assert.equal(r.titel, 'Idé: <b>fed</b> & mere');
  await assert.rejects(opretNote(laesbartLager(db, UID), { titel: 'kun titel', indhold: '\n  \n' }), OpgaveFejl);
});

test('vis_noter: nyeste først, kun levende og ikke-arkiverede noter, med uddrag og antal', async () => {
  const db = new FakeFirestore();
  db.put(N('a'), { id: 'a', createdAt: 1, updatedAt: 10, deleted: false, html: '<h1>Gammel</h1><p>x</p>' });
  db.put(N('b'), { id: 'b', createdAt: 2, updatedAt: 20, deleted: false, html: '<ul><li>Liste<ul><li>under</li></ul></li></ul>', pinned: true });
  db.put(N('c'), { id: 'c', createdAt: 3, updatedAt: 30, deleted: false, html: '<p>Slettet</p>', trashedAt: 30 });
  db.put(N('d'), { id: 'd', createdAt: 4, updatedAt: 40, deleted: true });
  db.put(N('e'), { id: 'e', createdAt: 5, updatedAt: 5, order: 50, deleted: false, html: `<p>Lang</p><p>${'ord '.repeat(100)}</p>` });
  db.put(N('f'), { id: 'f', createdAt: 6, updatedAt: 60, deleted: false, html: '<p>Arkiveret</p>', archivedAt: 60 });
  db.put(`users/andre/notes/z`, { id: 'z', createdAt: 1, updatedAt: 99, deleted: false, html: '<p>Fremmed</p>' });

  const r = await visNoter(laesbartLager(db, UID));
  assert.deepEqual(r.noter.map((n) => n.id), ['e', 'b', 'a']);
  assert.equal(r.i_alt, 3);
  assert.equal(r.noter[0].uddrag.length, 160);
  assert.deepEqual(r.noter[1], { id: 'b', titel: 'Liste', uddrag: 'under', aendret: new Date(20).toISOString(), fastgjort: true });
  assert.equal((await visNoter(laesbartLager(db, UID), { antal: 1 })).noter.length, 1);
});

test('tekst og HTML omsættes som i editoren', () => {
  assert.equal(tekstTilHtml('a\r\nb'), '<p>a</p><p>b</p>');
  assert.equal(tekstTilHtml(''), '');
  assert.deepEqual(htmlTilLinjer('<h1>T</h1><table><tbody><tr><td>a</td><td>b</td></tr></tbody></table>&nbsp;'), ['T', 'a b']);
});

test('htmlTilLinjer kan bevare punkter som linjer med "- "', () => {
  const html = '<h1>T</h1><p>a</p><ul><li>Liste<ul><li>under</li></ul></li></ul><ol><li>nr</li></ol>';
  assert.deepEqual(htmlTilLinjer(html), ['T', 'a', 'Liste', 'under', 'nr']); // uændret uden valg
  assert.deepEqual(htmlTilLinjer(html, { punkter: true }), ['T', 'a', '- Liste', '- under', '- nr']);
});

// En note med formatering, en tabel og et billede, som broen ikke må røre.
const RIG = '<h1>Møde</h1><p><b>Fed</b> og <i>kursiv</i></p>'
  + '<table><tbody><tr><td>a</td><td>b</td></tr></tbody></table><p><img src="data:image/png;base64,AAAA" alt="x"></p>';
const note = (id, html, ekstra = {}) => ({ id, createdAt: 1, updatedAt: 10, deleted: false, aiEdit: true, html, ...ekstra });

test('laes_note: id, titel og hele teksten med punkter', async () => {
  const db = new FakeFirestore();
  db.put(N('a'), note('a', '<h1>Indkøb</h1><p>Husk:</p><ul><li>mælk</li><li>brød</li></ul>'));
  assert.deepEqual(await laesNote(laesbartLager(db, UID), { id: 'a' }), {
    id: 'a', titel: 'Indkøb', tekst: 'Indkøb\nHusk:\n- mælk\n- brød', aendret: new Date(10).toISOString(),
  });
});

test('laes_note: fejl for ukendt, slettet og ugyldigt id', async () => {
  const db = new FakeFirestore();
  db.put(N('ark'), note('ark', '<p>x</p>', { archivedAt: 5 }));
  db.put(N('kurv'), note('kurv', '<p>x</p>', { trashedAt: 5 }));
  db.put(N('slet'), note('slet', '<p>x</p>', { deleted: true }));
  db.put('users/andre/notes/fremmed', note('fremmed', '<p>x</p>'));
  for (const id of ['findes-ikke', 'kurv', 'slet', 'fremmed', '../tasks/x', '']) {
    await assert.rejects(laesNote(laesbartLager(db, UID), { id }), OpgaveFejl, id);
  }
});

test('tilfoej_til_note: top er lige under titlen, og den gamle html bevares', async () => {
  const db = new FakeFirestore();
  db.put(N('a'), note('a', RIG, { order: 7, pinned: true }));
  const before = Date.now();
  const r = await tilfoejTilNote(laesbartLager(db, UID), { id: 'a', indhold: 'Ny linje\n- punkt' });
  const efter = db.read(N('a'));
  const tilfoejet = '<p>Ny linje</p><ul><li>punkt</li></ul>';
  assert.equal(efter.html, `<h1>Møde</h1>${tilfoejet}${RIG.slice('<h1>Møde</h1>'.length)}`);
  assert.equal(efter.html.replace(tilfoejet, ''), RIG);
  assert.ok(efter.updatedAt >= before);
  // Kun html og updatedAt skrives, og det sker i én transaktion.
  assert.deepEqual(db.transactions, [[[N('a'), ['html', 'updatedAt']]]]);
  assert.deepEqual({ ...efter, html: RIG, updatedAt: 10 }, note('a', RIG, { order: 7, pinned: true }));
  assert.deepEqual(r, { tilfoejet: true, id: 'a', titel: 'Møde', placering: 'top', aendret: new Date(efter.updatedAt).toISOString() });
});

test('tilfoej_til_note: bund lægger indholdet sidst', async () => {
  const db = new FakeFirestore();
  db.put(N('a'), note('a', RIG));
  await tilfoejTilNote(laesbartLager(db, UID), { id: 'a', indhold: 'Sidst', placering: 'bund' });
  assert.equal(db.read(N('a')).html, `${RIG}<p>Sidst</p>`);
});

test('tilfoej_til_note: titlen er første linje med tekst, uanset hvilket element den står i', async () => {
  const cases = [
    ['<p><br></p><p>Titel</p><p>x</p>', '<p><br></p><p>Titel</p><p>NY</p><p>x</p>'],
    ['<div><b>Titel</b></div><p>x</p>', '<div><b>Titel</b></div><p>NY</p><p>x</p>'],
    ['<ul><li>Titel</li><li>y</li></ul>', '<ul><li>Titel</li><li>y</li></ul><p>NY</p>'],
    ['<table><tbody><tr><td>T</td></tr></tbody></table><p>x</p>', '<table><tbody><tr><td>T</td></tr></tbody></table><p>NY</p><p>x</p>'],
    ['Titel<br>x', 'Titel<br><p>NY</p>x'],
    ['<!-- k --><h2 class="a>b">Titel</h2>', '<!-- k --><h2 class="a>b">Titel</h2><p>NY</p>'],
    ['', '<p>NY</p>'],
  ];
  for (const [html, forventet] of cases) {
    const db = new FakeFirestore();
    db.put(N('a'), note('a', html));
    await tilfoejTilNote(laesbartLager(db, UID), { id: 'a', indhold: 'NY' });
    assert.equal(db.read(N('a')).html, forventet, html);
  }
});

test('tilfoej_til_note: fejl for ukendt, arkiveret og slettet note, tomt indhold og forkert placering', async () => {
  const db = new FakeFirestore();
  db.put(N('ark'), note('ark', '<p>x</p>', { archivedAt: 5 }));
  db.put(N('kurv'), note('kurv', '<p>x</p>', { trashedAt: 5 }));
  db.put(N('slet'), note('slet', '<p>x</p>', { deleted: true }));
  db.put(N('ok'), note('ok', '<p>x</p>'));
  for (const id of ['findes-ikke', 'ark', 'kurv', 'slet', 'a/b']) {
    await assert.rejects(tilfoejTilNote(laesbartLager(db, UID), { id, indhold: 'x' }), OpgaveFejl, id);
  }
  await assert.rejects(tilfoejTilNote(laesbartLager(db, UID), { id: 'ok', indhold: ' \n ' }), OpgaveFejl);
  await assert.rejects(tilfoejTilNote(laesbartLager(db, UID), { id: 'ok', indhold: 'x', placering: 'midt' }), OpgaveFejl);
  assert.equal(db.read(N('ok')).html, '<p>x</p>');
  assert.equal(db.read(N('ark')).html, '<p>x</p>');
});

test('tilfoej_til_note: en note, der bliver større end 1 MiB, afvises uændret', async () => {
  assert.equal(MAKS_NOTE_BYTES, 1024 * 1024);
  const db = new FakeFirestore();
  const stor = `<h1>Stor</h1><p>${'æ'.repeat(520000)}</p>`; // ca. 1.040.000 byte i UTF-8
  db.put(N('a'), note('a', stor));
  await assert.rejects(tilfoejTilNote(laesbartLager(db, UID), { id: 'a', indhold: 'x'.repeat(10000) }), (e) =>
    e instanceof OpgaveFejl && /for stor/.test(e.message) && /1\.024 KiB/.test(e.message));
  assert.equal(db.read(N('a')).html, stor);
  assert.deepEqual(db.transactions, []); // intet skrevet
  // Lidt mindre går fint.
  await tilfoejTilNote(laesbartLager(db, UID), { id: 'a', indhold: 'x'.repeat(1000) });
});
