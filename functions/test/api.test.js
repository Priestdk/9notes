/* Sikrer, at den falske Firestore i testene kun bruger metoder, som også findes i
 * den rigtige firebase-admin, og at index.js er sat rigtigt op til Firebase. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import express from 'express';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore, DocumentSnapshot, QuerySnapshot, DocumentReference, Firestore, Transaction } from 'firebase-admin/firestore';
import { getMessaging } from 'firebase-admin/messaging';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

test('broen bruger kun metoder, som firebase-admin har', () => {
  const db = getFirestore(initializeApp({ projectId: 'demo-9notes' }, 'api-test'));
  const tasks = db.collection('users').doc('u1').collection('tasks');
  assert.equal(typeof tasks.get, 'function');
  assert.equal(typeof tasks.where('done', '==', false).get, 'function');
  assert.equal(typeof tasks.select('id').get, 'function');
  const ref = tasks.doc('x');
  for (const m of ['get', 'create', 'update']) assert.equal(typeof ref[m], 'function', m);
  assert.equal(typeof Object.getOwnPropertyDescriptor(DocumentSnapshot.prototype, 'exists').get, 'function');
  assert.equal(typeof DocumentSnapshot.prototype.data, 'function');
  assert.equal(typeof Object.getOwnPropertyDescriptor(QuerySnapshot.prototype, 'docs').get, 'function');
  // tilfoej_til_note skriver i en transaktion.
  assert.equal(typeof Firestore.prototype.runTransaction, 'function');
  for (const m of ['get', 'update', 'create', 'set', 'delete']) assert.equal(typeof Transaction.prototype[m], 'function', m);
});

test('index.js: region, hemmeligheder og offentlig adgang er sat op', async () => {
  const KEY = randomBytes(32).toString('hex');
  process.env.GCLOUD_PROJECT = 'demo-9notes';
  process.env.NINE_MCP_KEY = `${KEY}\n`; // et linjeskift fra secrets:set må ikke ødelægge noget
  process.env.NINE_UID = 'u1';
  const { ninemcp } = await import('../index.js');

  const ep = ninemcp.__endpoint;
  assert.deepEqual(ep.region, ['europe-west1']);
  assert.deepEqual(ep.secretEnvironmentVariables.map((s) => s.key).sort(), ['NINE_BRIDGE_KEY', 'NINE_MCP_KEY', 'NINE_UID']);
  assert.deepEqual(ep.httpsTrigger.invoker, ['public']);
  assert.equal(ep.timeoutSeconds, 30);
  assert.equal(ep.maxInstances, 2);

  // Hele kæden gennem firebase-functions' onRequest (tools/list rører ikke databasen).
  const app = express();
  app.use(express.json());
  app.use(ninemcp);
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const client = new Client({ name: 'test', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/${KEY}/mcp`)));
    assert.equal((await client.listTools()).tools.length, 18);
    await client.close();
    assert.equal((await fetch(`${base}/forkert/mcp`, { method: 'POST' })).status, 404);
  } finally {
    server.close();
  }
});

test('påmindelser bruger kun metoder, som firebase-admin har', () => {
  const app = initializeApp({ projectId: 'demo-9notes' }, 'api-test-paamindelser');
  const tasks = getFirestore(app).collection('users').doc('u1').collection('tasks');
  assert.doesNotThrow(() => tasks.where('remindAt', '<=', 1).where('remindAt', '>', 0));
  assert.equal(typeof DocumentReference.prototype.create, 'function');
  assert.equal(typeof DocumentReference.prototype.delete, 'function');
  assert.equal(typeof DocumentReference.prototype.set, 'function');
  assert.equal(typeof getMessaging(app).sendEachForMulticast, 'function');
});

test('index.js: påmindelser kører hvert minut i europe-west1', async () => {
  process.env.GCLOUD_PROJECT = 'demo-9notes';
  const { paamindelser } = await import('../index.js');
  const ep = paamindelser.__endpoint;
  assert.deepEqual(ep.region, ['europe-west1']);
  assert.equal(ep.scheduleTrigger.schedule, 'every 1 minutes');
  assert.equal(ep.scheduleTrigger.timeZone, 'Europe/Copenhagen');
  assert.deepEqual(ep.secretEnvironmentVariables.map((s) => s.key).sort(), ['NINE_BRIDGE_KEY', 'NINE_UID']);
  assert.equal(ep.maxInstances, 1);
});
