/* Opgaver i 9Notes, læst og skrevet gennem lager.js (læsbart eller låst).
 * Posterne skal se ud præcis som dem, app.js selv laver (newRecord), så sync.js
 * på hver enhed henter dem og viser dem som alle andre opgaver.
 * Enhver ændring sætter updatedAt: Date.now(),
 * fordi enhederne kun henter poster med updatedAt nyere end sidst. */
import { randomUUID } from 'node:crypto';
import { OpgaveFejl } from './lager.js';

export { OpgaveFejl };

const STANDARDLISTE = 'Opgaver';
export const GYLDIGT_ID = /^[A-Za-z0-9_-]{1,128}$/;

// Samme regler som i app.js.
export const isLive = (r) => !r.deleted && !r.trashedAt;
const listOrder = (l) => l.order ?? l.createdAt;
const navn = (s) => String(s ?? '').trim().toLocaleLowerCase('da');

async function liveLists(lager) {
  const lists = await lager.alle('lists');
  return lists.filter(isLive).sort((a, b) => listOrder(a) - listOrder(b));
}

const listeFindesIkke = (liste, lists) => new OpgaveFejl(
  `Listen "${String(liste).trim()}" findes ikke i 9Notes. Listerne hedder: ${lists.map((l) => l.name).join(', ')}.`);

/* Hedder flere lister det samme, vælges den, appen selv beholder (se dedupeDefaultLists
 * i app.js): en liste med opgaver frem for en tom, og blandt tomme den med mindst id. */
async function vaelgListe(lager, matches) {
  if (matches.length < 2) return matches[0];
  const tasks = (await lager.alle('tasks')).filter(isLive);
  const medOpgaver = matches.filter((l) => tasks.some((t) => t.listId === l.id));
  if (medOpgaver.length) return medOpgaver[0];
  return [...matches].sort((a, b) => (a.id < b.id ? -1 : 1))[0];
}

export async function opretOpgave(lager, { tekst, detaljer, liste } = {}) {
  const text = String(tekst ?? '').trim();
  if (!text) throw new OpgaveFejl('Opgaven skal have en tekst.');
  const details = String(detaljer ?? '').replace(/\s+$/, ''); // som appens detaljefelt

  const lists = await liveLists(lager);
  if (!lists.length) throw new OpgaveFejl('Der er ingen opgavelister i 9Notes. Opret en liste i appen først.');
  let matches;
  if (navn(liste)) {
    matches = lists.filter((l) => navn(l.name) === navn(liste));
    if (!matches.length) throw listeFindesIkke(liste, lists);
  } else {
    matches = lists.filter((l) => l.name === STANDARDLISTE);
    if (!matches.length) matches = [lists[0]];
  }
  const list = await vaelgListe(lager, matches);

  // Samme felter som newRecord({ text, done: false, listId }) i app.js.
  const now = Date.now();
  const task = { id: randomUUID(), createdAt: now, updatedAt: now, deleted: false, text, done: false, listId: list.id };
  if (details) task.details = details;
  await lager.opret('tasks', task);
  return { oprettet: true, id: task.id, tekst: text, ...(details && { detaljer: details }), liste: list.name };
}

// Åbne opgaver pr. liste i samme rækkefølge som i appen (ældste først).
export async function visOpgaver(lager, { liste } = {}) {
  const lists = await liveLists(lager);
  const valgte = navn(liste) ? lists.filter((l) => navn(l.name) === navn(liste)) : lists;
  if (navn(liste) && !valgte.length) throw listeFindesIkke(liste, lists);

  const open = (await lager.aabneOpgaver()).filter(isLive);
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

export async function markerFaerdig(lager, { id } = {}) {
  // Kun et rent dokument-id, så en skråstreg ikke kan pege et andet sted hen i databasen.
  if (!GYLDIGT_ID.test(String(id ?? ''))) {
    throw new OpgaveFejl('Ugyldigt opgave-id. Brug vis_opgaver for at finde det rigtige id.');
  }
  return lager.ret('tasks', id, (task) => {
    if (!task || !isLive(task)) throw new OpgaveFejl('Opgaven findes ikke i 9Notes. Den kan være slettet eller ligge i papirkurven.');
    const svar = { faerdig: true, id: task.id, tekst: task.text };
    if (task.done) return { svar: { ...svar, bemaerkning: 'Opgaven var allerede markeret som færdig.' } };
    return { aendringer: { done: true, updatedAt: Math.max(Date.now(), (task.updatedAt ?? 0) + 1) }, svar };
  });
}
