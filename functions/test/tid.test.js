import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { tilTid, fraTid, dag, kortDato } from '../src/tid.js';

test('kopien af md.js er ens med originalen', () => {
  const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
  assert.equal(read('../src/md.cjs'), read('../../md.js'));
});

test('dansk tid omregnes både sommer og vinter, og uden klokkeslæt er det kl. 8', () => {
  assert.equal(tilTid('2026-12-24T08:00'), Date.UTC(2026, 11, 24, 7));
  assert.equal(tilTid('2026-07-01T08:30'), Date.UTC(2026, 6, 1, 6, 30));
  assert.equal(tilTid('2026-12-24'), Date.UTC(2026, 11, 24, 7));
  assert.equal(tilTid('2027-01-01 00:15'), Date.UTC(2026, 11, 31, 23, 15));
  for (const s of ['2026-07-01T08:30', '2027-01-01T00:15']) assert.equal(fraTid(tilTid(s)), s);
});

test('tidspunkter, der ikke findes, giver null', () => {
  for (const s of ['', 'i morgen', '2026-02-30', '2026-13-01', '2026-12-24T25:00', '2027-03-28T02:30', '2026-12-24T08:00Z']) assert.equal(tilTid(s), null, s);
});

test('dagen er den danske dag', () => {
  const t = Date.UTC(2026, 11, 22, 23, 30);
  assert.equal(dag(t), '2026-12-23');
  assert.equal(kortDato(t), '23. dec.');
});
