import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeFirestore } from './fake-firestore.js';
import { laesbartLager, OpgaveFejl } from '../src/lager.js';
import { laesNote, retNote, flytNote, soegNoter, tilfoejTilNote } from '../src/noter.js';

const P = (s) => `users/u1/${s}`;
const iso = (t) => new Date(t).toISOString();
function setup(html = '<h1>Rejse</h1><p>Tag <b>pas</b> med</p><ul><li>sok</li><li>sko</li></ul>', ekstra = {}) {
  const db = new FakeFirestore();
  db.put(P('notes/a'), { id: 'a', createdAt: 1, updatedAt: 10, deleted: false, aiEdit: true, html, order: 3, sectionId: 's1', nyt: 7, ...ekstra });
  db.put(P('sections/s1'), { id: 's1', name: 'Ferie', createdAt: 1, updatedAt: 1, deleted: false, order: 1 });
  db.put(P('sections/s2'), { id: 's2', name: 'Arbejde', createdAt: 2, updatedAt: 2, deleted: false, order: 2 });
  const lager = laesbartLager(db, 'u1');
  return { db, lager, a: () => db.read(P('notes/a')), kopier: () => [...db.store].filter(([k, v]) => k.startsWith(P('notes/')) && v.id !== 'a').map(([, v]) => v) };
}
const ret = (lager, args) => retNote(lager, { id: 'a', aendret: iso(10), ...args });

test('laes_note med md viser formateringen, og ret_note bevarer resten', async () => {
  const s = setup();
  const l = await laesNote(s.lager, { id: 'a', format: 'md' });
  assert.equal(l.tekst, '# Rejse\n\nTag **pas** med\n\n- sok\n- sko\n');
  const r = await ret(s.lager, { gammel: '- sok\n', ny: '- *uldsok*\n- hat\n' });
  assert.equal(s.a().html, '<h1>Rejse</h1><p>Tag <b>pas</b> med</p><ul><li><i>uldsok</i></li><li>hat</li><li>sko</li></ul>');
  assert.ok(s.a().updatedAt > 10);
  assert.equal(r.aendret, iso(s.a().updatedAt));
  assert.deepEqual([s.a().order, s.a().sectionId, s.a().nyt], [3, 's1', 7]);
});

test('før dagens første rettelse lægges én kopi i papirkurven, som ligner en almindelig note', async () => {
  const s = setup(undefined, { pinned: true });
  const foer = s.a().html;
  const r = await ret(s.lager, { gammel: 'sok', ny: 'strømpe' });
  await retNote(s.lager, { id: 'a', aendret: r.aendret, gammel: 'sko', ny: 'støvle' });
  assert.equal(s.kopier().length, 1);
  const [k] = s.kopier();
  assert.match(k.id, /^[0-9a-f-]{36}$/);
  assert.match(k.html, /^<h1>Rejse \(før Claudes rettelse \d+\. [a-z]+\.?\)<\/h1>/);
  assert.equal(k.html.replace(/ \(før[^)]*\)/, ''), foer);
  assert.ok(k.trashedAt && !k.deleted && !k.pinned);
  assert.equal(k.sectionId, 's1');
});

test('en kopi, brugeren har gendannet eller slettet permanent, overskrives ikke', async () => {
  const s = setup();
  const r = await ret(s.lager, { gammel: 'sok', ny: 'strømpe' });
  const [k] = s.kopier();
  const gravsten = { ...k, html: '', deleted: true, trashedAt: null };
  s.db.put(P(`notes/${k.id}`), gravsten);
  await retNote(s.lager, { id: 'a', aendret: r.aendret, gammel: 'sko', ny: 'støvle' });
  assert.deepEqual(s.kopier(), [gravsten]);
});

test('ret_note afviser uden at skrive: ændret imens, ikke fundet, fundet flere gange, tom note', async () => {
  const s = setup('<h1>T</h1><p>en og en</p>');
  const foer = s.a();
  for (const [args, m] of [
    [{ aendret: iso(9), gammel: 'T', ny: 'x' }, /ændret, siden/],
    [{ aendret: 'vrøvl', gammel: 'T', ny: 'x' }, /ændret, siden/],
    [{ gammel: 'to', ny: 'x' }, /findes ikke/],
    [{ gammel: 'en', ny: 'x' }, /2 steder/],
    [{ gammel: '', ny: 'x' }, /tekst, der skal erstattes/],
    [{ gammel: 'T', ny: 'T' }, /ens/],
    [{ gammel: '# T\n\nen og en\n', ny: '' }, /tom/],
  ]) await assert.rejects(ret(s.lager, args), (e) => e instanceof OpgaveFejl && m.test(e.message), JSON.stringify(args));
  assert.deepEqual(s.a(), foer);
  assert.equal(s.kopier().length, 0);
});

test('ret_note tager teksten bogstaveligt og finder et hårdt mellemrum', async () => {
  const s = setup('<h1>T</h1><p>pris:&nbsp;10 kr</p>');
  await ret(s.lager, { gammel: 'pris: 10', ny: '$& <script>x</script> $1' });
  assert.equal(s.a().html, '<h1>T</h1><p>$&amp; &lt;script&gt;x&lt;/script&gt; $1 kr</p>');
});

