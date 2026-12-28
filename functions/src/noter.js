/* Noter i 9Notes, læst og skrevet gennem lager.js (læsbart eller låst).
 * En note er en post med samme felter som newRecord i app.js
 * ({ id, createdAt, updatedAt, deleted: false }) plus html: notens indhold som HTML.
 * Der er intet titelfelt: appen viser notens første linje som titel. */
import { createHash, randomUUID } from 'node:crypto';
import Md from './md.cjs';
import Net from './net.cjs';
import Ai from './ai.cjs';
import { isLive, nyTid, sammeNavn, aendretTekst, tjekUaendret, OpgaveFejl, GYLDIGT_ID } from './opgaver.js';
import { hentAlle, find } from './lister.js';
import { MAKS_NOTE_BYTES } from './lager.js';
import { dag, kortDato } from './tid.js';
import { tjekVejledning } from './vejledning.js';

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

export async function opretNote(lager, { titel, indhold, sektion, vejledning_aftalt } = {}) {
  const title = String(titel ?? '').trim();
  const body = tekstTilHtml(indhold ?? '');
  if (!body) throw new OpgaveFejl('Noten skal have et indhold.');
  // En titel bliver første linje som Overskrift 1, ligesom en ny note i appen.
  const html = (title ? `<h1>${escape(title)}</h1>` : '') + body;
  tjekVejledning(vejledning_aftalt, html);

  const valgt = String(sektion ?? '').trim() ? find(await hentAlle(lager, 'sektion'), 'sektion', sektion) : null;

  // Samme felter som newRecord({ html }) i app.js.
  const now = Date.now();
  const note = { id: randomUUID(), createdAt: now, updatedAt: now, deleted: false, html, by: 'ai', aiEdit: true, ...(valgt && { sectionId: valgt.id }) };
  await lager.opret('notes', note);
  return { oprettet: true, id: note.id, titel: htmlTilLinjer(html)[0], ...(valgt && { sektion: valgt.name }), aendret: aendretTekst(note) };
}

// De nyeste noter først, som i appens liste (fastgjorte noter vises ikke øverst her).
// Arkiverede noter (archivedAt) er gemt væk i appen og vises heller ikke her.
export async function visNoter(lager, { antal } = {}) {
  const n = Math.min(Math.max(Math.trunc(Number(antal) || 10), 1), 50);
  const noter = (await lager.noteHoveder()).filter((note) => isLive(note) && !note.archivedAt);
  return {
    noter: noter
      .sort((a, b) => noteOrder(b) - noteOrder(a))
      .slice(0, n)
      .map((note) => {
        return {
          id: note.id,
          titel: note.title || 'Ny note',
          ...(note.text && { uddrag: note.text }),
          aendret: new Date(note.updatedAt).toISOString(),
          ...(note.pinned && { fastgjort: true }),
        };
      }),
    i_alt: noter.length,
  };
}

/* ---------- Læs og tilføj ---------- */

const ikkeFundet = () => new OpgaveFejl(
  'Noten findes ikke i 9Notes, eller den ligger i papirkurven. Brug vis_noter eller soeg_noter for at finde det rigtige id.');
const arkiveret = () => new OpgaveFejl('Noten er arkiveret og kan ikke ændres der. Hent den tilbage med flyt_note (arkiveret: false) først.');

// Kun et rent dokument-id, så en skråstreg ikke kan pege et andet sted hen i databasen.
function tjekId(id) {
  if (!GYLDIGT_ID.test(String(id ?? ''))) throw ikkeFundet();
}
const titelPaa = (html) => htmlTilLinjer(html)[0] ?? 'Ny note';
function tjekKanRettes(note) {
  if (!note || !isLive(note)) throw ikkeFundet();
  tjekLaas(note);
  if (note.archivedAt) throw arkiveret();
}

/* Kun brugeren kan åbne en note for AI, og kun i appen. Derfor er der intet værktøj til det. */
const LAAST = 'Noten er låst for AI, så intet er ændret. Kun Dennis kan åbne den, med AI-knappen øverst i noten i 9Notes. '
  + 'Du må gerne læse den, og du kan lægge links i den med saet_ai_links.';
export function tjekLaas(note) {
  if (!Ai.mayEdit(note)) throw new OpgaveFejl(LAAST);
}

