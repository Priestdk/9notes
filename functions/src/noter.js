/* Noter i 9Notes, læst og skrevet direkte i Firestore.
 * En note er en post i users/{uid}/notes/{id} med samme felter som newRecord i app.js
 * ({ id, createdAt, updatedAt, deleted: false }) plus html: notens indhold som HTML.
 * Der er intet titelfelt: appen viser notens første linje som titel. */
import { randomUUID } from 'node:crypto';
import { isLive, OpgaveFejl, GYLDIGT_ID } from './opgaver.js';

const col = (db, uid) => db.collection('users').doc(uid).collection('notes');
const noteOrder = (n) => n.order ?? n.updatedAt; // samme rækkefølge som i appen

const escape = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const PUNKT = /^\s*[-*•]\s+/;

/* Ren tekst bliver til de samme tags, editoren selv laver: hver linje et <p>,
 * linjer der starter med "- " eller "* " en punktopstilling. Tomme linjer udelades. */
export function tekstTilHtml(tekst) {
  let html = '';
  let iListe = false;
  for (const linje of String(tekst).split(/\r?\n/)) {
    const punkt = PUNKT.test(linje);
    if (iListe && !punkt) { html += '</ul>'; iListe = false; }
    if (!linje.trim()) continue;
    if (punkt) {
      if (!iListe) { html += '<ul>'; iListe = true; }
      html += `<li>${escape(linje.replace(PUNKT, '').trim())}</li>`;
    } else html += `<p>${escape(linje.trim())}</p>`;
  }
  return iListe ? `${html}</ul>` : html;
}

// Notens linjer som tekst, på samme måde som textLines i app.js.
// Med { punkter: true } starter hvert punkt i en liste med "- ", som i tekstTilHtml.
export function htmlTilLinjer(html, { punkter = false } = {}) {
  let s = String(html ?? '');
  if (punkter) s = s.replace(/<li\b[^>]*>/gi, '$&- ');
  return s
    .replace(/<(ul|ol|tr)\b/gi, '\n$&')
    .replace(/<\/(p|h[1-6]|li|div)>|<br\s*\/?>/gi, '$&\n')
    .replace(/<\/td>/gi, '$& ')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .split('\n').map((s) => s.trim()).filter(Boolean);
}

export async function opretNote(db, uid, { titel, indhold } = {}) {
  const title = String(titel ?? '').trim();
  const body = tekstTilHtml(indhold ?? '');
  if (!body) throw new OpgaveFejl('Noten skal have et indhold.');
  // En titel bliver første linje som Overskrift 1, ligesom en ny note i appen.
  const html = (title ? `<h1>${escape(title)}</h1>` : '') + body;

  // Samme felter som newRecord({ html }) i app.js.
  const now = Date.now();
  const note = { id: randomUUID(), createdAt: now, updatedAt: now, deleted: false, html };
  await col(db, uid).doc(note.id).create(note);
  return { oprettet: true, id: note.id, titel: htmlTilLinjer(html)[0] };
}

// De nyeste noter først, som i appens liste (fastgjorte noter vises ikke øverst her).
// Arkiverede noter (archivedAt) er gemt væk i appen og vises heller ikke her.
export async function visNoter(db, uid, { antal } = {}) {
  const n = Math.min(Math.max(Math.trunc(Number(antal) || 10), 1), 50);
  const noter = (await col(db, uid).get()).docs.map((d) => d.data()).filter((note) => isLive(note) && !note.archivedAt);
  return {
    noter: noter
      .sort((a, b) => noteOrder(b) - noteOrder(a))
      .slice(0, n)
      .map((note) => {
        const [titel = 'Ny note', ...rest] = htmlTilLinjer(note.html);
        const uddrag = rest.join(' ');
        return {
          id: note.id,
          titel,
          ...(uddrag && { uddrag: uddrag.length > 160 ? `${uddrag.slice(0, 159)}…` : uddrag }),
          aendret: new Date(note.updatedAt).toISOString(),
          ...(note.pinned && { fastgjort: true }),
        };
      }),
    i_alt: noter.length,
  };
}

/* ---------- Læs og tilføj ---------- */

const ikkeFundet = () => new OpgaveFejl(
  'Noten findes ikke i 9Notes, eller den er arkiveret eller ligger i papirkurven. Brug vis_noter for at finde det rigtige id.');

// Kun et rent dokument-id, så en skråstreg ikke kan pege et andet sted hen i databasen.
function noteRef(db, uid, id) {
  if (!GYLDIGT_ID.test(String(id ?? ''))) throw ikkeFundet();
  return col(db, uid).doc(id);
}
const brugbar = (note) => note && isLive(note) && !note.archivedAt;

