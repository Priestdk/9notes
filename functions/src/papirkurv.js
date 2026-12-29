/* Papirkurven i 9Notes, som i app.js: trashedAt sættes og fjernes. Intet slettes permanent herfra. */
import { tjekVejledning } from './vejledning.js';
import { tjekLaas } from './noter.js';
import { nyTid, OpgaveFejl, GYLDIGT_ID } from './opgaver.js';

const ikkeFundet = () => new OpgaveFejl('Der findes ikke en note med det id i 9Notes. '
  + 'Brug vis_noter eller soeg_noter for at finde det rigtige id, eller vis_papirkurv, hvis den ligger i papirkurven.');
function tjekId(id) {
  if (!GYLDIGT_ID.test(String(id ?? ''))) throw ikkeFundet();
}

// Kun noter. En opgave slettes med sletOpgave i opgaver.js, og lister må AI ikke slette.
export async function laegIPapirkurv(lager, { id, vejledning_aftalt } = {}) {
  tjekId(id);
  return lager.ret('notes', id, (note) => {
    if (!note || note.deleted) throw ikkeFundet();
    tjekLaas(note);
    tjekVejledning(vejledning_aftalt, note.html);
    const svar = { i_papirkurv: true, id };
    if (note.trashedAt) return { svar: { ...svar, bemaerkning: 'Den lå allerede i papirkurven.' } };
    return { aendringer: { trashedAt: Date.now(), updatedAt: nyTid(note), ...(note.archivedAt && { archivedAt: null }) }, svar };
  });
}

export async function gendan(lager, { id, vejledning_aftalt } = {}) {
  tjekId(id);
  return lager.ret('notes', id, (note) => {
    if (!note || note.deleted) throw ikkeFundet();
    tjekLaas(note);
    tjekVejledning(vejledning_aftalt, note.html);
    const svar = { gendannet: true, id };
    if (!note.trashedAt) return { svar: { ...svar, bemaerkning: 'Den lå ikke i papirkurven.' } };
    return { aendringer: { trashedAt: null, updatedAt: nyTid(note) }, svar };
  });
}

// Som trashItems i app.js: opgaver i en liste i papirkurven følger listen og vises ikke for sig.
export async function visPapirkurv(lager, { antal } = {}) {
  const n = Math.min(Math.max(Math.trunc(Number(antal) || 20), 1), 50);
  const [noter, opgaver, lister] = await Promise.all([lager.noteHoveder(), lager.alle('tasks'), lager.alle('lists')]);
  const iKurv = (r) => r.trashedAt && !r.deleted;
  const vaek = new Set(lister.filter(iKurv).map((l) => l.id));
  const alle = [
    ...noter.filter(iKurv).map((r) => ['note', r, r.title || 'Ny note']),
    ...lister.filter(iKurv).map((r) => ['liste', r, r.name]),
    ...opgaver.filter((r) => iKurv(r) && !vaek.has(r.listId)).map((r) => ['opgave', r, r.text]),
  ].sort((a, b) => b[1].trashedAt - a[1].trashedAt);
  return {
    indhold: alle.slice(0, n).map(([type, r, navn]) => ({ type, id: r.id, navn, slettet: new Date(r.trashedAt).toISOString() })),
    i_alt: alle.length,
  };
}
