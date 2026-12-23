/* Papirkurven i 9Notes, som i app.js: trashedAt sættes og fjernes. Intet slettes permanent herfra. */
import { tjekVejledning } from './vejledning.js';
import { isLive, nyTid, OpgaveFejl, GYLDIGT_ID } from './opgaver.js';

const STORES = { note: 'notes', opgave: 'tasks', liste: 'lists' };

function tjek(type, id) {
  if (!Object.hasOwn(STORES, type)) throw new OpgaveFejl('type skal være "note", "opgave" eller "liste".');
  if (!GYLDIGT_ID.test(String(id ?? ''))) throw ikkeFundet(type);
}
const ikkeFundet = (type) => new OpgaveFejl(`Der findes ikke en ${type} med det id i 9Notes. `
  + `Brug ${type === 'note' ? 'vis_noter eller soeg_noter' : 'vis_opgaver'} for at finde det rigtige id, eller vis_papirkurv, hvis den ligger i papirkurven.`);

export async function laegIPapirkurv(lager, { type, id, vejledning_aftalt } = {}) {
  tjek(type, id);
  return lager.ret(STORES[type], id, (rec) => {
    if (!rec || rec.deleted) throw ikkeFundet(type);
    const svar = { i_papirkurv: true, type, id };
    if (type === 'note') tjekVejledning(vejledning_aftalt, rec.html);
    if (rec.trashedAt) return { svar: { ...svar, bemaerkning: 'Den lå allerede i papirkurven.' } };
    return { aendringer: { trashedAt: Date.now(), updatedAt: nyTid(rec), ...(rec.archivedAt && { archivedAt: null }) }, svar };
  });
}

export async function gendan(lager, { type, id, vejledning_aftalt } = {}) {
  tjek(type, id);
  return lager.ret(STORES[type], id, async (rec, hent) => {
    if (!rec || rec.deleted) throw ikkeFundet(type);
    const svar = { gendannet: true, type, id };
    if (type === 'note') tjekVejledning(vejledning_aftalt, rec.html);
    if (type === 'opgave' && rec.listId) {
      const liste = await hent('lists', rec.listId);
      if (liste && !isLive(liste)) svar.bemaerkning = `Listen "${liste.name}" ligger i papirkurven, så opgaven kan først ses, når listen også gendannes (id ${liste.id}).`;
    }
    if (!rec.trashedAt) return { svar: { ...svar, bemaerkning: 'Den lå ikke i papirkurven.' } };
    return { aendringer: { trashedAt: null, updatedAt: nyTid(rec) }, svar };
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
