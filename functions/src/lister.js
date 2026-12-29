/* Opgavelister og notesektioner i 9Notes: vis og opret, omdøb sektioner, og flyt en opgave til en anden liste. */
import { randomUUID } from 'node:crypto';
import Ai from './ai.cjs';
import { isLive, sammeNavn, listOrder, nyTid, tjekOpgaveId, opgaveIkkeFundet, OpgaveFejl } from './opgaver.js';

const sectionOrder = (s) => s.order ?? s.createdAt;
const TYPER = {
  liste: { store: 'lists', orden: listOrder, en: 'Listen', flere: 'Listerne', ny: 'En liste' },
  sektion: { store: 'sections', orden: sectionOrder, en: 'Sektionen', flere: 'Sektionerne', ny: 'En sektion' },
};
function typen(type) {
  if (!Object.hasOwn(TYPER, type)) throw new OpgaveFejl('type skal være "liste" eller "sektion".');
  return TYPER[type];
}

export async function hentAlle(lager, type) {
  const { store, orden } = typen(type);
  return (await lager.alle(store)).filter(isLive).sort((a, b) => orden(a) - orden(b));
}

// Findes på id eller navn. Hedder flere det samme, skal Claude vælge med id'et.
export function find(alle, type, soegt) {
  const t = typen(type);
  const fundet = alle.filter((x) => x.id === soegt);
  if (!fundet.length) fundet.push(...alle.filter((x) => sammeNavn(x.name, soegt)));
  if (fundet.length === 1) return fundet[0];
  if (fundet.length) throw new OpgaveFejl(`${t.flere} med id ${fundet.map((x) => x.id).join(' og ')} hedder det samme. Brug id'et i stedet for navnet.`);
  throw new OpgaveFejl(`${t.en} "${String(soegt ?? '').trim()}" findes ikke i 9Notes. ${alle.length ? `${t.flere} hedder: ${alle.map((x) => x.name).join(', ')}.` : 'Der er ingen.'}`);
}

function nytNavn(alle, type, navn, selv) {
  const name = String(navn ?? '').replace(/\s+/g, ' ').trim();
  if (!name) throw new OpgaveFejl('Navnet må ikke være tomt.');
  if (alle.some((x) => x.id !== selv && sammeNavn(x.name, name))) throw new OpgaveFejl(`${typen(type).ny} med navnet "${name}" findes allerede.`);
  return name;
}

// Samme felter og placering sidst som createList og createSection i app.js.
export async function opretListe(lager, { navn } = {}) {
  const alle = await hentAlle(lager, 'liste');
  const now = Date.now();
  const createdAt = Math.max(now, alle.length ? listOrder(alle.at(-1)) + 1 : 0);
  const rec = { id: randomUUID(), createdAt, updatedAt: now, deleted: false, name: nytNavn(alle, 'liste', navn) };
  await lager.opret('lists', rec);
  return { oprettet: true, id: rec.id, navn: rec.name };
}

export async function opretSektion(lager, { navn } = {}) {
  const alle = await hentAlle(lager, 'sektion');
  const now = Date.now();
  const order = alle.length ? sectionOrder(alle.at(-1)) + 1000 : now;
  const rec = { id: randomUUID(), createdAt: now, updatedAt: now, deleted: false, name: nytNavn(alle, 'sektion', navn), order };
  await lager.opret('sections', rec);
  return { oprettet: true, id: rec.id, navn: rec.name };
}

// Kun sektioner: AI må ikke rette i opgavelister. En sektion med låste noter er brugerens egen.
export async function omdoebSektion(lager, { navn, nyt_navn } = {}) {
  const alle = await hentAlle(lager, 'sektion');
  const valgt = find(alle, 'sektion', navn);
  const name = nytNavn(alle, 'sektion', nyt_navn, valgt.id);
  if ((await lager.alle('notes')).some((n) => isLive(n) && n.sectionId === valgt.id && !Ai.mayEdit(n))) {
    throw new OpgaveFejl(`Sektionen "${valgt.name}" har noter, der er låst for AI, så kun Dennis kan give den et nyt navn. Intet er ændret.`);
  }
  return lager.ret('sections', valgt.id, (rec) => {
    if (!rec || !isLive(rec) || rec.name !== valgt.name) throw new OpgaveFejl('Sektionen er ændret imens. Intet er ændret. Prøv igen.');
    return {
      ...(rec.name !== name && { aendringer: { name, updatedAt: nyTid(rec) } }),
      svar: { omdoebt: true, id: rec.id, fra: rec.name, til: name },
    };
  });
}

/* Kun listId ændres, som moveTask i app.js: tekst, detaljer, afkrydsning og påmindelse følger med. */
export async function flytOpgave(lager, { id, liste } = {}) {
  tjekOpgaveId(id);
  const alle = await hentAlle(lager, 'liste');
  const valgt = find(alle, 'liste', liste);
  return lager.ret('tasks', id, async (task, hent) => {
    if (!task || !isLive(task)) throw opgaveIkkeFundet();
    const l = await hent('lists', valgt.id);
    if (!l || !isLive(l)) throw new OpgaveFejl('Listen er lige blevet slettet. Intet er ændret.');
    const flyttes = task.listId !== valgt.id;
    return {
      ...(flyttes && { aendringer: { listId: valgt.id, updatedAt: nyTid(task) } }),
      svar: {
        flyttet: flyttes, id, tekst: task.text, fra: alle.find((x) => x.id === task.listId)?.name ?? 'Slettet liste', til: valgt.name,
        ...(!flyttes && { bemaerkning: 'Den lå allerede i den liste.' }),
      },
    };
  });
}

export async function visSektioner(lager) {
  const [alle, hoveder] = await Promise.all([hentAlle(lager, 'sektion'), lager.noteHoveder()]);
  const noter = hoveder.filter((n) => isLive(n) && !n.archivedAt);
  const antal = new Map(alle.map((s) => [s.id, 0]));
  for (const n of noter) if (antal.has(n.sectionId)) antal.set(n.sectionId, antal.get(n.sectionId) + 1);
  return {
    sektioner: alle.map((s) => ({ id: s.id, navn: s.name, noter: antal.get(s.id) })),
    noter_uden_sektion: noter.filter((n) => !antal.has(n.sectionId)).length,
  };
}
