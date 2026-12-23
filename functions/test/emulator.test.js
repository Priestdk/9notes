/* De nye skrivninger mod en rigtig Firestore. Køres kun, når FIRESTORE_EMULATOR_HOST er sat. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import Krypto from '../src/krypto.cjs';
import { aabnLager } from '../src/lager.js';
import { laesNote, retNote } from '../src/noter.js';
import { retOpgave, visOpgaver } from '../src/opgaver.js';
import { laegIPapirkurv, gendan, visPapirkurv } from '../src/papirkurv.js';

const skip = !process.env.FIRESTORE_EMULATOR_HOST;
const FREMTID = Date.now() + 9e8;
for (const laast of [false, true]) {
  test(`emulator: ret, fortryd og papirkurv, ${laast ? 'låst' : 'læsbart'}`, { skip, timeout: 60_000 }, async () => {
    const db = getFirestore(initializeApp({ projectId: 'demo-9notes' }, `emu-${laast}`));
    const uid = `prove-${laast}-${Date.now()}`;
    const user = db.collection('users').doc(uid);
    const pair = await Krypto.newBridgePair();
    const secret = Krypto.newSecret();
    const box = await Krypto.open(secret, uid);
    const poster = {
      lists: [{ id: 'l1', name: 'Opgaver', createdAt: 1, updatedAt: 1, deleted: false }],
      tasks: [{ id: 't1', text: 'Vand', done: false, listId: 'l1', createdAt: 1, updatedAt: 1, deleted: false, remindAt: FREMTID }],
      notes: [{ id: 'n1', html: '<h1>T</h1><p>en</p><p>to</p>', createdAt: 1, updatedAt: 5, deleted: false }],
    };
    if (laast) {
      await user.collection('keys').doc('account').set({ v: 1, state: 'active', kid: box.kid });
      await user.collection('bridge').doc('key').set(await Krypto.sealForBridge(pair.publicKey, uid, secret));
    }
    for (const [s, recs] of Object.entries(poster)) for (const r of recs) await user.collection(laast ? `e_${s}` : s).doc(r.id).set(laast ? await box.lockRecord(s, r) : r);
    const open = () => aabnLager({ db, uid, privateKey: pair.privateKey });

    // To rettelser på samme læsning, samtidig: præcis én går igennem.
    const { aendret } = await laesNote(await open(), { id: 'n1', format: 'md' });
    const [a, b] = await Promise.all([open(), open()]);
    const res = await Promise.allSettled([retNote(a, { id: 'n1', aendret, gammel: 'en', ny: 'EN' }), retNote(b, { id: 'n1', aendret, gammel: 'to', ny: 'TO' })]);
    assert.deepEqual(res.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
    assert.match(res.find((r) => r.status === 'rejected').reason.message, /ændret, siden/);
    const kurv = await visPapirkurv(await open());
    assert.equal(kurv.i_alt, 1);
    await gendan(await open(), kurv.indhold[0]);
    assert.match((await laesNote(await open(), { id: kurv.indhold[0].id })).tekst, /^T \(før Claudes rettelse .*\)\nen\nto$/);

    const t = (await visOpgaver(await open())).lister[0].opgaver[0];
    await retOpgave(await open(), { id: 't1', aendret: t.aendret, tekst: 'Vand kaktus' });
    const reminder = async () => (await user.collection('reminders').doc('t1').get()).exists;
    assert.equal(await reminder(), laast);
    await laegIPapirkurv(await open(), { type: 'liste', id: 'l1' });
    assert.equal(await reminder(), false);
    await gendan(await open(), { type: 'liste', id: 'l1' });
    assert.equal(await reminder(), laast);
  });
}
