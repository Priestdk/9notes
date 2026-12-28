import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FakeFirestore } from './fake-firestore.js';
import { laesbartLager, OpgaveFejl } from '../src/lager.js';
import { opretNote, retNote, visLinks } from '../src/noter.js';

const P = (s) => `users/u1/${s}`;
function setup() {
  const db = new FakeFirestore();
  const n = (id, html, x = {}) => db.put(P(`notes/${id}`), { id, createdAt: 1, updatedAt: 10, deleted: false, aiEdit: true, html, ...x });
  n('mad', '<h1>Mad</h1><p>Se [[Uge]], [[Findes ikke]] og [[uge|ugen]]</p>');
  n('uge', '<h1>Uge</h1><p>Mandag: [[Mad]]</p>');
  n('gl', '<h1>Gammel</h1><p>[[Mad#Ris]]</p>', { archivedAt: 5 });
  n('vaek', '<h1>Væk</h1><p>[[Mad]]</p>', { trashedAt: 5 });
  db.put(P('sections/s1'), { id: 's1', name: 'Om mig', createdAt: 1, updatedAt: 1, deleted: false, aiEdit: true });
  return { db, lager: laesbartLager(db, 'u1') };
}
const iso = (t) => new Date(t).toISOString();

test('net.cjs er en kopi af net.js', () => {
  const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
  assert.equal(read('../src/net.cjs'), read('../../net.js'));
});

test('vis_links viser links begge veje, uden papirkurven', async () => {
  const { lager } = setup();
  assert.deepEqual(await visLinks(lager, { id: 'mad' }), {
    id: 'mad', titel: 'Mad',
    linker_til: [{ link: 'Uge', noter: [{ id: 'uge', titel: 'Uge' }] }, { link: 'Findes ikke', noter: [] }],
    naevnt_i: [
      { id: 'uge', titel: 'Uge', tekst: 'Mandag: [[Mad]]' },
      { id: 'gl', titel: 'Gammel', tekst: '[[Mad#Ris]]', arkiveret: true },
    ],
  });
  await assert.rejects(visLinks(lager, { id: 'vaek' }), OpgaveFejl);
  await assert.rejects(visLinks(lager, { id: 'a/b' }), OpgaveFejl);
});

test('ret_note fortæller, når links til den gamle titel ikke længere passer', async () => {
  const { lager, db } = setup();
  const r = await retNote(lager, { id: 'mad', aendret: iso(10), gammel: '# Mad', ny: '# Kost' });
  assert.match(r.bemaerkning, /2 noter linker stadig til "Mad"/);
  assert.equal(db.read(P('notes/uge')).html, '<h1>Uge</h1><p>Mandag: [[Mad]]</p>');
});

test('ret_note siger intet om links, når titlen er den samme, ingen linker, eller en anden note har titlen', async () => {
  const { lager, db } = setup();
  assert.equal((await retNote(lager, { id: 'mad', aendret: iso(10), gammel: 'Se', ny: 'Læs' })).bemaerkning, undefined);
  assert.equal((await retNote(lager, { id: 'gl', aendret: iso(10), gammel: 'x', ny: 'y' }).catch((e) => e)) instanceof OpgaveFejl, true);
  db.put(P('notes/mad2'), { id: 'mad2', aiEdit: true, createdAt: 1, updatedAt: 10, deleted: false, aiEdit: true, html: '<h1>mad</h1>' });
  const m = db.read(P('notes/mad'));
  assert.equal((await retNote(lager, { id: 'mad', aendret: iso(m.updatedAt), gammel: '# Mad', ny: '# Kost' })).bemaerkning, undefined);
});

test('opret_note kan lægge noten i en sektion', async () => {
  const { lager, db } = setup();
  const r = await opretNote(lager, { titel: 'Vaner', indhold: 'Løber [[Uge]]', sektion: 'om MIG' });
  assert.equal(r.sektion, 'Om mig');
  assert.equal(db.read(P(`notes/${r.id}`)).sectionId, 's1');
  await assert.rejects(opretNote(lager, { indhold: 'x', sektion: 'Findes ikke' }), /Sektionerne hedder: Om mig/);
  const uden = await opretNote(lager, { indhold: 'x' });
  assert.ok(!('sectionId' in db.read(P(`notes/${uden.id}`))) && !('sektion' in uden));
});
