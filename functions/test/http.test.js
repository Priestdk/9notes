/* Rigtig MCP-klient mod HTTP-handleren, monteret i Express som i Cloud Functions. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import express from 'express';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createHandler, keysFromRequest } from '../src/server.js';
import { FakeFirestore } from './fake-firestore.js';

const KEY = randomBytes(32).toString('hex');
const UID = 'u1';
const db = new FakeFirestore();
db.put(`users/${UID}/lists/b`, { id: 'b', name: 'Opgaver', createdAt: 1, updatedAt: 1, deleted: false });
db.put(`users/andre/lists/x`, { id: 'x', name: 'Opgaver', createdAt: 1, updatedAt: 1, deleted: false });

let server;
let base;

before(async () => {
  const app = express();
  app.use(express.json());
  app.use(createHandler({ db: () => db, uid: () => UID, key: () => KEY }));
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

async function connect(path, headers = {}) {
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(base + path), { requestInit: { headers } }));
  return client;
}
const json = (result) => JSON.parse(result.content[0].text);

const initialize = (path, headers = {}) => fetch(base + path, {
  method: 'POST',
  headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'curl', version: '1' } } }),
});

test('nøgle i adressen: opret, og vis', async () => {
  const client = await connect(`/${KEY}/mcp`);
  const tools = (await client.listTools()).tools;
  assert.deepEqual(tools.map((t) => t.name).sort(), ['flyt_note', 'flyt_opgave', 'gendan', 'laeg_i_papirkurv', 'laes_note', 'omdoeb_sektion', 'opret_liste', 'opret_note', 'opret_opgave', 'opret_sektion', 'ret_note', 'saet_ai_links', 'slet_opgave', 'soeg_noter', 'tilfoej_til_note', 'vis_links', 'vis_noter', 'vis_opgaver', 'vis_papirkurv', 'vis_sektioner', 'vis_vejledning']);
  assert.deepEqual(tools.find((t) => t.name === 'opret_opgave').inputSchema.required, ['tekst']);
  assert.match(client.getInstructions(), /9Notes/);

  const oprettet = await client.callTool({ name: 'opret_opgave', arguments: { tekst: 'Ring til revisoren fredag' } });
  assert.ok(!oprettet.isError);
  const { id, liste } = json(oprettet);
  assert.equal(liste, 'Opgaver');
  assert.equal(db.read(`users/${UID}/tasks/${id}`).text, 'Ring til revisoren fredag');
  assert.equal(db.read(`users/andre/tasks/${id}`), undefined); // kun den rigtige bruger

  const vist = json(await client.callTool({ name: 'vis_opgaver', arguments: {} }));
  assert.deepEqual(vist.lister[0].opgaver.map((o) => [o.id, o.tekst]), [[id, 'Ring til revisoren fredag']]);

  // AI må oprette, flytte og slette opgaver, men aldrig rette dem: de gamle værktøjer findes ikke.
  for (const name of ['marker_faerdig', 'ret_opgave', 'omdoeb']) {
    const r = await client.callTool({ name, arguments: { id } }).catch(() => ({ isError: true }));
    assert.equal(r.isError, true, name);
  }

  const fejl = await client.callTool({ name: 'opret_opgave', arguments: { tekst: 'x', liste: 'Findes ikke' } });
  assert.equal(fejl.isError, true);
  assert.match(fejl.content[0].text, /Listerne hedder: Opgaver/);
  await client.close();
});

test('noter: opret og vis gennem MCP', async () => {
  const client = await connect(`/${KEY}/mcp`);
  const tools = (await client.listTools()).tools;
  assert.deepEqual(tools.find((t) => t.name === 'opret_note').inputSchema.required, ['indhold']);
  assert.equal(tools.find((t) => t.name === 'opret_note').inputSchema.properties.indhold.maxLength, 20000);
  assert.match(client.getInstructions(), /Noter er/);

  const r = await client.callTool({ name: 'opret_note', arguments: { titel: 'Møde', indhold: 'Aftalt:\n- budget' } });
  assert.ok(!r.isError);
  const { id, titel } = json(r);
  assert.equal(titel, 'Møde');
  assert.equal(db.read(`users/${UID}/notes/${id}`).html, '<h1>Møde</h1><p>Aftalt:</p><ul><li>budget</li></ul>');
  assert.equal(db.read(`users/andre/notes/${id}`), undefined);

  const vist = json(await client.callTool({ name: 'vis_noter', arguments: {} }));
  assert.equal(vist.noter[0].id, id);
  assert.equal(vist.noter[0].uddrag, 'Aftalt: budget');

  const tom = await client.callTool({ name: 'opret_note', arguments: { indhold: '   ' } });
  assert.equal(tom.isError, true);
  await client.close();
});

test('noter: læs og tilføj gennem MCP', async () => {
  const client = await connect(`/${KEY}/mcp`);
  const tools = (await client.listTools()).tools;
  const tilfoej = tools.find((t) => t.name === 'tilfoej_til_note');
  assert.deepEqual(tilfoej.inputSchema.required.sort(), ['id', 'indhold']);
  assert.deepEqual(tilfoej.inputSchema.properties.placering.enum, ['top', 'bund']);
  assert.equal(tilfoej.annotations.destructiveHint, false);
  assert.equal(tools.find((t) => t.name === 'laes_note').annotations.readOnlyHint, true);
  assert.match(client.getInstructions(), /tilfoej_til_note/);

  const { id } = json(await client.callTool({ name: 'opret_note', arguments: { titel: 'Log', indhold: 'første' } }));
  assert.ok(!(await client.callTool({ name: 'tilfoej_til_note', arguments: { id, indhold: '- ny' } })).isError);
  assert.ok(!(await client.callTool({ name: 'tilfoej_til_note', arguments: { id, indhold: 'sidst', placering: 'bund' } })).isError);
  assert.equal(db.read(`users/${UID}/notes/${id}`).html, '<h1>Log</h1><ul><li>ny</li></ul><p>første</p><p>sidst</p>');

  const laest = json(await client.callTool({ name: 'laes_note', arguments: { id } }));
  assert.equal(laest.tekst, 'Log\n- ny\nførste\nsidst');

  const fejl = await client.callTool({ name: 'tilfoej_til_note', arguments: { id: 'findes-ikke', indhold: 'x' } });
  assert.equal(fejl.isError, true);
  assert.match(fejl.content[0].text, /vis_noter/);
  await client.close();
});

test('ret, flyt, omdøb, papirkurv og gendan gennem MCP', async () => {
  const client = await connect(`/${KEY}/mcp`);
  const kald = async (name, args = {}) => { const r = await client.callTool({ name, arguments: args }); assert.ok(!r.isError, `${name}: ${r.content[0].text}`); return json(r); };
  const { tools } = await client.listTools();
  for (const t of tools) {
    assert.equal(t.annotations.readOnlyHint, /^(vis|laes|soeg)_/.test(t.name), t.name);
    assert.equal(!!t.annotations.destructiveHint, ['ret_note', 'laeg_i_papirkurv', 'slet_opgave'].includes(t.name), t.name);
  }
  assert.deepEqual(tools.find((t) => t.name === 'ret_note').inputSchema.required.sort(), ['aendret', 'gammel', 'id', 'ny']);

  const { id } = await kald('opret_note', { titel: 'Plan', indhold: 'gammel tekst' });
  const l = await kald('laes_note', { id, format: 'md' });
  await kald('ret_note', { id, aendret: l.aendret, gammel: 'gammel', ny: '**ny**' });
  assert.equal(db.read(`users/${UID}/notes/${id}`).html, '<h1>Plan</h1><p><b>ny</b> tekst</p>');
  const forkert = await client.callTool({ name: 'ret_note', arguments: { id, aendret: l.aendret, gammel: 'ny', ny: 'x' } });
  assert.equal(forkert.isError, true);
  assert.match(forkert.content[0].text, /ændret, siden/);

  await kald('opret_sektion', { navn: 'Hus' });
  await kald('omdoeb_sektion', { navn: 'Hus', nyt_navn: 'Hjem' });
  assert.equal((await kald('flyt_note', { id, sektion: 'Hjem' })).sektion, 'Hjem');
  assert.equal((await kald('vis_sektioner')).sektioner[0].noter, 1);
  assert.equal((await kald('soeg_noter', { ord: 'ny tekst' })).noter[0].id, id);
  await kald('laeg_i_papirkurv', { id });
  assert.ok((await kald('vis_papirkurv')).indhold.some((x) => x.id === id));
  await kald('gendan', { id });

  await kald('opret_liste', { navn: 'Have' });
  const o = await kald('opret_opgave', { tekst: 'Slå græs', liste: 'Have', paamindelse: '2099-06-01' });
  assert.deepEqual([o.liste, o.paamindelse], ['Have', '2099-06-01T08:00']);
  // Et gammelt kald med type kan ikke ramme en opgave.
  const vaek = await client.callTool({ name: 'laeg_i_papirkurv', arguments: { type: 'opgave', id: o.id } });
  assert.equal(vaek.isError, true);
  assert.equal(db.read(`users/${UID}/tasks/${o.id}`).trashedAt, undefined);

  assert.equal((await kald('flyt_opgave', { id: o.id, liste: 'Opgaver' })).til, 'Opgaver');
  assert.equal(db.read(`users/${UID}/tasks/${o.id}`).listId, 'b');
  assert.equal((await kald('slet_opgave', { id: o.id })).tekst, 'Slå græs');
  assert.ok(db.read(`users/${UID}/tasks/${o.id}`).trashedAt);
  assert.ok((await kald('vis_papirkurv')).indhold.some((x) => x.type === 'opgave' && x.id === o.id));

  const { aendret } = await kald('laes_note', { id });
  assert.deepEqual((await kald('saet_ai_links', { id, aendret, links: [{ titel: 'Plan', forklaring: 'samme emne' }] })).ai_links, ['[[Plan]]: samme emne']);
  await client.close();
});

test('nøgle i headeren og adressen med /ninemcp/ foran virker også', async () => {
  for (const [path, headers] of [['/mcp', { authorization: `Bearer ${KEY}` }], [`/ninemcp/${KEY}/mcp`, {}], [`/${KEY}`, {}]]) {
    const client = await connect(path, headers);
    assert.equal((await client.listTools()).tools.length, 21);
    await client.close();
  }
});

test('forkert eller manglende nøgle giver 404 uden at afsløre noget', async () => {
  const cases = [
    ['/mcp', {}],
    ['/forkert/mcp', {}],
    [`/${KEY.slice(0, -1)}/mcp`, {}],
    ['/mcp', { authorization: 'Bearer forkert' }],
    ['/', {}],
    [`/${KEY}/x/mcp`, {}],
  ];
  for (const [path, headers] of cases) {
    const res = await initialize(path, headers);
    assert.equal(res.status, 404, path);
    assert.equal(await res.text(), 'Not found');
  }
});

test('GET med rigtig nøgle giver 405 (ingen SSE-strøm i stateless tilstand)', async () => {
  const res = await fetch(`${base}/${KEY}/mcp`, { headers: { accept: 'text/event-stream' } });
  assert.equal(res.status, 405);
});

test('keysFromRequest læser sti og header', () => {
  assert.deepEqual(keysFromRequest({ path: '/abc/mcp', headers: {} }), ['abc']);
  assert.deepEqual(keysFromRequest({ path: '/ninemcp/abc', headers: {} }), ['abc']);
  assert.deepEqual(keysFromRequest({ path: '/mcp', headers: { authorization: 'Bearer abc' } }), ['abc']);
  assert.deepEqual(keysFromRequest({ path: '/a/b/mcp', headers: {} }), []);
  assert.deepEqual(keysFromRequest({ path: '/mcp', headers: { authorization: 'Basic abc' } }), []);
});
