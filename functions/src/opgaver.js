/* Opgaver i 9Notes, læst og skrevet direkte i Firestore.
 * Posterne skal se ud præcis som dem, app.js selv laver (newRecord), så sync.js
 * på hver enhed henter dem og viser dem som alle andre opgaver.
 * Sti: users/{uid}/{tasks|lists}/{id}. Enhver ændring sætter updatedAt: Date.now(),
 * fordi enhederne kun henter poster med updatedAt nyere end sidst. */
import { randomUUID } from 'node:crypto';

const STANDARDLISTE = 'Opgaver';
export const GYLDIGT_ID = /^[A-Za-z0-9_-]{1,128}$/;

// Samme regler som i app.js.
export const isLive = (r) => !r.deleted && !r.trashedAt;
const listOrder = (l) => l.order ?? l.createdAt;
const navn = (s) => String(s ?? '').trim().toLocaleLowerCase('da');

// En fejl, som Claude skal se og kunne handle på (fx forkert listenavn).
export class OpgaveFejl extends Error {}

const col = (db, uid, store) => db.collection('users').doc(uid).collection(store);
const records = (snap) => snap.docs.map((d) => d.data());

async function liveLists(db, uid) {
  const lists = records(await col(db, uid, 'lists').get());
  return lists.filter(isLive).sort((a, b) => listOrder(a) - listOrder(b));
}

const listeFindesIkke = (liste, lists) => new OpgaveFejl(
  `Listen "${String(liste).trim()}" findes ikke i 9Notes. Listerne hedder: ${lists.map((l) => l.name).join(', ')}.`);

/* Hedder flere lister det samme, vælges den, appen selv beholder (se dedupeDefaultLists
 * i app.js): en liste med opgaver frem for en tom, og blandt tomme den med mindst id. */
async function vaelgListe(db, uid, matches) {
  if (matches.length < 2) return matches[0];
  const tasks = records(await col(db, uid, 'tasks').get()).filter(isLive);
  const medOpgaver = matches.filter((l) => tasks.some((t) => t.listId === l.id));
  if (medOpgaver.length) return medOpgaver[0];
  return [...matches].sort((a, b) => (a.id < b.id ? -1 : 1))[0];
}

export async function opretOpgave(db, uid, { tekst, detaljer, liste } = {}) {
  const text = String(tekst ?? '').trim();
  if (!text) throw new OpgaveFejl('Opgaven skal have en tekst.');
  const details = String(detaljer ?? '').replace(/\s+$/, ''); // som appens detaljefelt

  const lists = await liveLists(db, uid);
  if (!lists.length) throw new OpgaveFejl('Der er ingen opgavelister i 9Notes. Opret en liste i appen først.');
  let matches;
  if (navn(liste)) {
    matches = lists.filter((l) => navn(l.name) === navn(liste));
    if (!matches.length) throw listeFindesIkke(liste, lists);
  } else {
    matches = lists.filter((l) => l.name === STANDARDLISTE);
    if (!matches.length) matches = [lists[0]];
  }
  const list = await vaelgListe(db, uid, matches);

  // Samme felter som newRecord({ text, done: false, listId }) i app.js.
  const now = Date.now();
  const task = { id: randomUUID(), createdAt: now, updatedAt: now, deleted: false, text, done: false, listId: list.id };
  if (details) task.details = details;
  await col(db, uid, 'tasks').doc(task.id).create(task);
  return { oprettet: true, id: task.id, tekst: text, ...(details && { detaljer: details }), liste: list.name };
}

// Åbne opgaver pr. liste i samme rækkefølge som i appen (ældste først).
export async function visOpgaver(db, uid, { liste } = {}) {
  const lists = await liveLists(db, uid);
  const valgte = navn(liste) ? lists.filter((l) => navn(l.name) === navn(liste)) : lists;
  if (navn(liste) && !valgte.length) throw listeFindesIkke(liste, lists);

  const open = records(await col(db, uid, 'tasks').where('done', '==', false).get()).filter(isLive);
  return {
    lister: valgte.map((l) => ({
      navn: l.name,
      opgaver: open
        .filter((t) => t.listId === l.id)
        .sort((a, b) => a.createdAt - b.createdAt)
        .map((t) => ({ id: t.id, tekst: t.text, ...(t.details && { detaljer: t.details }) })),
    })),
  };
}

export async function markerFaerdig(db, uid, { id } = {}) {
  // Kun et rent dokument-id, så en skråstreg ikke kan pege et andet sted hen i databasen.
  if (!GYLDIGT_ID.test(String(id ?? ''))) {
    throw new OpgaveFejl('Ugyldigt opgave-id. Brug vis_opgaver for at finde det rigtige id.');
  }
  const ref = col(db, uid, 'tasks').doc(id);
  const snap = await ref.get();
  const task = snap.exists ? snap.data() : null;
  if (!task || !isLive(task)) throw new OpgaveFejl('Opgaven findes ikke i 9Notes. Den kan være slettet eller ligge i papirkurven.');
  if (task.done) return { faerdig: true, id: task.id, tekst: task.text, bemaerkning: 'Opgaven var allerede markeret som færdig.' };
  await ref.update({ done: true, updatedAt: Date.now() });
  return { faerdig: true, id: task.id, tekst: task.text };
}
