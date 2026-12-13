/* Sprog: alle tekster i appen står i tekster.csv, én række pr. tekst og én kolonne pr. sprog
 * (fx da, en). Appen følger enhedens sprog; findes det ikke, eller mangler en tekst, bruges
 * dansk. Filen kan rettes i Numbers, Excel eller Google Sheets og gemmes som CSV.
 * Bruges af app.js, sw.js (importScripts) og testene (require). */
(function (root) {
  // Kolonner, der hedder som en sprogkode (da, en, de-AT …), er sprog; resten er noter.
  const LANG_COL = /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/;
  const FALLBACK = 'da';

  function rowsOf(text) {
    text = text.replace(/^﻿/, '');
    const firstLine = text.slice(0, text.search(/\r?\n|$/));
    // Excel på dansk gemmer med semikolon; andre programmer med komma eller tabulator.
    const sep = [';', '\t', ','].sort((a, b) => firstLine.split(b).length - firstLine.split(a).length)[0];
    const rows = [];
    let row = [], cell = '', quoted = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (quoted) {
        if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
        else if (c === '"') quoted = false;
        else cell += c;
      } else if (c === '"') quoted = true;
      else if (c === sep) { row.push(cell); cell = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        row.push(cell); rows.push(row); row = []; cell = '';
      } else cell += c;
    }
    if (cell || row.length) { row.push(cell); rows.push(row); }
    return rows;
  }

  function parse(text) {
    const [head = [], ...body] = rowsOf(text);
    const cols = head.map((h) => h.trim());
    const langs = cols.slice(1).filter((h) => LANG_COL.test(h));
    const rows = {};
    for (const r of body) {
      const key = (r[0] || '').trim();
      if (!key) continue;
      rows[key] = {};
      for (const l of langs) rows[key][l] = r[cols.indexOf(l)] || '';
    }
    return { langs, rows };
  }

  // Det første af enhedens sprog, som filen har en kolonne til.
  function pickLanguage(langs, preferred) {
    for (const p of preferred || []) {
      const tag = String(p);
      const hit = langs.find((l) => l.toLowerCase() === tag.toLowerCase()) || langs.find((l) => l === tag.split('-')[0].toLowerCase());
      if (hit) return hit;
    }
    return langs.includes(FALLBACK) ? FALLBACK : langs[0] || FALLBACK;
  }

  // Datoer skrives som på enheden, fx en-GB frem for en-US, når sproget er det samme.
  function locale(lang, preferred) {
    return (preferred || []).find((p) => String(p).split('-')[0].toLowerCase() === lang.split('-')[0]) || lang;
  }

  function translator(table, lang) {
    const fill = (s, vars) => s.replace(/\{(\w+)\}/g, (m, k) => (vars && k in vars ? vars[k] : m));
    const t = (key, vars) => {
      const r = table.rows[key];
      return fill(r ? r[lang] || r[FALLBACK] || key : key, vars);
    };
    // Ental og flertal er to rækker: nøgle_1 og nøgle_n (med {n}).
    t.count = (key, n, vars) => t(`${key}_${n === 1 ? '1' : 'n'}`, { n, ...vars });
    // Alle sprogs udgaver af en tekst (fx standardlistens navn, som er gemt i data).
    t.all = (key) => Object.values(table.rows[key] || {}).filter(Boolean);
    return t;
  }

  const Sprog = { parse, pickLanguage, locale, translator };
  if (typeof module !== 'undefined' && module.exports) module.exports = Sprog;
  else root.Sprog = Sprog;
})(typeof self !== 'undefined' ? self : this);
