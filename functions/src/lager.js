/* Broens adgang til posterne i 9Notes. Er kontoen ikke skiftet til låste noter endnu, læses og
 * skrives der læsbart som før. Er den låst, skal brugeren have givet Claude adgang i appen: så
 * ligger kontoens nøgle i bridge/key, låst til broens private nøgle. Lageret åbnes forfra ved
 * hvert kald, og hverken nøgle eller læsbar tekst gemmes bagefter eller skrives i loggen. */
import { createPrivateKey, createPublicKey } from 'node:crypto';
import Krypto from './krypto.cjs';

// En fejl, som Claude skal se og kunne handle på (fx forkert listenavn).
export class OpgaveFejl extends Error {}

const INGEN_ADGANG = 'Claude har ikke adgang til 9Notes. Slå det til i 9Notes under ⋯ → Fortrolighed.';
const I_GANG = 'Noterne i 9Notes er ved at blive låst med en ny nøgle. Intet er ændret. Prøv igen om lidt.';

const records = (snap) => snap.docs.map((d) => d.data());
const dataOf = (snap) => (snap.exists ? snap.data() : null);

/* Firestores egen opgørelse af et dokuments størrelse: navnet på dokumentet plus hvert felt.
 * https://firebase.google.com/docs/firestore/storage-size */
export const MAKS_NOTE_BYTES = 1024 * 1024;
const bytes = (s) => Buffer.byteLength(String(s), 'utf8') + 1;
function vaerdiStorrelse(v) {
  if (v === null || v === undefined || typeof v === 'boolean') return 1;
  if (typeof v === 'number') return 8;
  if (typeof v === 'string') return bytes(v);
  if (v instanceof Uint8Array) return v.byteLength;
  if (Array.isArray(v)) return v.reduce((sum, x) => sum + vaerdiStorrelse(x), 0);
  return Object.entries(v).reduce((sum, [k, x]) => sum + bytes(k) + vaerdiStorrelse(x), 0);
}
export const dokumentStorrelse = (sti, data) =>
  sti.split('/').reduce((sum, del) => sum + bytes(del), 16) + vaerdiStorrelse(data) + 32;

export async function aabnLager({ db, uid, privateKey }) {
  const user = db.collection('users').doc(uid);
  const kontoRef = user.collection('keys').doc('account');
  const konto = dataOf(await kontoRef.get());
  if (!konto) return laesbartLager(db, uid);
  if (konto.state !== 'active' || konto.previous) throw new OpgaveFejl(I_GANG);
  const doc = dataOf(await user.collection('bridge').doc('key').get());
  if (!doc || !privateKey || doc.kid !== konto.kid) throw new OpgaveFejl(INGEN_ADGANG);
  let box;
  try { box = await Krypto.open(await Krypto.unsealForBridge(privateKey, uid, doc), uid); } catch { throw new OpgaveFejl(INGEN_ADGANG); }
  if (box.kid !== konto.kid) throw new OpgaveFejl(INGEN_ADGANG);
  return laastLager(db, uid, box);
}

/* Begge lagre har de samme funktioner:
 *   alle(samling), aabneOpgaver(), noteHoveder(), hent(samling, id), opret(samling, post),
 *   ret(samling, id, fn): fn(post, hent) giver { aendringer, svar, nye } eller kaster. Det sker i en
 *     transaktion; hent(samling, id) læser andre poster i den, og nye er [samling, post] til oprettelse
 *   storrelse(note): hvor meget noten fylder i Firestore. */
export function laesbartLager(db, uid) {
  const user = db.collection('users').doc(uid);
  const col = (store) => user.collection(store);
  // Begynder skiftet til låste noter imens, må der ikke komme ny læsbar tekst i skyen.
  const stadigLaesbart = async (tx) => { if ((await tx.get(user.collection('keys').doc('account'))).exists) throw new OpgaveFejl(I_GANG); };
  return {
    alle: async (store) => records(await col(store).get()),
    aabneOpgaver: async () => records(await col('tasks').where('done', '==', false).get()),
    noteHoveder: async () => records(await col('notes').get()).map(Krypto.noteHead),
    hent: async (store, id) => dataOf(await col(store).doc(id).get()),
    opret: (store, rec) => db.runTransaction(async (tx) => {
      await stadigLaesbart(tx);
      tx.create(col(store).doc(rec.id), rec);
    }),
    ret: (store, id, fn) => db.runTransaction(async (tx) => {
      await stadigLaesbart(tx);
      const hent = async (s, i) => dataOf(await tx.get(col(s).doc(i)));
      const { aendringer, svar, nye = [] } = await fn(await hent(store, id), hent);
      for (const [s, ny] of nye) tx.create(col(s).doc(ny.id), ny);
      if (aendringer) tx.update(col(store).doc(id), aendringer);
      return svar;
    }),
    storrelse: async (note) => dokumentStorrelse(`users/${uid}/notes/${note.id}`, note),
  };
}

