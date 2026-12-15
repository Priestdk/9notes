/* Links: finder webadresser (https://, http:// og www.) i almindelig tekst, så appen kan
 * vise dem som links. Noterne og opgaverne gemmes uændret; links findes, når de vises.
 * Bruges af app.js og testene (require). */
(function (root) {
  const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>"]+/gi;

  // Tegnsætning efter adressen hører til sætningen. En afsluttende ")" hører kun med,
  // hvis adressen selv har en "(" (fx wikipedia.org/wiki/Kat_(dyr)).
  function trimEnd(s) {
    for (;;) {
      const last = s.slice(-1);
      if (/[.,;:!?'»]/.test(last)) s = s.slice(0, -1);
      else if (last === ')' && (s.match(/\(/g) || []).length < (s.match(/\)/g) || []).length) s = s.slice(0, -1);
      else return s;
    }
  }

  function find(text) {
    const out = [];
    for (const m of String(text || '').matchAll(URL_RE)) {
      const url = trimEnd(m[0]);
      if (!/^(?:https?:\/\/|www\.)[^\s.]+\.[^\s]+/i.test(url) && !/^https?:\/\/[^\s/]+\.[^\s/]+/i.test(url)) continue;
      out.push({ start: m.index, end: m.index + url.length, href: /^www\./i.test(url) ? 'https://' + url : url });
    }
    return out;
  }

  const first = (text) => find(text)[0]?.href ?? null;

  const Links = { find, first };
  if (typeof module !== 'undefined' && module.exports) module.exports = Links;
  else root.Links = Links;
})(typeof self !== 'undefined' ? self : this);
