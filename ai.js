/* Låsen for AI: hvad AI må i en note, og hvordan det står i md-filen. Reglen ligger i noten
 * (aiEdit); mærket i filen er kun et skilt. Rene funktioner uden DOM.
 * functions/src/ai.cjs er en kopi til broen. */
(function (root) {
  const node = typeof module !== 'undefined' && module.exports;
  // Broens kopier hedder .cjs; dér er den slags filer.
  const load = (name) => { try { return require(`./${name}.cjs`); } catch { return require(`./${name}.js`); } };
  const Md = node ? load('md') : root.Md;
  const Net = node ? load('net') : root.Net;

  // Mangler feltet, er noten låst: kun brugeren kan åbne den.
  const mayEdit = (note) => note.aiEdit === true;

  /* ---------- AI's links ----------
   * Én linje pr. link: "[[Titel]]: forklaring". */
  const MAX_LINKS = 100;
  const MAX_LINE = 400;
  const linkLines = (links) => String(links ?? '').split('\n').filter(Boolean);
  // Linjerne som tekst, eller null, hvis noget ikke er et link.
  function parseLinks(text) {
    const lines = String(text ?? '').split(/\r?\n/).map((l) => l.replace(/^\s*[-*+]\s+/, '').trim()).filter(Boolean);
    const ok = lines.length <= MAX_LINKS && lines.every((l) => l.length <= MAX_LINE && Net.find(l)[0]?.start === 0);
    return ok ? [...new Set(lines)].join('\n') : null;
  }
  const escape = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  // Noten med AI's links som tekst, til oversigten over links (Net.build).
  const withLinks = (note) => (note.aiLinks
    ? { ...note, html: String(note.html || '') + linkLines(note.aiLinks).map((l) => `<p>${escape(l)}</p>`).join('') } : note);
  const renameLinks = (links, from, to) => Net.decode(Net.rename(escape(links), from, to));

  /* ---------- Filen ---------- */
  const MARK = '9notes-ai: read-only (låst for AI, ændringer bliver ikke gemt)';
  const MARK_RE = /^9notes-ai:.*\n/m;
  const OPEN = '<!-- 9notes:links-fra-ai -->', CLOSE = '<!-- /9notes:links-fra-ai -->';
  const PART_RE = new RegExp(`(^|\\n)\\s*${OPEN}[ \\t]*\\n([\\s\\S]*?)${CLOSE}\\s*$`);

  const addMark = (frontmatter, locked) => (!locked ? frontmatter || null
    : frontmatter ? frontmatter.replace('---\n', `---\n${MARK}\n`) : `---\n${MARK}\n---\n`);
  function addLinks(text, links) {
    const lines = linkLines(links);
    return lines.length ? `${text}${!text || text.endsWith('\n') ? '' : '\n'}\n${OPEN}\n${lines.map((l) => `- ${l}\n`).join('')}${CLOSE}\n` : text;
  }
  const toFile = (note, locked) => addLinks(Md.noteToFile({ html: note.html, frontmatter: addMark(note.frontmatter, locked) }), note.aiLinks);

  /* Filens tekst med nyt mærke og nye links. Resten bliver, som den er skrevet i filen, også når
   * 9Notes selv ville have sat den op på en anden måde. */
  function retag(text, note, locked) {
    const crlf = /\r\n/.test(text);
    const { rest } = splitLinks(clean(text));
    const { frontmatter } = Md.splitFrontmatter(rest);
    const body = frontmatter ? rest.slice(rest.indexOf(frontmatter) + frontmatter.length) : rest;
    const next = addLinks((addMark(dropMark(frontmatter), locked) || '') + body, note.aiLinks);
    return (/^\uFEFF/.test(text) ? '\uFEFF' : '') + (crlf ? next.replace(/\n/g, '\r\n') : next);
  }

  /* { html, frontmatter, aiLinks, marked }: noten uden mærket og AI's links. Er der andet end links i
   * delen, bliver den stående i teksten, så intet forsvinder uden at kunne ses. */
  function fromFile(text) {
    const { rest, links } = splitLinks(clean(text));
    const note = Md.fileToNote(rest);
    const marked = !!note.frontmatter && MARK_RE.test(note.frontmatter);
    return { ...note, frontmatter: dropMark(note.frontmatter), aiLinks: links, marked };
  }
  const clean = (text) => String(text || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  function splitLinks(text) {
    const part = PART_RE.exec(text);
    const links = part && parseLinks(part[2]);
    if (!part || links === null) return { rest: text, links: '' };
    return { rest: part.index ? `${text.slice(0, part.index).trimEnd()}\n` : '', links };
  }
  // Er der ikke andet end mærket, eller er kun mærket slettet, er der ingen frontmatter tilbage.
  function dropMark(frontmatter) {
    if (!frontmatter) return null;
    const left = frontmatter.replace(MARK_RE, '');
    return /^---\n---\n*$/.test(left) ? null : left;
  }

  const Ai = { MARK, OPEN, CLOSE, mayEdit, linkLines, parseLinks, withLinks, renameLinks, toFile, fromFile, retag };
  if (node) module.exports = Ai;
  else root.Ai = Ai;
})(typeof self !== 'undefined' ? self : this);