export async function laesNote(db, uid, { id } = {}) {
  const snap = await noteRef(db, uid, id).get();
  const note = snap.exists ? snap.data() : null;
  if (!brugbar(note)) throw ikkeFundet();
  const linjer = htmlTilLinjer(note.html, { punkter: true });
  return {
    id: note.id,
    titel: htmlTilLinjer(note.html)[0] ?? 'Ny note',
    tekst: linjer.join('\n'),
    aendret: new Date(note.updatedAt).toISOString(),
  };
}

/* Hvor "top" er: lige efter det første element på øverste niveau, der har tekst, dvs.
 * notens første linje (titlen). Er det en liste eller tabel, kommer det nye efter hele
 * elementet, så HTML'en forbliver gyldig. Står titlen som løs tekst, er det efter første <br>. */
const TAG = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][\w-]*)(?:[^>"']|"[^"]*"|'[^']*')*?(\/?)>/g;
const TOMME_TAGS = /^(br|img|hr|input|meta|link|wbr|col|source|area|base|embed|track|param)$/i;
const harTekst = (html) => htmlTilLinjer(html).length > 0;

export function efterTitel(html) {
  let dybde = 0;
  let start = 0; // hvor det aktuelle element på øverste niveau begyndte
  let m;
  TAG.lastIndex = 0;
  while ((m = TAG.exec(html))) {
    const [hele, slut, navn, selvlukket] = m;
    const efter = m.index + hele.length;
    if (dybde === 0 && harTekst(html.slice(start, m.index))) {
      // Løs tekst før et tag: titlen slutter ved første <br> eller ved et nyt element.
      if (/^br$/i.test(navn ?? '')) return efter;
      if (navn && !slut) return m.index;
    }
    if (!navn) continue; // kommentar
    if (slut) dybde = Math.max(0, dybde - 1);
    else if (!TOMME_TAGS.test(navn) && !selvlukket) {
      if (dybde === 0) start = m.index;
      dybde += 1;
      continue;
    }
    if (dybde === 0) {
      if (harTekst(html.slice(start, efter))) return efter;
      start = efter;
    }
  }
  return html.length;
}

/* Firestores egen opgørelse af et dokuments størrelse: navnet på dokumentet plus hvert felt.
 * https://firebase.google.com/docs/firestore/storage-size */
export const MAKS_NOTE_BYTES = 1024 * 1024;
const bytes = (s) => Buffer.byteLength(String(s), 'utf8') + 1;
function vaerdiStorrelse(v) {
  if (v === null || v === undefined || typeof v === 'boolean') return 1;
  if (typeof v === 'number') return 8;
  if (typeof v === 'string') return bytes(v);
  if (Array.isArray(v)) return v.reduce((sum, x) => sum + vaerdiStorrelse(x), 0);
  return Object.entries(v).reduce((sum, [k, x]) => sum + bytes(k) + vaerdiStorrelse(x), 0);
}
export const dokumentStorrelse = (sti, data) =>
  sti.split('/').reduce((sum, del) => sum + bytes(del), 16) + vaerdiStorrelse(data) + 32;

const kib = (n) => String(Math.ceil(n / 1024)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');

/* Tilføjer tekst til en note uden at ændre det, der står i forvejen: den gamle HTML skæres
 * kun over ét sted, og det nye sættes ind imellem. Kun html og updatedAt skrives, i en
 * transaktion, så en samtidig rettelse fra appen ikke går tabt. */
export async function tilfoejTilNote(db, uid, { id, indhold, placering = 'top' } = {}) {
  if (!['top', 'bund'].includes(placering)) throw new OpgaveFejl('placering skal være "top" eller "bund".');
  const ref = noteRef(db, uid, id);
  const ny = tekstTilHtml(indhold ?? '');
  if (!ny) throw new OpgaveFejl('Der er ikke noget at tilføje.');

  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const note = snap.exists ? snap.data() : null;
    if (!brugbar(note)) throw ikkeFundet();
    const gammel = String(note.html ?? '');
    const i = placering === 'bund' ? gammel.length : efterTitel(gammel);
    const html = gammel.slice(0, i) + ny + gammel.slice(i);
    const updatedAt = Math.max(Date.now(), (note.updatedAt ?? 0) + 1); // nyeste vinder i sync.js

    const storrelse = dokumentStorrelse(ref.path ?? `users/${uid}/notes/${id}`, { ...note, html, updatedAt });
    if (storrelse > MAKS_NOTE_BYTES) {
      throw new OpgaveFejl(`Noten bliver for stor: ${kib(storrelse)} KiB efter tilføjelsen, og 9Notes kan højst gemme `
        + `${kib(MAKS_NOTE_BYTES)} KiB i én note. Intet er ændret. Opret en ny note med opret_note i stedet, eller tilføj mindre tekst.`);
    }
    tx.update(ref, { html, updatedAt });
    return { tilfoejet: true, id: note.id, titel: htmlTilLinjer(html)[0] ?? 'Ny note', placering };
  });
}
