/* Søgning i noter og opgaver. Alt foregår i hukommelsen på enheden: søgeord hverken gemmes eller
 * sendes. Rene funktioner uden DOM. */
(function (root) {
  const { decode } = typeof require === 'function' ? require('./net.js') : root.Net;

  // Notens linjer som tekst, delt som i textLines i app.js.
  function lines(html) {
    const text = String(html || '')
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<(\/?)([a-zA-Z][\w-]*)(?:[^>"']|"[^"]*"|'[^']*')*>/g, (all, end, tag) => {
        if (/^(p|h[1-6]|li|div|br|ul|ol|tr|table)$/i.test(tag)) return '\n';
        return /^td$/i.test(tag) ? ' ' : '';
      });
    return decode(text).normalize('NFC').split('\n').map((s) => s.replace(/\s+/g, ' ').trim()).filter(Boolean);
  }

  // Små bogstaver med samme længde som teksten, så en plads i den ene passer i den anden.
  function fold(s) {
    const low = s.toLowerCase();
    if (low.length === s.length) return low;
    return Array.from(s, (c) => (c.toLowerCase().length === c.length ? c.toLowerCase() : c)).join('');
  }
  const wordsOf = (query) => [...new Set(fold(String(query || '').normalize('NFC')).split(/\s+/).filter(Boolean))];

  // Alle steder, ordene står: [[fra, til]] uden overlap, i rækkefølge.
  function marks(low, words) {
    const all = [];
    for (const w of words) for (let i = low.indexOf(w); i >= 0; i = low.indexOf(w, i + w.length)) all.push([i, i + w.length]);
    all.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
    const out = [];
    for (const m of all) {
      const last = out[out.length - 1];
      if (last && m[0] < last[1]) last[1] = Math.max(last[1], m[1]);
      else out.push(m);
    }
    return out;
  }
  const count = (low, words) => words.filter((w) => low.includes(w)).length;
  const withMarks = (text, words) => ({ text, marks: marks(fold(text), words) });

  const LEAD = 40, MAX = 140;
  function snippet(body, words) {
    if (!body.length) return null;
    let best = 0, most = 0;
    body.forEach((l, i) => { const n = count(l.low, words); if (n > most) { most = n; best = i; } });
    const { text, low } = body[best];
    const first = marks(low, words)[0]?.[0] ?? 0;
    let a = 0, b = text.length;
    if (first > LEAD && text.length > MAX) { const sp = text.indexOf(' ', first - LEAD); a = sp >= 0 && sp < first ? sp + 1 : first; }
    if (b - a > MAX) { const sp = text.lastIndexOf(' ', a + MAX); b = sp > first ? sp : a + MAX; }
    return withMarks(`${a > 0 ? '… ' : ''}${text.slice(a, b)}${b < text.length ? ' …' : ''}`, words);
  }

  const read = (list) => list.map((text) => ({ text, low: fold(text) }));
  // Læser de noter, der er nye eller rettet, siden sidst.
  function prepare(notes, cache) {
    const seen = new Set();
    for (const n of notes) {
      seen.add(n.id);
      if (cache.get(n.id)?.html === n.html) continue;
      const [title, ...body] = read(lines(n.html));
      cache.set(n.id, { html: n.html, title: title || { text: '', low: '' }, body, all: [title?.low, ...body.map((l) => l.low)].join('\n') });
    }
    for (const id of cache.keys()) if (!seen.has(id)) cache.delete(id);
  }

  // Alle ord skal findes i teksten eller i navnet på sektionen eller listen, og mindst ét i teksten.
  const hit = (low, name, words) => count(low, words) > 0 && words.every((w) => low.includes(w) || name.includes(w));

  /* notes: noter uden slettede (også arkiverede). tasks: opgaver uden slettede. nameOf(id): navnet
   * på en sektion eller liste. Giver { words, notes, tasks } i den rækkefølge, de skal vises. */
  function search(query, { notes, tasks, nameOf, cache }) {
    const words = wordsOf(query);
    prepare(notes, cache);
    if (!words.length) return { words, notes: [], tasks: [] };
    const name = (id) => fold(nameOf(id).normalize('NFC'));
    const newest = (a, b) => b.rec.updatedAt - a.rec.updatedAt;

    const foundNotes = notes
      .map((rec) => ({ rec, c: cache.get(rec.id) }))
      .filter(({ rec, c }) => hit(c.all, name(rec.sectionId), words))
      .map((x) => ({ ...x, rank: count(x.c.title.low, words) }))
      .sort((a, b) => (!!a.rec.archivedAt - !!b.rec.archivedAt) || b.rank - a.rank || newest(a, b))
      .map(({ rec, c }) => ({ id: rec.id, title: withMarks(c.title.text, words), get snippet() { return snippet(c.body, words); } }));

    const foundTasks = tasks
      .map((rec) => {
        const text = String(rec.text || '').normalize('NFC');
        const details = String(rec.details || '').normalize('NFC').replace(/\s+/g, ' ').trim();
        return { rec, text, details, low: fold(`${text}\n${details}`) };
      })
      .filter(({ rec, low }) => hit(low, name(rec.listId), words))
      .map((x) => ({ ...x, rank: count(fold(x.text), words) }))
      .sort((a, b) => (!!a.rec.done - !!b.rec.done) || b.rank - a.rank || newest(a, b))
      .map(({ rec, text, details }) => ({
        id: rec.id, title: withMarks(text, words),
        snippet: count(fold(details), words) ? snippet(read([details]), words) : null,
      }));
    return { words, notes: foundNotes, tasks: foundTasks };
  }

  const Soeg = { search, prepare, wordsOf, marks, fold };
  if (typeof module !== 'undefined' && module.exports) module.exports = Soeg;
  else root.Soeg = Soeg;
})(typeof self !== 'undefined' ? self : this);