test('noter, som md ikke kan gengive, afvises med henvisning til tilfoej_til_note', async () => {
  for (const html of [
    '<h1>T</h1><p>a<img src="data:,x">b</p>', '<p><a href="https://example.com">a</a></p>', '<p><strong>a</strong></p>',
    '<table><tbody><tr><td colspan="2">a</td></tr></tbody></table>',
  ]) {
    const s = setup(html);
    assert.match((await laesNote(s.lager, { id: 'a', format: 'md' })).bemaerkning, /tilfoej_til_note/);
    await assert.rejects(ret(s.lager, { gammel: 'a', ny: 'x' }), /tilfoej_til_note/, html);
    assert.equal(s.a().html, html);
    assert.equal(s.kopier().length, 0);
  }
  const s = setup('<h1 style="color: red">T</h1>\n<p class="x">a</p>'); // appen fjerner selv udseende
  await ret(s.lager, { gammel: 'a', ny: 'b' });
  assert.equal(s.a().html, '<h1>T</h1><p>b</p>');
});

test('billedet opdages også lige efter en tilføjelse', async () => {
  const s = setup('<h1>T<img src="data:,x"></h1><p>a</p>');
  await tilfoejTilNote(s.lager, { id: 'a', indhold: 'ny linje' });
  await assert.rejects(ret(s.lager, { aendret: iso(s.a().updatedAt), gammel: 'ny linje', ny: 'x' }), /tilfoej_til_note/);
  assert.match(s.a().html, /<img src/);
});

test('frontmatter fra en md-fil kan læses og rettes, og røres ellers ikke', async () => {
  const s = setup('<h1>T</h1>', { frontmatter: '---\ntags: [a]\n---\n' });
  assert.equal((await laesNote(s.lager, { id: 'a', format: 'md' })).tekst, '---\ntags: [a]\n---\n# T\n');
  await ret(s.lager, { gammel: '[a]', ny: '[a, b]' });
  assert.equal(s.a().frontmatter, '---\ntags: [a, b]\n---\n');
  assert.equal(s.a().html, '<h1>T</h1>');
});

test('en rettelse, der gør noten for stor, afvises, og der kommer ingen kopi', async () => {
  const s = setup(`<h1>T</h1><p>${'x'.repeat(1_045_000)}</p>`);
  await assert.rejects(ret(s.lager, { gammel: '# T', ny: `# T${'y'.repeat(9000)}` }), /for stor/);
  assert.equal(s.a().updatedAt, 10);
  assert.equal(s.kopier().length, 0);
});

test('flyt_note: sektion, uden sektion, arkiv og tilbage', async () => {
  const s = setup();
  assert.equal((await flytNote(s.lager, { id: 'a', sektion: 'arbejde' })).sektion, 'Arbejde');
  assert.equal(s.a().sectionId, 's2');
  await flytNote(s.lager, { id: 'a', arkiveret: true });
  assert.ok(s.a().archivedAt);
  assert.equal(s.a().sectionId, 's2');
  const l = await laesNote(s.lager, { id: 'a' });
  assert.equal(l.arkiveret, true);
  await assert.rejects(ret(s.lager, { aendret: l.aendret, gammel: 'sok', ny: 'x' }), /arkiv/);
  await flytNote(s.lager, { id: 'a', arkiveret: false, sektion: 'Uden sektion' });
  assert.deepEqual([s.a().archivedAt, s.a().sectionId], [null, null]);
  const t = s.a().updatedAt;
  await flytNote(s.lager, { id: 'a', arkiveret: false });
  assert.equal(s.a().updatedAt, t, 'intet at ændre, intet skrevet');
  await assert.rejects(flytNote(s.lager, { id: 'a', sektion: 'Hobby' }), /Ferie, Arbejde/);
  await assert.rejects(flytNote(s.lager, { id: 'a' }), OpgaveFejl);
  s.db.put(P('sections/s3'), { id: 's3', name: 'Ferie', createdAt: 3, updatedAt: 3, deleted: false });
  await assert.rejects(flytNote(s.lager, { id: 'a', sektion: 'Ferie' }), /s1.*s3/);
  assert.equal((await flytNote(s.lager, { id: 'a', sektion: 's3' })).sektion, 'Ferie');
});

test('soeg_noter: alle ord skal findes, arkivet kun efter ønske, papirkurven aldrig', async () => {
  const s = setup();
  const put = (id, html, f) => s.db.put(P(`notes/${id}`), { id, createdAt: 1, updatedAt: 20, deleted: false, html, ...f });
  put('b', `<h1>Ark</h1><p>${'fyld '.repeat(80)} PAS og sok</p>`, { archivedAt: 5 });
  put('c', '<p>pas sok</p>', { trashedAt: 5 });
  const r = await soegNoter(s.lager, { ord: 'Sok  PAS' });
  assert.deepEqual(r.noter.map((n) => [n.id, n.titel, n.sektion]), [['a', 'Rejse', 'Ferie']]);
  const med = await soegNoter(s.lager, { ord: 'pas', arkiverede: true });
  assert.deepEqual(med.noter.map((n) => [n.id, n.arkiveret]), [['b', true], ['a', undefined]]);
  assert.match(med.noter[0].uddrag, /PAS og sok/);
  assert.ok(med.noter[0].uddrag.length < 250);
  assert.equal((await soegNoter(s.lager, { ord: 'h1' })).i_alt, 0, 'tags er ikke tekst');
  await assert.rejects(soegNoter(s.lager, { ord: '  ' }), OpgaveFejl);
});
