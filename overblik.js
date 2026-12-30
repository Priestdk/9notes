/* Overblik: noten "Briefing" vist som kort, ét for hver overskrift. Rene funktioner uden DOM.
 * Noten er en almindelig note. [[opgave:<id>|tekst]] peger på en opgave, så den kan krydses af her. */
(function (root) {
  const Net = typeof module !== 'undefined' && module.exports ? require('./net.js') : root.Net;
  const TITLE = 'Briefing';
  const LOG = 'Ændringslog'; // her står, hvad der er oprettet og rettet, og hvor meget der er læst
  const URGENT = ['virker ikke', 'not working'];
  const SOURCES = ['forbindelser', 'connections']; // bliver til kortet med kilderne, se parse
  const KEEP = ['husk', 'remember']; // her kan linjer uden en opgave også krydses af
  const TAG_RE = /<(\/?)([a-zA-Z][\w-]*)(?:[^>"']|"[^"]*"|'[^']*')*>/g;

  // Opgavens id i et links mål, ellers null.
  const taskId = (target) => /^\s*opgave:\s*([\w-]+)\s*$/i.exec(target || '')?.[1] ?? null;

  // Er der flere med titlen, gælder den nyeste.
  const find = (notes, titleOf, title = TITLE) => notes
    .filter((n) => !n.deleted && !n.trashedAt && !n.archivedAt && Net.key(titleOf(n.html)) === Net.key(title))
    .sort((a, b) => b.updatedAt - a.updatedAt)[0] || null;

  // Notens linjer: { tag: 'h1' … 'h6' | 'li' | 'p', text, strong }, hvor strong er det fremhævede i starten.
  // Et punkt uden underpunkter har også cut: [fra, til], dets plads i noten.
  function lines(html) {
    const out = [];
    const items = [];
    let text = '', strong = '', bold = 0, head = '', pos = 0;
    const flush = () => {
      const t = text.replace(/\s+/g, ' ').trim();
      if (t) out.push({ tag: head || (items.length ? 'li' : 'p'), text: t, strong: strong.replace(/\s+/g, ' ').trim() });
      text = strong = '';
    };
    const add = (raw) => {
      const t = Net.decode(raw);
      if (bold && !(text.trim() && text.trim() !== strong.trim())) strong += t;
      text += t;
    };
    const src = String(html || '').replace(/<!--[\s\S]*?-->/g, (c) => ' '.repeat(c.length));
    for (const m of src.matchAll(TAG_RE)) {
      add(src.slice(pos, m.index));
      pos = m.index + m[0].length;
      const tag = m[2].toLowerCase(), end = !!m[1];
      if (tag === 'b' || tag === 'strong') { bold = Math.max(0, bold + (end ? -1 : 1)); continue; }
      if (!/^(h[1-6]|p|li|ul|ol|br|div|table|tbody|tr|td)$/.test(tag)) continue;
      flush();
      if (tag === 'li' && !end) {
        if (items.length) items.at(-1).parent = true;
        items.push({ from: m.index, line: out.length });
      } else if (tag === 'li' && items.length) {
        const it = items.pop();
        if (!it.parent && out.length === it.line + 1) out[it.line].cut = [it.from, pos];
      }
      if (/^h[1-6]$/.test(tag)) head = end ? '' : tag;
    }
    add(src.slice(pos));
    flush();
    return out;
  }

  // Teksten delt ved links: [{ text }, { text, target }].
  function parts(text) {
    const out = [];
    let pos = 0;
    for (const l of Net.find(text)) {
      if (l.start > pos) out.push({ text: text.slice(pos, l.start) });
      out.push({ text: text.slice(l.from, l.to).trim(), target: l.target });
      pos = l.end;
    }
    if (pos < text.length) out.push({ text: text.slice(pos) });
    return out;
  }

  // "Ons 6/5 kl. 12-15: frokost" → tid og tekst.
  const WHEN_RE = /^(?=[^:]*\d)((?:\p{L}{2,8}\.? )?(?:\d{1,2}\/\d{1,2})?(?: ?kl\. ?\d[\d.]*(?: ?[-–] ?\d[\d.]*)?)?): +(?=\S)/u;
  function row(l) {
    const m = WHEN_RE.exec(l.text);
    const list = parts(m ? l.text.slice(m[0].length) : l.text);
    const task = list.map((p) => taskId(p.target)).find(Boolean);
    return { kind: /^h/.test(l.tag) ? 'head' : l.tag, when: m ? m[1].trim() : '', parts: list, ...(task && { task }) };
  }

  /* { date, meta, cards: [{ title, urgent, first, wide, short, rows }], sources: [{ name, ok }] }. hidden(id): om linjen med den
   * opgave skal udelades. En række har task (opgavens id) eller cut (kan fjernes, se remove), når den
   * kan krydses af. */
  function parse(html, hidden = () => false) {
    const all = lines(html);
    if (all[0]?.tag === 'h1') all.shift();
    let date = '', meta = '';
    if (all[0]?.tag === 'p') {
      const { text, strong } = all.shift();
      date = strong || text;
      meta = strong ? text.slice(strong.length).replace(/^[\s,.:;–-]+/, '') : '';
    }
    let cards = [];
    const sources = [];
    let inSources = false;
    for (const l of all) {
      if (l.tag === 'h1' || l.tag === 'h2') inSources = SOURCES.includes(Net.key(l.text));
      if (inSources) {
        const m = /^([^:]+): *(\S.*)$/.exec(l.text); // "Google Kalender: virker"
        if (m) sources.push({ name: m[1].trim(), ok: !URGENT.some((u) => Net.key(m[2]).startsWith(u)) });
        continue;
      }
      if (l.tag === 'h1' || l.tag === 'h2') { cards.push({ title: l.text, rows: [], size: 0 }); continue; }
      if (!cards.length) cards.push({ title: '', rows: [], size: 0 });
      const c = cards.at(-1);
      const x = row(l);
      if (x.task && hidden(x.task)) continue;
      if (!x.task && l.cut && KEEP.includes(Net.key(c.title))) x.cut = l.cut;
      c.rows.push(x);
      c.size += x.when.length + x.parts.reduce((n, p) => n + p.text.length, 0);
    }
    cards = cards.filter((c) => c.rows.length).map(({ title, rows, size }) => ({
      title, rows, urgent: URGENT.includes(Net.key(title)), first: false,
      wide: rows.length >= 3 || size > 140, short: rows.length === 1 && size <= 40,
    }));
    cards.sort((a, b) => b.urgent - a.urgent);
    const first = cards.find((c) => !c.urgent);
    if (first) Object.assign(first, { first: true, wide: true });
    return { date, meta, cards, sources };
  }

  // Er briefingen fra i dag? Datoen i teksten gælder. Uden en dato gælder, hvornår noten er ændret.
  const MONTHS = ['januar', 'februar', 'marts', 'april', 'maj', 'juni', 'juli', 'august', 'september', 'oktober', 'november', 'december'];
  function dayOf(date) {
    const m = /(\d{1,2})\. ?(\p{L}+) (\d{4})/u.exec(date);
    const month = m ? MONTHS.indexOf(m[2].toLowerCase()) : -1;
    return month >= 0 ? new Date(Number(m[3]), month, Number(m[1])) : null;
  }
  const isToday = (date, updatedAt, now = new Date()) => (dayOf(date) || new Date(updatedAt)).toDateString() === now.toDateString();

  // Hvornår briefingen er skrevet: "opdateret kl. 07.15" den dag, og ellers hvornår noten er ændret.
  function writtenAt(date, meta, updatedAt) {
    const day = dayOf(date), m = /\bkl\. ?(\d{1,2})[.:](\d{2})/.exec(meta);
    return day && m ? day.setHours(Number(m[1]), Number(m[2])) : updatedAt;
  }

  /* Loggens linjer i notens rækkefølge: { day, at, parts, read }. at er null uden et klokkeslæt. read er det, der
   * står efter "Læste:" til sidst i linjen: [[22, 'mails'], …]. Punkter uden en dato springes over. */
  const STAMP_RE = /^(\d{1,2}\. ?\p{L}+ \d{4})(?: kl\. ?(\d{1,2})[.:](\d{2}))?: +(?=\S)/u;
  const READ_RE = /(?:^|\s)Læste: ?(\d[\d.]* \p{L}+(?:(?:, | og )\d[\d.]* \p{L}+)*)\.?$/u;
  function activity(html) {
    const out = [];
    for (const l of lines(html)) {
      const m = l.tag === 'li' && STAMP_RE.exec(l.text), day = m && dayOf(m[1]);
      if (!day) continue;
      const text = l.text.slice(m[0].length), r = READ_RE.exec(text);
      const read = r ? [...r[1].matchAll(/(\d[\d.]*) (\p{L}+)/gu)].map((x) => [Number(x[1].replace(/\./g, '')), x[2]]) : [];
      const at = m[2] ? new Date(day.getFullYear(), day.getMonth(), day.getDate(), Number(m[2]), Number(m[3])) : null;
      out.push({ day, at, parts: parts(r ? text.slice(0, r.index).trim() : text), read });
    }
    return out;
  }

  // Alt det læste lagt sammen, og den seneste dag for sig. null, hvis der ikke er talt endnu.
  function scanned(list) {
    const counted = list.filter((a) => a.read.length);
    if (!counted.length) return null;
    const days = counted.map((a) => a.day.getTime()), last = Math.max(...days);
    const items = new Map();
    for (const a of counted) if (a.day.getTime() === last) for (const [n, what] of a.read) items.set(what, (items.get(what) || 0) + n);
    return {
      total: counted.flatMap((a) => a.read).reduce((sum, [n]) => sum + n, 0),
      since: new Date(Math.min(...days)), day: new Date(last), items: [...items].filter(([, n]) => n).map(([what, n]) => [n, what]),
    };
  }

  // Noten uden det punkt. Var det listens eneste, går listen med.
  function remove(html, [from, to]) {
    const before = html.slice(0, from), after = html.slice(to);
    const open = /<(ul|ol)\b[^>]*>\s*$/i.exec(before), close = /^\s*<\/(ul|ol)>/i.exec(after);
    return open && close ? before.slice(0, open.index) + after.slice(close[0].length) : before + after;
  }

  // Et kort mærke for indholdet, så enheden kan huske, hvad der er vist, uden at gemme teksten.
  // Linjer, der kan krydses af under Husk, tæller ikke med: uden dem er det stadig den samme briefing.
  function mark(html) {
    const cuts = parse(html).cards.flatMap((c) => c.rows).filter((x) => x.cut).map((x) => x.cut);
    for (const cut of cuts.sort((a, b) => b[0] - a[0])) html = remove(html, cut);
    let h = 5381;
    for (let i = 0; i < html.length; i++) h = (h * 33 ^ html.charCodeAt(i)) >>> 0;
    return `${html.length}-${h.toString(36)}`;
  }

  const Overblik = { LOG, find, parse, taskId, isToday, writtenAt, activity, scanned, remove, mark };
  if (typeof module !== 'undefined' && module.exports) module.exports = Overblik;
  else root.Overblik = Overblik;
})(typeof self !== 'undefined' ? self : globalThis);