function laastLager(db, uid, box) {
  const user = db.collection('users').doc(uid);
  const col = (store) => user.collection(`e_${store}`);
  // Er nøglen skiftet, eller er adgangen fjernet, siden kaldet begyndte, skrives intet.
  async function stadigVores(tx) {
    const konto = dataOf(await tx.get(user.collection('keys').doc('account')));
    if (konto?.kid !== box.kid || konto.state !== 'active') throw new OpgaveFejl(I_GANG);
    if (dataOf(await tx.get(user.collection('bridge').doc('key')))?.kid !== box.kid) throw new OpgaveFejl(INGEN_ADGANG);
  }
  const alle = async (store) => Promise.all(records(await col(store).get()).map((d) => box.unlockRecord(store, d)));

  // Skriver posten låst og opdaterer opgavens påmindelse, som laas.js gør i appen.
  async function skriv(tx, store, rec, liste) {
    const doc = await box.lockRecord(store, rec);
    const reminder = store === 'tasks' ? await box.lockReminder(rec, liste, Date.now()) : null;
    tx.set(col(store).doc(rec.id), doc);
    if (store === 'tasks') saetPaamindelse(tx, rec.id, reminder);
  }
  function saetPaamindelse(tx, id, reminder) {
    const ref = user.collection('reminders').doc(id);
    if (reminder) tx.set(ref, reminder); else tx.delete(ref);
  }
  const hentI = (tx) => async (store, id) => {
    const doc = dataOf(await tx.get(col(store).doc(id)));
    return doc && box.unlockRecord(store, doc);
  };
  const listeTil = (tx, rec) => (rec.remindAt && rec.listId ? hentI(tx)('lists', rec.listId) : null);

  // Kommer en liste i papirkurven eller tilbage, følger påmindelserne på dens opgaver med.
  async function paamindelserFor(tx, liste) {
    const now = Date.now();
    const opgaver = await Promise.all(records(await tx.get(col('tasks'))).map((d) => box.unlockRecord('tasks', d)));
    return Promise.all(opgaver.filter((t) => t.listId === liste.id && t.remindAt > now)
      .map(async (t) => [t.id, await box.lockReminder(t, liste, now)]));
  }
  return {
    alle,
    aabneOpgaver: async () => (await alle('tasks')).filter((t) => !t.done),
    noteHoveder: async () => Promise.all(records(await col('notes').select('v', 'id', 'updatedAt', 'kid', 'headIv', 'head').get()).map((d) => box.unlockHead(d))),
    hent: async (store, id) => {
      const doc = dataOf(await col(store).doc(id).get());
      return doc && box.unlockRecord(store, doc);
    },
    opret: (store, rec) => db.runTransaction(async (tx) => {
      await stadigVores(tx);
      const liste = store === 'tasks' ? await listeTil(tx, rec) : null;
      await skriv(tx, store, rec, liste);
    }),
    ret: (store, id, fn) => db.runTransaction(async (tx) => {
      await stadigVores(tx);
      const hent = hentI(tx);
      const rec = await hent(store, id);
      const { aendringer, svar, nye = [] } = await fn(rec, hent);
      if (!aendringer) return svar;
      const efter = { ...rec, ...aendringer };
      const liste = store === 'tasks' ? await listeTil(tx, efter) : null;
      const paamindelser = store === 'lists' && !!rec.trashedAt !== !!efter.trashedAt ? await paamindelserFor(tx, efter) : [];
      for (const [s, ny] of nye) await skriv(tx, s, ny, null);
      await skriv(tx, store, efter, liste);
      for (const [taskId, reminder] of paamindelser) saetPaamindelse(tx, taskId, reminder);
      return svar;
    }),
    // Lidt luft til felternes navne, så grænsen er den samme som i appen (MAX_DOC).
    storrelse: async (note) => Krypto.docSize(await box.lockRecord('notes', note)) + MAKS_NOTE_BYTES - Krypto.MAX_DOC,
  };
}

/* Appen viser kun valget "Claude må læse og ændre mine noter", når broen har skrevet sin
 * offentlige nøgle her, og den er den samme som i firebase-config.js. */
export function offentligNoegle(privateKey) {
  const { x, y } = createPublicKey(createPrivateKey({ key: Buffer.from(privateKey, 'base64'), format: 'der', type: 'pkcs8' })).export({ format: 'jwk' });
  return Buffer.concat([Buffer.from([4]), Buffer.from(x, 'base64url'), Buffer.from(y, 'base64url')]).toString('base64');
}
export async function meldBroen({ db, uid, privateKey }) {
  const ref = db.collection('users').doc(uid).collection('bridge').doc('info');
  const publicKey = offentligNoegle(privateKey);
  if (dataOf(await ref.get())?.publicKey !== publicKey) await ref.set({ v: 1, publicKey });
}