const laasFelter = (note) => (Ai.mayEdit(note) ? {} : { laast_for_ai: true });

export async function laesNote(lager, { id, format = 'tekst' } = {}) {
  if (!['tekst', 'md'].includes(format)) throw new OpgaveFejl('format skal være "tekst" eller "md".');
  tjekId(id);
  const note = await lager.hent('notes', id);
  if (!note || !isLive(note)) throw ikkeFundet();
  return {
    id: note.id,
    titel: titelPaa(note.html),
    tekst: format === 'md' ? Md.noteToFile(note) : htmlTilLinjer(note.html, { punkter: true }).join('\n'),
    aendret: aendretTekst(note),
    ...(note.archivedAt && { arkiveret: true }),
    ...laasFelter(note),
    ...(note.aiLinks && { ai_links: Ai.linkLines(note.aiLinks) }),
    ...(format === 'md' && !kanVaereMd(note) && { bemaerkning: IKKE_MD }),
  };
}

/* Hvor "top" er: lige efter det første element på øverste niveau, der har tekst, dvs.
 * notens første linje (titlen). Er det en liste eller tabel, kommer det nye efter hele
 * elementet, så HTML'en forbliver gyldig. Står titlen som løs tekst, er det efter første <br>. */
const TAG = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][\w-]*)(?:[^>"']|"[^"]*"|'[^']*')*?(\/?)>/g;
const TOMME_TAGS = /^(br|img|hr|input|meta|link|wbr|col|source|area|base|embed|track|param)$/i;
const alleTags = (html) => html.matchAll(new RegExp(TAG)); // en ny regex: matchAll begynder ellers ved TAG.lastIndex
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

const kib = (n) => String(Math.ceil(n / 1024)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');

async function tjekStorrelse(lager, note) {
  const storrelse = await lager.storrelse(note);
  if (storrelse <= MAKS_NOTE_BYTES) return;
  throw new OpgaveFejl(`Noten bliver for stor: ${kib(storrelse)} KiB efter ændringen, og 9Notes kan højst gemme `
    + `${kib(MAKS_NOTE_BYTES)} KiB i én note. Intet er ændret. Opret en ny note med opret_note i stedet, eller tilføj mindre tekst.`);
}

/* Tilføjer tekst til en note uden at ændre det, der står i forvejen: den gamle HTML skæres
 * kun over ét sted, og det nye sættes ind imellem. Kun html og updatedAt skrives, i en
 * transaktion, så en samtidig rettelse fra appen ikke går tabt. */
export async function tilfoejTilNote(lager, { id, indhold, placering = 'top', vejledning_aftalt } = {}) {
  if (!['top', 'bund'].includes(placering)) throw new OpgaveFejl('placering skal være "top" eller "bund".');
  tjekId(id);
  const ny = tekstTilHtml(indhold ?? '');
  if (!ny) throw new OpgaveFejl('Der er ikke noget at tilføje.');

  return lager.ret('notes', id, async (note) => {
    tjekKanRettes(note);
    const gammel = String(note.html ?? '');
    const i = placering === 'bund' ? gammel.length : efterTitel(gammel);
    const html = gammel.slice(0, i) + ny + gammel.slice(i);
    tjekVejledning(vejledning_aftalt, gammel, html);
    const efter = { ...note, html, updatedAt: nyTid(note) };
    await tjekStorrelse(lager, efter);
    return { aendringer: { html, updatedAt: efter.updatedAt }, svar: { tilfoejet: true, id: note.id, titel: titelPaa(html), placering, aendret: aendretTekst(efter) } };
  });
}

/* ---------- Ret ---------- */

/* Md.normalize pakker ukendte tags ud og fjerner attributter uden at sige det, så det tjekkes her.
 * span, font og udseende (style, class) fjerner appen også selv, når en note rettes. */
const KENDTE_TAGS = /^(p|div|h[1-4]|b|i|u|br|ul|ol|li|table|tbody|tr|td|span|font)$/i;
const UDSEENDE = /\s+(style|class|dir|lang|color|face|size)(\s*=\s*("[^"]*"|'[^']*'|[^\s"'<>]+))?/gi;
const IKKE_MD = 'Noten har noget, der ikke kan skrives som md, fx et billede, et link eller flettede celler. '
  + 'ret_note kan derfor ikke rette den uden at ødelægge det. Brug tilfoej_til_note til at skrive videre i den.';

function kanVaereMd(note) {
  const html = String(note.html ?? '');
  for (const [hele, slut, navn] of alleTags(html)) {
    if (!navn) continue; // kommentar
    if (!KENDTE_TAGS.test(navn)) return false;
    if (!slut && !/^<[\w-]+\s*\/?>$/.test(hele.replace(UDSEENDE, ''))) return false;
  }
  const igen = Md.fileToNote(Md.noteToFile(note));
  return Md.normalize(igen.html) === Md.normalize(html) && String(igen.frontmatter ?? '').trimEnd() === String(note.frontmatter ?? '').trimEnd();
}

// Sætter tekst i slutningen af notens første linje, dvs. titlen.
const NY_LINJE = /^(br|p|div|h[1-6]|ul|ol|li|table|tbody|thead|tr|td|th)$/i;
function efterFoersteLinje(html, tekst) {
  let fra = 0;
  let iTitlen = false;
  for (const m of alleTags(html)) {
    iTitlen ||= harTekst(html.slice(fra, m.index));
    if (iTitlen && NY_LINJE.test(m[2] ?? '')) return html.slice(0, m.index) + escape(tekst) + html.slice(m.index);
    fra = m.index + m[0].length;
  }
  return iTitlen || harTekst(html.slice(fra)) ? html + escape(tekst) : `<h1>Ny note${escape(tekst)}</h1>${html}`;
}

/* Noten, som den så ud før Claudes første rettelse den dag. Id'et er udledt af note og dato, så der
 * højst kommer én, og den er en helt almindelig note i papirkurven. */
function kopiAf(note, nu) {
  const h = createHash('sha256').update(`foer-rettelse/${note.id}/${dag(nu)}`).digest('hex');
  const id = [h.slice(0, 8), h.slice(8, 12), h.slice(12, 16), h.slice(16, 20), h.slice(20, 32)].join('-');
  const { pinned, order, ...felter } = note;
  return { ...felter, id, createdAt: nu, updatedAt: nu, trashedAt: nu, html: efterFoersteLinje(String(note.html ?? ''), ` (før Claudes rettelse ${kortDato(nu)})`) };
}

const linjeskift = (s) => String(s ?? '').replace(/\r\n?/g, '\n');
const blodt = (s) => s.replaceAll('\u00a0', ' '); // samme længde, så pladserne passer

/* Erstatter ét stykke af notens md-tekst. Resten af noten går gennem md og tilbage, og det er
 * på forhånd kontrolleret, at den ikke ændrer sig af det. */
export async function retNote(lager, { id, aendret, gammel, ny, vejledning_aftalt } = {}) {
  tjekId(id);
  const [fra, til] = [linjeskift(gammel), linjeskift(ny)];
  if (!fra) throw new OpgaveFejl('Angiv den tekst, der skal erstattes, i gammel.');
  if (fra === til) throw new OpgaveFejl('Den gamle og den nye tekst er ens.');

  let titelFoer;
  const svar = await lager.ret('notes', id, async (note, hent) => {
    tjekKanRettes(note);
    titelFoer = Md.title(note.html);
    tjekUaendret(note, aendret, 'laes_note');
    if (!kanVaereMd(note)) throw new OpgaveFejl(IKKE_MD);

    const md = Md.noteToFile(note);
    const steder = [];
    for (let i = blodt(md).indexOf(blodt(fra)); i >= 0; i = blodt(md).indexOf(blodt(fra), i + 1)) steder.push(i);
    if (!steder.length) throw new OpgaveFejl('Teksten i gammel findes ikke i noten. Den skal være præcis som i laes_note med format "md", også tegn som ** og #.');
    if (steder.length > 1) throw new OpgaveFejl(`Teksten i gammel findes ${steder.length} steder i noten. Tag mere af teksten omkring med, så den kun findes ét sted.`);

    const rettet = Md.fileToNote(md.slice(0, steder[0]) + til + md.slice(steder[0] + fra.length));
    tjekVejledning(vejledning_aftalt, note.html, rettet.html);
    if (!harTekst(rettet.html)) throw new OpgaveFejl('Noten ville blive tom. Brug laeg_i_papirkurv, hvis den skal væk.');
    const nu = Date.now();
    const aendringer = { html: rettet.html, updatedAt: nyTid(note) };
    if (String(rettet.frontmatter ?? '').trimEnd() !== String(note.frontmatter ?? '').trimEnd()) aendringer.frontmatter = rettet.frontmatter;
    const efter = { ...note, ...aendringer };
    const kopi = kopiAf(note, nu);
    await tjekStorrelse(lager, efter);
    await tjekStorrelse(lager, kopi);
    const findes = await hent('notes', kopi.id);
    return {
      aendringer,
      nye: findes ? [] : [['notes', kopi]],
      svar: { rettet: true, id, titel: titelPaa(efter.html), aendret: aendretTekst(efter), kopi_foer_rettelse: kopi.id },
    };
  });
  const bemaerkning = await gamleLinks(lager, id, titelFoer, svar.titel);
  return { ...svar, ...(bemaerkning && { bemaerkning }) };
}

/* ---------- Links mellem noter ---------- */

const linknet = (noter) => Net.build(noter.filter(isLive).map(Ai.withLinks), { titleOf: Md.title });

// Noten er allerede rettet, så en fejl her må ikke ligne en mislykket rettelse.
async function gamleLinks(lager, id, foer, nu) {
  if (!Net.key(foer) || Net.key(foer) === Net.key(nu)) return null;
  try {
    const net = linknet(await lager.alle('notes'));
    if (net.ids(foer).length) return null; // en anden note har den titel
    const n = net.linkingTo(foer).filter((x) => x !== id).length;
    return n ? `${n === 1 ? '1 note linker' : `${n} noter linker`} stadig til "${foer}". Spørg Dennis, om linkene skal rettes til den nye titel.` : null;
  } catch { return null; }
}

// Hvilke noter en note linker til med [[Titel]], og hvilke der linker til den.
export async function visLinks(lager, { id } = {}) {
  tjekId(id);
  const noter = await lager.alle('notes');
  const efterId = new Map(noter.map((n) => [n.id, n]));
  const note = efterId.get(id);
  if (!note || !isLive(note)) throw ikkeFundet();
  const net = linknet(noter);
  const kort = (x) => ({ id: x, titel: titelPaa(efterId.get(x).html) });
  const arkiv = (x) => (efterId.get(x).archivedAt ? { arkiveret: true } : {});
  return {
    ...kort(id),
    linker_til: net.links(id).map((link) => ({ link, noter: net.ids(link).map((x) => ({ ...kort(x), ...arkiv(x) })) })),
    naevnt_i: net.mentions(id).map((m) => ({ ...kort(m.id), tekst: m.text, ...arkiv(m.id) })),
  };
}

/* AI's egne links i en note, også en låst: de står i et felt for sig, og brugerens tekst røres ikke.
 * Listen erstatter den, der er der, og en tom liste fjerner den. */
export async function saetAiLinks(lager, { id, aendret, links } = {}) {
  tjekId(id);
  if (!Array.isArray(links)) throw new OpgaveFejl('links skal være en liste.');
  const net = linknet(await lager.alle('notes'));
  const linjer = links.map(({ titel, forklaring }) => {
    const mangler = !net.ids(String(titel ?? '')).length;
    if (mangler) throw new OpgaveFejl(`Der er ingen note med titlen "${String(titel ?? '').trim()}". Intet er ændret. Find titlen med soeg_noter.`);
    const hvorfor = String(forklaring ?? '').replace(/\s+/g, ' ').trim();
    return `[[${Net.name(titel)}]]${hvorfor ? `: ${hvorfor}` : ''}`;
  });
  const aiLinks = Ai.parseLinks(linjer.join('\n'));
  if (aiLinks === null) throw new OpgaveFejl('Der er for mange links, eller en forklaring er for lang. Intet er ændret.');
  return lager.ret('notes', id, async (note) => {
    if (!note || !isLive(note)) throw ikkeFundet();
    if (note.archivedAt) throw new OpgaveFejl('Noten er arkiveret. Intet er ændret.');
    tjekUaendret(note, aendret, 'laes_note');
    const ens = (note.aiLinks ?? '') === aiLinks;
    // order: noten beholder sin plads på listen, for dens tekst er den samme.
    const efter = ens ? note : { ...note, aiLinks, order: noteOrder(note), updatedAt: nyTid(note) };
    await tjekStorrelse(lager, efter);
    return {
      ...(!ens && { aendringer: { aiLinks, order: efter.order, updatedAt: efter.updatedAt } }),
      svar: { gemt: true, id, titel: titelPaa(note.html), ai_links: Ai.linkLines(aiLinks), aendret: aendretTekst(efter) },
    };
  });
}

/* ---------- Flyt og søg ---------- */

export async function flytNote(lager, { id, sektion, arkiveret: arkiv, vejledning_aftalt } = {}) {
  tjekId(id);
  if (sektion === undefined && arkiv === undefined) throw new OpgaveFejl('Angiv en sektion eller arkiveret.');
  const alle = await hentAlle(lager, 'sektion');
  let valgt;
  if (sektion !== undefined) {
    const uden = !sektion.trim() || (sammeNavn(sektion, 'Uden sektion') && !alle.some((s) => sammeNavn(s.name, sektion)));
    valgt = uden ? null : find(alle, 'sektion', sektion);
  }
  return lager.ret('notes', id, async (note, hent) => {
    if (!note || !isLive(note)) throw ikkeFundet();
    tjekLaas(note);
    if (valgt) {
      const s = await hent('sections', valgt.id);
      if (!s || !isLive(s)) throw new OpgaveFejl('Sektionen er lige blevet slettet. Intet er ændret.');
    }
    tjekVejledning(vejledning_aftalt, note.html);
    const felter = {};
    if (valgt !== undefined && (note.sectionId ?? null) !== (valgt?.id ?? null)) felter.sectionId = valgt?.id ?? null;
    if (arkiv !== undefined && !!note.archivedAt !== arkiv) felter.archivedAt = arkiv ? Date.now() : null;
    const aendringer = Object.keys(felter).length ? { ...felter, updatedAt: nyTid(note) } : undefined;
    const efter = { ...note, ...aendringer };
    return {
      aendringer,
      svar: {
        flyttet: !!aendringer, id, titel: titelPaa(note.html),
        sektion: alle.find((s) => s.id === efter.sectionId)?.name ?? 'Uden sektion',
        arkiveret: !!efter.archivedAt, aendret: aendretTekst(efter),
      },
    };
  });
}

const UDDRAG = 200;
const smaa = (s) => s.toLocaleLowerCase('da');

// Noter, hvor alle ordene findes et sted i teksten. Store og små bogstaver er ens.
export async function soegNoter(lager, { ord, arkiverede = false, antal } = {}) {
  const dele = smaa(String(ord ?? '')).split(/\s+/).filter(Boolean);
  if (!dele.length) throw new OpgaveFejl('Skriv mindst ét ord at søge efter.');
  const n = Math.min(Math.max(Math.trunc(Number(antal) || 10), 1), 50);
  const [noter, sektioner] = await Promise.all([lager.alle('notes'), hentAlle(lager, 'sektion')]);
  const fundet = noter
    .filter((note) => isLive(note) && (arkiverede || !note.archivedAt))
    .map((note) => ({ note, tekst: htmlTilLinjer(note.html).join(' ') }))
    .filter(({ note, tekst }) => { const s = smaa(`${note.frontmatter ?? ''} ${tekst}`); return dele.every((d) => s.includes(d)); })
    .sort((a, b) => noteOrder(b.note) - noteOrder(a.note));
  return {
    noter: fundet.slice(0, n).map(({ note, tekst }) => {
      const start = Math.max(0, smaa(tekst).indexOf(dele[0]) - UDDRAG / 4);
      const stykke = tekst.slice(start, start + UDDRAG);
      const sektion = sektioner.find((s) => s.id === note.sectionId)?.name;
      return {
        id: note.id, titel: titelPaa(note.html),
        uddrag: `${start ? '…' : ''}${stykke}${start + UDDRAG < tekst.length ? '…' : ''}`,
        ...(sektion && { sektion }), ...(note.archivedAt && { arkiveret: true }), ...laasFelter(note), aendret: aendretTekst(note),
      };
    }),
    i_alt: fundet.length,
  };
}
