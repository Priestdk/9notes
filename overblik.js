/* Overblik: noten "Briefing" vist som kort, ét for hver overskrift. Rene funktioner uden DOM.
 * Siden læser kun; noten er en almindelig note. */
(function (root) {
  const Net = typeof module !== 'undefined' && module.exports ? require('./net.js') : root.Net;
  const TITLE = 'Briefing';
  const URGENT = ['virker ikke', 'not working'];
  const TAG_RE = /<(\/?)([a-zA-Z][\w-]*)(?:[^>"']|"[^"]*"|'[^']*')*>/g;

  // Er der flere med titlen, gælder den nyeste.
  const find = (notes, titleOf) => notes
    .filter((n) => !n.deleted && !n.trashedAt && !n.archivedAt && Net.key(titleOf(n.html)) === Net.key(TITLE))
    .sort((a, b) => b.updatedAt - a.updatedAt)[0] || null;

  // Notens linjer: { tag: 'h1' … 'h6' | 'li' | 'p', text, strong }, hvor strong er det fremhævede i starten.
  function lines(html) {
    const out = [];
    let text = '', strong = '', bold = 0, li = 0, head = '', pos = 0;
    const flush = () => {
      const t = text.replace(/\s+/g, ' ').trim();
      if (t) out.push({ tag: head || (li ? 'li' : 'p'), text: t, strong: strong.replace(/\s+/g, ' ').trim() });
      text = strong = '';
    };
    const add = (raw) => {
      const t = Net.decode(raw);
      if (bold && !(text.trim() && text.trim() !== strong.trim())) strong += t;
      text += t;
    };
    const src = String(html || '').replace(/<!--[\s\S]*?-->/g, '');
    for (const m of src.matchAll(TAG_RE)) {
      add(src.slice(pos, m.index));
      pos = m.index + m[0].length;
      const tag = m[2].toLowerCase(), end = !!m[1];
      if (tag === 'b' || tag === 'strong') { bold = Math.max(0, bold + (end ? -1 : 1)); continue; }
      if (!/^(h[1-6]|p|li|ul|ol|br|div|table|tbody|tr|td)$/.test(tag)) continue;
      flush();
      if (tag === 'li') li = Math.max(0, li + (end ? -1 : 1));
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
    return { kind: /^h/.test(l.tag) ? 'head' : l.tag, when: m ? m[1].trim() : '', parts: parts(m ? l.text.slice(m[0].length) : l.text) };
  }

  /* { date, meta, cards: [{ title, urgent, first, wide, short, rows }] } */
  function parse(html) {
    const all = lines(html);
    if (all[0]?.tag === 'h1') all.shift();
    let date = '', meta = '';
    if (all[0]?.tag === 'p') {
      const { text, strong } = all.shift();
      date = strong || text;
      meta = strong ? text.slice(strong.length).replace(/^[\s,.:;–-]+/, '') : '';
    }
    let cards = [];
    for (const l of all) {
      if (l.tag === 'h1' || l.tag === 'h2') { cards.push({ title: l.text, rows: [], size: 0 }); continue; }
      if (!cards.length) cards.push({ title: '', rows: [], size: 0 });
      const c = cards.at(-1);
      c.rows.push(row(l));
      c.size += l.text.length;
    }
    cards = cards.filter((c) => c.rows.length).map(({ title, rows, size }) => ({
      title, rows, urgent: URGENT.includes(Net.key(title)), first: false,
      wide: rows.length >= 3 || size > 140, short: rows.length === 1 && size <= 40,
    }));
    cards.sort((a, b) => b.urgent - a.urgent);
    const first = cards.find((c) => !c.urgent);
    if (first) Object.assign(first, { first: true, wide: true });
    return { date, meta, cards };
  }

  // Er briefingen fra i dag? Datoen i teksten gælder. Uden en dato gælder, hvornår noten er ændret.
  const MONTHS = ['januar', 'februar', 'marts', 'april', 'maj', 'juni', 'juli', 'august', 'september', 'oktober', 'november', 'december'];
  function isToday(date, updatedAt, now = new Date()) {
    const m = /(\d{1,2})\. ?(\p{L}+) (\d{4})/u.exec(date);
    const month = m ? MONTHS.indexOf(m[2].toLowerCase()) : -1;
    const d = month >= 0 ? new Date(Number(m[3]), month, Number(m[1])) : new Date(updatedAt);
    return d.toDateString() === now.toDateString();
  }

  // Et kort mærke for indholdet, så enheden kan huske, hvad der er vist, uden at gemme teksten.
  function mark(html) {
    let h = 5381;
    for (let i = 0; i < html.length; i++) h = (h * 33 ^ html.charCodeAt(i)) >>> 0;
    return `${html.length}-${h.toString(36)}`;
  }

  const Overblik = { find, parse, isToday, mark };
  if (typeof module !== 'undefined' && module.exports) module.exports = Overblik;
  else root.Overblik = Overblik;
})(typeof self !== 'undefined' ? self : globalThis);
