/* Links mellem noter: [[Titel]], [[Titel|anden tekst]] og [[Titel#Overskrift]].
 * De står som almindelig tekst i noten og findes, når noten vises. Rene funktioner uden DOM.
 * functions/src/net.cjs er en kopi til broen. */
(function (root) {
  const LINK_RE = /\[\[([^\[\]\n]+)\]\]/g;
  const TAG_RE = /<!--[\s\S]*?-->|<\/?[a-zA-Z][\w-]*(?:[^>"']|"[^"]*"|'[^']*')*>/g;
  const BLOCK_RE = /^<\/?(p|h[1-6]|li|ul|ol|br|div|table|tbody|tr|td)\b/i;
  const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };
  const decode = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e) => {
    if (e[0] !== '#') return Object.hasOwn(NAMED, e) ? NAMED[e] : all;
    const code = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1));
    return code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });
  const escape = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  // Titlen, som den skrives i et link. Samme regel som filnavnet (safeName i mappe.js).
  const trim = (s) => s.replace(/^[\s.]+|[\s.]+$/g, '');
  function name(title) {
    const clean = trim(String(title || '').normalize('NFC').replace(/\p{Cc}/gu, ' ').replace(/[\/\\:*?"<>|\[\]#^]/g, ''));
    return trim(Array.from(clean).slice(0, 100).join(''));
  }
  // Titler, der regnes for ens.
  const key = (s) => name(s).replace(/\s+/g, ' ').toLowerCase();
  // Målet kan også være skrevet som en sti eller med .md, som Obsidian gør i nogle tilfælde.
  const lastPart = (target) => target.slice(target.lastIndexOf('/') + 1).replace(/\.md$/i, '');

  /* Links i en tekst. start og end er hele linket med parenteser, from og to er den del af
   * teksten, der vises tydeligt: den anden tekst, hvis den er der, og ellers målet. */
  function find(text) {
    const out = [];
    for (const m of String(text).matchAll(LINK_RE)) {
      if (text[m.index - 1] === '!') continue; // ![[billede.png]] er ikke et link
      const bar = m[1].indexOf('|');
      const whole = bar < 0 ? m[1] : m[1].slice(0, bar);
      const hash = whole.search(/[#^]/);
      const raw = hash < 0 ? whole : whole.slice(0, hash);
      const target = raw.trim();
      if (!key(target)) continue;
      const inner = m.index + 2;
      const alias = bar >= 0 && m[1].slice(bar + 1).trim();
      const [from, to] = alias ? [inner + bar + 1, inner + m[1].length] : [inner, inner + raw.length];
      out.push({ start: m.index, end: m.index + m[0].length, from, to, target });
    }
    return out;
  }

  // Notens tekststykker, som de også ligger i editoren: et link kan ikke gå hen over et tag.
  function eachText(html, onText, onTag) {
    let pos = 0;
    for (const m of html.matchAll(TAG_RE)) {
      if (m.index > pos) onText(html.slice(pos, m.index));
      onTag(m[0]);
      pos = m.index + m[0].length;
    }
    if (pos < html.length) onText(html.slice(pos));
  }

  const AROUND = 50;
  function cut(line, start, end) {
    let a = Math.max(0, start - AROUND), b = Math.min(line.length, end + AROUND);
    if (a > 0) { const sp = line.indexOf(' ', a); if (sp >= 0 && sp < start) a = sp + 1; }
    if (b < line.length) { const sp = line.lastIndexOf(' ', b); if (sp >= end) b = sp; }
    return `${a > 0 ? '… ' : ''}${line.slice(a, b).trim()}${b < line.length ? ' …' : ''}`;
  }

  // Alle links i en note: [{ target, text }], hvor text er linjen omkring linket.
  function scan(html) {
    if (!html.includes('[[')) return [];
    const out = [];
    let line = '', links = [];
    const flush = () => {
      for (const l of links) out.push({ target: l.target, text: cut(line, l.start, l.end) });
      line = ''; links = [];
    };
    eachText(html, (raw) => {
      const text = decode(raw).replace(/[\n\u00a0]/g, ' ');
      for (const l of find(decode(raw))) links.push({ target: l.target, start: line.length + l.start, end: line.length + l.end });
      line += text;
    }, (tag) => { if (BLOCK_RE.test(tag)) flush(); });
    flush();
    return out;
  }

  /* Hvem linker til hvem. notes: [{ id, html, archivedAt? }] uden slettede noter.
   * names: Map<id, filnavn uden .md>, når noten har en fil. cache: en Map, der genbruges, så kun
   * rettede noter læses igen. */
  function build(notes, { titleOf, names = new Map(), cache = new Map() }) {
    const titles = new Map(), files = new Map(), byId = new Map();
    const add = (map, k, n) => {
      if (!k) return;
      const list = map.get(k);
      if (list) list.push(n); else map.set(k, [n]);
    };
    for (const n of notes) {
      const html = String(n.html || '');
      let c = cache.get(n.id);
      if (!c || c.html !== html) {
        const title = titleOf(html);
        cache.set(n.id, c = { html, title, key: key(title), links: scan(html) });
      }
      byId.set(n.id, c);
      add(titles, c.key, n);
      if (names.has(n.id)) add(files, key(names.get(n.id)), n);
    }
    for (const id of cache.keys()) if (!byId.has(id)) cache.delete(id);

    const pick = (list) => {
      const live = list.filter((n) => !n.archivedAt);
      return (live.length ? live : list).map((n) => n.id);
    };
    function ids(target) {
      for (const k of [key(target), key(lastPart(target))]) {
        const list = titles.get(k) || files.get(k);
        if (list) return pick(list);
      }
      return [];
    }
    // Hvert mål én gang, i den rækkefølge og skrevet på den måde, det står første gang.
    const links = (id) => {
      const seen = new Map();
      for (const { target } of byId.get(id)?.links || []) if (!seen.has(key(target))) seen.set(key(target), target);
      return [...seen.values()];
    };
    function mentions(id) {
      const out = [];
      for (const [other, c] of byId) {
        if (other === id) continue;
        const l = c.links.find((x) => ids(x.target).includes(id));
        if (l) out.push({ id: other, text: l.text });
      }
      return out;
    }
    // Noter, der linker til en titel, også når ingen note har den længere.
    const linkingTo = (title) => {
      const k = key(title);
      return k ? [...byId].filter(([, c]) => c.links.some((l) => pointsTo(l.target, k))).map(([id]) => id) : [];
    };
    return { ids, links, mentions, linkingTo, title: (id) => byId.get(id)?.title ?? '' };
  }

  const pointsTo = (target, k) => key(target) === k || key(lastPart(target)) === k;

  // Retter links til from, så de peger på to. Alt andet i noten er tegn for tegn det samme.
  function rename(html, from, to) {
    const k = key(from), next = escape(name(to));
    if (!k || !next) return html;
    let out = '';
    eachText(html, (raw) => {
      out += raw.replace(LINK_RE, (all, inner, at) => {
        const l = raw[at - 1] !== '!' && find(decode(all))[0];
        if (!l || !pointsTo(l.target, k)) return all;
        const bar = inner.indexOf('|');
        const whole = decode(bar < 0 ? inner : inner.slice(0, bar));
        const hash = whole.search(/[#^]/);
        return `[[${next}${hash < 0 ? '' : escape(whole.slice(hash))}${bar < 0 ? '' : inner.slice(bar)}]]`;
      });
    }, (tag) => { out += tag; });
    return out;
  }

  const Net = { decode, find, name, key, lastPart, build, rename };
  if (typeof module !== 'undefined' && module.exports) module.exports = Net;
  else root.Net = Net;
})(typeof self !== 'undefined' ? self : this);
