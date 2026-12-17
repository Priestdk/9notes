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

test('nøgle i adressen: opret, vis og markér som færdig', async () => {
  const client = await connect(`/${KEY}/mcp`);
  const tools = (await client.listTools()).tools;
  assert.deepEqual(tools.map((t) => t.name).sort(), ['laes_note', 'marker_faerdig', 'opret_note', 'opret_opgave', 'tilfoej_til_note', 'vis_noter', 'vis_opgaver']);
  assert.deepEqual(tools.find((t) => t.name === 'opret_opgave').inputSchema.required, ['tekst']);
  assert.match(client.getInstructions(), /9Notes/);

  const oprettet = await client.callTool({ name: 'opret_opgave', arguments: { tekst: 'Ring til revisoren fredag' } });
  assert.ok(!oprettet.isError);
  const { id, liste } = json(oprettet);
  assert.equal(liste, 'Opgaver');
  assert.equal(db.read(`users/${UID}/tasks/${id}`).text, 'Ring til revisoren fredag');
  assert.equal(db.read(`users/andre/tasks/${id}`), undefined); // kun den rigtige bruger

  const vist = json(await client.callTool({ name: 'vis_opgaver', arguments: {} }));
  assert.deepEqual(vist.lister[0].opgaver, [{ id, tekst: 'Ring til revisoren fredag' }]);

  assert.ok(!(await client.callTool({ name: 'marker_faerdig', arguments: { id } })).isError);
  assert.equal(db.read(`users/${UID}/tasks/${id}`).done, true);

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

test('nøgle i headeren og adressen med /ninemcp/ foran virker også', async () => {
  for (const [path, headers] of [['/mcp', { authorization: `Bearer ${KEY}` }], [`/ninemcp/${KEY}/mcp`, {}], [`/${KEY}`, {}]]) {
    const client = await connect(path, headers);
    assert.equal((await client.listTools()).tools.length, 7);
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
