/* Opgaver i 9Notes, læst og skrevet gennem lager.js (læsbart eller låst).
 * Posterne skal se ud præcis som dem, app.js selv laver (newRecord), så sync.js
 * på hver enhed henter dem og viser dem som alle andre opgaver.
 * Enhver ændring sætter updatedAt: Date.now(),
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

/* Claude sender det "aendret", læsningen gav. Er posten rettet siden, fx på mobilen, bygger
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

export async function opretOpgave(lager, { tekst, detaljer, liste } = {}) {
  const text = String(tekst ?? '').trim();
  if (!text) throw new OpgaveFejl('Opgaven skal have en tekst.');
  const details = String(detaljer ?? '').replace(/\s+$/, ''); // som appens detaljefelt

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
  await lager.opret('tasks', task);
  return { oprettet: true, id: task.id, tekst: text, ...(details && { detaljer: details }), liste: list.name, aendret: aendretTekst(task) };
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
          aendret: aendretTekst(t),
        })),
    })),
  };
}

// Kun et rent dokument-id, så en skråstreg ikke kan pege et andet sted hen i databasen.
function tjekId(id) {
  if (!GYLDIGT_ID.test(String(id ?? ''))) throw new OpgaveFejl('Ugyldigt opgave-id. Brug vis_opgaver for at finde det rigtige id.');
}
function tjekOpgave(task) {
  if (!task || !isLive(task)) throw new OpgaveFejl('Opgaven findes ikke i 9Notes. Den kan være slettet eller ligge i papirkurven.');
}

export async function markerFaerdig(lager, { id } = {}) {
  tjekId(id);
  return lager.ret('tasks', id, (task) => {
    tjekOpgave(task);
    const svar = { faerdig: true, id: task.id, tekst: task.text };
    if (task.done) return { svar: { ...svar, bemaerkning: 'Opgaven var allerede markeret som færdig.' } };
    return { aendringer: { done: true, updatedAt: nyTid(task) }, svar };
  });
}

/* Retter kun de felter, der er med. En tom påmindelse fjerner den, og tomme detaljer sletter dem. */
export async function retOpgave(lager, { id, aendret, tekst, detaljer, paamindelse, liste, fjern_kryds: fjernKryds } = {}) {
  tjekId(id);
  const felter = {};
  if (tekst !== undefined) {
    felter.text = String(tekst).trim();
    if (!felter.text) throw new OpgaveFejl('Opgaven skal have en tekst. Brug laeg_i_papirkurv for at fjerne den.');
  }
  if (detaljer !== undefined) felter.details = String(detaljer).replace(/\s+$/, '');
  if (fjernKryds) Object.assign(felter, { done: false, remindAt: null }); // en gammel påmindelse skal ikke vågne igen
  if (paamindelse !== undefined) {
    felter.remindAt = String(paamindelse).trim() ? tilTid(paamindelse) : null;
    if (String(paamindelse).trim() && !felter.remindAt) throw new OpgaveFejl('Påmindelsen skal skrives som YYYY-MM-DDTHH:MM i dansk tid, fx 2027-01-15T08:00, og tidspunktet skal findes.');
    if (felter.remindAt && felter.remindAt <= Date.now()) throw new OpgaveFejl(`Tidspunktet for påmindelsen er passeret. Klokken er nu ${fraTid(Date.now())} i Danmark.`);
  }
  const lists = await liveLists(lager);
  if (liste !== undefined) {
    const matches = lists.filter((l) => l.id === liste || sammeNavn(l.name, liste));
    if (!matches.length) throw listeFindesIkke(liste, lists);
    felter.listId = (await vaelgListe(lager, matches)).id;
  }
  if (!Object.keys(felter).length) throw new OpgaveFejl('Angiv mindst én ting, der skal rettes: tekst, detaljer, paamindelse, liste eller fjern_kryds.');

  return lager.ret('tasks', id, async (task, hent) => {
    tjekOpgave(task);
    tjekUaendret(task, aendret, 'vis_opgaver');
    const ny = { ...task, ...felter, updatedAt: nyTid(task) };
    if (felter.remindAt && ny.done) throw new OpgaveFejl('Opgaven er færdig, så den kan ikke få en påmindelse. Brug også fjern_kryds, hvis den skal åbnes igen.');
    if (felter.listId) {
      const l = await hent('lists', felter.listId);
      if (!l || !isLive(l)) throw new OpgaveFejl('Listen er lige lagt i papirkurven. Intet er rettet.');
    }
    return {
      aendringer: { ...felter, updatedAt: ny.updatedAt },
      svar: {
        rettet: true, id, tekst: ny.text, ...(ny.details && { detaljer: ny.details }),
        ...(ny.done && { faerdig: true }),
        ...(!ny.done && ny.remindAt > Date.now() && { paamindelse: fraTid(ny.remindAt) }),
        liste: lists.find((l) => l.id === ny.listId)?.name, aendret: aendretTekst(ny),
      },
    };
  });
}
