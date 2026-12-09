import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { FakeFirestore } from './fake-firestore.js';
import { opretNote, visNoter, tekstTilHtml, htmlTilLinjer } from '../src/noter.js';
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
  const r = await opretNote(db, UID, { titel: ' Indkøb ', indhold: 'mælk\n\n- brød\n* ost\nslut' });
  const note = db.read(N(r.id));
  assert.deepEqual(Object.keys(note).sort(), Object.keys(newRecord()({ html: '' })).sort());
  assert.equal(note.html, '<h1>Indkøb</h1><p>mælk</p><ul><li>brød</li><li>ost</li></ul><p>slut</p>');
  assert.equal(note.deleted, false);
  assert.ok(note.createdAt >= before && note.updatedAt === note.createdAt);
  assert.equal(r.titel, 'Indkøb');
  assert.match(note.id, /^[0-9a-f-]{36}$/);
});

test('uden titel er første linje titlen; HTML i teksten bliver ikke til tags', async () => {
  const db = new FakeFirestore();
  const r = await opretNote(db, UID, { indhold: 'Idé: <b>fed</b> & mere\nlinje 2' });
  assert.equal(db.read(N(r.id)).html, '<p>Idé: &lt;b&gt;fed&lt;/b&gt; &amp; mere</p><p>linje 2</p>');
  assert.equal(r.titel, 'Idé: <b>fed</b> & mere');
  await assert.rejects(opretNote(db, UID, { titel: 'kun titel', indhold: '\n  \n' }), OpgaveFejl);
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

  const r = await visNoter(db, UID);
  assert.deepEqual(r.noter.map((n) => n.id), ['e', 'b', 'a']);
  assert.equal(r.i_alt, 3);
  assert.equal(r.noter[0].uddrag.length, 160);
  assert.deepEqual(r.noter[1], { id: 'b', titel: 'Liste', uddrag: 'under', aendret: new Date(20).toISOString(), fastgjort: true });
  assert.equal((await visNoter(db, UID, { antal: 1 })).noter.length, 1);
});

test('tekst og HTML omsættes som i editoren', () => {
  assert.equal(tekstTilHtml('a\r\nb'), '<p>a</p><p>b</p>');
  assert.equal(tekstTilHtml(''), '');
  assert.deepEqual(htmlTilLinjer('<h1>T</h1><table><tbody><tr><td>a</td><td>b</td></tr></tbody></table>&nbsp;'), ['T', 'a b']);
});
