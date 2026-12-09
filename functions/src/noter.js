/* Noter i 9Notes, læst og skrevet direkte i Firestore.
 * En note er en post i users/{uid}/notes/{id} med samme felter som newRecord i app.js
 * ({ id, createdAt, updatedAt, deleted: false }) plus html: notens indhold som HTML.
 * Der er intet titelfelt: appen viser notens første linje som titel. */
import { randomUUID } from 'node:crypto';
import { isLive, OpgaveFejl } from './opgaver.js';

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
export function htmlTilLinjer(html) {
  return String(html ?? '')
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
