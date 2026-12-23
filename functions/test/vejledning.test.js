import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FakeFirestore } from './fake-firestore.js';
import { laesbartLager, OpgaveFejl } from '../src/lager.js';
import { opretNote, retNote, tilfoejTilNote, flytNote } from '../src/noter.js';
import { laegIPapirkurv, gendan } from '../src/papirkurv.js';
import { visVejledning } from '../src/vejledning.js';

const P = (s) => `users/u1/${s}`;
const iso = (t) => new Date(t).toISOString();
const n = (db, id, html, x = {}) => db.put(P(`notes/${id}`), { id, createdAt: 1, updatedAt: 10, deleted: false, html, ...x });
function setup() {
  const db = new FakeFirestore();
  n(db, 'v', '<h1>Vejledning til AI</h1><p>Søg <b>først</b>.</p>');
  n(db, 'a', '<h1>Andet</h1><p>tekst</p>');
  return { db, lager: laesbartLager(db, 'u1') };
}

test('vejledning.cjs er en kopi af vejledning.js', () => {
  const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
  assert.equal(read('../src/vejledning.cjs'), read('../../vejledning.js'));
});

test('vis_vejledning giver reglerne, og siger til, når der ikke er nogen eller er flere', async () => {
  const { db, lager } = setup();
  assert.deepEqual(await visVejledning(lager), { findes: true, id: 'v', titel: 'Vejledning til AI', regler: '# Vejledning til AI\n\nSøg **først**.\n', aendret: iso(10) });
  n(db, 'v2', '<h1>Guide for AI</h1>');
  const flere = await visVejledning(lager);
  assert.equal(flere.findes, false);
  assert.match(flere.besked, /2 noter/);
  n(db, 'v2', '<h1>Guide for AI</h1>', { trashedAt: 1 });
  n(db, 'v', '<h1>Vejledning til AI</h1>', { archivedAt: 1 });
  assert.equal((await visVejledning(lager)).findes, false);
});

test('vejledningen kan kun ændres, når brugeren har bedt om det', async () => {
  const { db, lager } = setup();
  const foer = JSON.stringify(db.read(P('notes/v')));
  const afvist = (p) => assert.rejects(p, (e) => e instanceof OpgaveFejl && /vejledning_aftalt/.test(e.message));
  const ret = { id: 'v', aendret: iso(10), gammel: 'Søg', ny: 'Led' };
  await afvist(retNote(lager, ret));
  await afvist(tilfoejTilNote(lager, { id: 'v', indhold: 'x' }));
  await afvist(flytNote(lager, { id: 'v', arkiveret: true }));
  await afvist(laegIPapirkurv(lager, { type: 'note', id: 'v' }));
  // En note mere med titlen ville sætte reglerne ud af kraft.
  await afvist(opretNote(lager, { titel: 'Guide for AI', indhold: 'x' }));
  await afvist(opretNote(lager, { indhold: 'vejledning til ai\nx' }));
  await afvist(retNote(lager, { id: 'a', aendret: iso(10), gammel: '# Andet', ny: '# Vejledning til AI' }));
  await afvist(tilfoejTilNote(setupTom(db), { id: 'tom', indhold: 'Vejledning til AI' }));
  n(db, 'g', '<h1>Guide for AI</h1>', { trashedAt: 1 });
  await afvist(gendan(lager, { type: 'note', id: 'g' }));
  assert.equal(JSON.stringify(db.read(P('notes/v'))), foer);
  assert.equal(db.read(P('notes/a')).html, '<h1>Andet</h1><p>tekst</p>');

  assert.equal((await retNote(lager, { ...ret, vejledning_aftalt: true })).rettet, true);
  assert.match(db.read(P('notes/v')).html, /Led/);
  assert.equal((await laegIPapirkurv(lager, { type: 'note', id: 'v', vejledning_aftalt: true })).i_papirkurv, true);
});
function setupTom(db) { n(db, 'tom', '<p><br></p>'); return laesbartLager(db, 'u1'); }

test('andre noter, opgaver og sletning virker uden vejledning_aftalt', async () => {
  const { db, lager } = setup();
  db.put(P('tasks/t'), { id: 't', text: 'Vejledning til AI', createdAt: 1, updatedAt: 1, deleted: false });
  assert.equal((await laegIPapirkurv(lager, { type: 'opgave', id: 't' })).i_papirkurv, true);
  assert.equal((await tilfoejTilNote(lager, { id: 'a', indhold: 'Vejledning til AI' })).tilfoejet, true);
  assert.equal((await flytNote(lager, { id: 'a', arkiveret: true })).flyttet, true);
});
