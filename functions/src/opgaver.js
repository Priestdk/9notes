/* Opgaver i 9Notes, læst og skrevet gennem lager.js (læsbart eller låst).
 * Posterne skal se ud præcis som dem, app.js selv laver (newRecord), så sync.js
 * på hver enhed henter dem og viser dem som alle andre opgaver.
 * AI må oprette opgaver og flytte dem (flytOpgave i lister.js) og lægge dem i papirkurven, men aldrig rette eller afkrydse dem.
 * Enhver ændring af en note sætter updatedAt: Date.now(),
 * fordi enhederne kun henter poster med updatedAt nyere end sidst. */
import { randomUUID } from 'node:crypto';
import { OpgaveFejl } from './lager.js';
import { tilTid, fraTid } from './tid.js';

export { OpgaveFejl };

const STANDARDLISTE = 'Opgaver';
export const GYLDIGT_ID = /^[A-Za-z0-9_-]{1,128}$/;

// Samme regler som i app.js.
export const isLive = (r) => !r.deleted && !r.trashedAt;
export const listOrder = (l) => l.order ?? l.createdAt;
const navn = (s) => String(s ?? '').trim().toLocaleLowerCase('da');
export const sammeNavn = (a, b) => navn(a) === navn(b);

// Nyeste updatedAt vinder i sync.js, så en ændring skal altid være nyere end det, den bygger på.
export const nyTid = (rec) => Math.max(Date.now(), (rec.updatedAt ?? 0) + 1);

/* Claude sender det "aendret", læsningen gav. Er noten rettet siden, fx på mobilen, bygger
 * rettelsen på gammel tekst og afvises. */
export const aendretTekst = (rec) => new Date(rec.updatedAt).toISOString();
export function tjekUaendret(rec, aendret, laes) {
  if (Date.parse(aendret) !== Math.trunc(rec.updatedAt)) {
    throw new OpgaveFejl(`Den er ændret, siden du læste den. Intet er rettet. Læs den igen med ${laes}, og brug det nye "aendret".`);
  }
}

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

export async function opretOpgave(lager, { tekst, detaljer, liste, paamindelse } = {}) {
  const text = String(tekst ?? '').trim();
  if (!text) throw new OpgaveFejl('Opgaven skal have en tekst.');
  const details = String(detaljer ?? '').replace(/\s+$/, ''); // som appens detaljefelt
  const naar = String(paamindelse ?? '').trim();
  const remindAt = naar ? tilTid(naar) : null;
  if (naar && !remindAt) throw new OpgaveFejl('Påmindelsen skal skrives som YYYY-MM-DDTHH:MM i dansk tid, fx 2027-01-15T08:00, og tidspunktet skal findes.');
  if (remindAt && remindAt <= Date.now()) throw new OpgaveFejl(`Tidspunktet for påmindelsen er passeret. Klokken er nu ${fraTid(Date.now())} i Danmark.`);

  const lists = await liveLists(lager);
  if (!lists.length) throw new OpgaveFejl('Der er ingen opgavelister i 9Notes. Opret en liste i appen først.');
  let matches;
  if (navn(liste)) {
    matches = lists.filter((l) => sammeNavn(l.name, liste));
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
  if (remindAt) task.remindAt = remindAt;
  await lager.opret('tasks', task);
  return { oprettet: true, id: task.id, tekst: text, ...(details && { detaljer: details }), ...(remindAt && { paamindelse: fraTid(remindAt) }), liste: list.name };
}

// Åbne opgaver pr. liste i samme rækkefølge som i appen (ældste først), eller de færdige.
export async function visOpgaver(lager, { liste, faerdige = false } = {}) {
  const lists = await liveLists(lager);
  const valgte = navn(liste) ? lists.filter((l) => navn(l.name) === navn(liste)) : lists;
  if (navn(liste) && !valgte.length) throw listeFindesIkke(liste, lists);

  const opgaver = (faerdige ? (await lager.alle('tasks')).filter((t) => t.done) : await lager.aabneOpgaver()).filter(isLive);
  return {
    lister: valgte.map((l) => ({
      id: l.id,
      navn: l.name,
      opgaver: opgaver
        .filter((t) => t.listId === l.id)
        .sort((a, b) => a.createdAt - b.createdAt)
        .map((t) => ({
          id: t.id, tekst: t.text, ...(t.details && { detaljer: t.details }),
          ...(!t.done && t.remindAt > Date.now() && { paamindelse: fraTid(t.remindAt) }),
        })),
    })),
  };
}

export const opgaveIkkeFundet = () => new OpgaveFejl('Opgaven findes ikke i 9Notes, eller den ligger i papirkurven. Intet er ændret. Brug vis_opgaver for at finde det rigtige id.');
export function tjekOpgaveId(id) {
  if (!GYLDIGT_ID.test(String(id ?? ''))) throw opgaveIkkeFundet();
}

/* Lægger én opgave i papirkurven, som moveToTrash i app.js. Dennis kan gendanne den i appen.
 * Teksten er med i svaret, så Claude kan fortælle, hvilken opgave det blev. */
export async function sletOpgave(lager, { id } = {}) {
  tjekOpgaveId(id);
  return lager.ret('tasks', id, (task) => {
    if (!task || task.deleted) throw opgaveIkkeFundet();
    const svar = { slettet: true, id, tekst: task.text, i_papirkurv: true };
    if (task.trashedAt) return { svar: { ...svar, bemaerkning: 'Den lå allerede i papirkurven.' } };
    return { aendringer: { trashedAt: Date.now(), updatedAt: nyTid(task) }, svar };
  });
}
