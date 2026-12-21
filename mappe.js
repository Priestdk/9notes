/* Mappe: noterne som md-filer i en mappe, brugeren vælger. Her findes filnavne og de stier,
 * noterne skal have. Rene funktioner; bruges af app.js og testene (require). Kræver md.js. */
(function (root) {
  const Md = typeof module !== 'undefined' && module.exports ? require('./md.js') : root.Md;

  // Tegn, som filnavne og [[links]] ikke tåler.
  const ILLEGAL_RE = /[\/\\:*?"<>|\[\]#^]/g;
  const MAX_CHARS = 100;
  // Filsystemer tillader 255 bytes; resten er plads til " 999.md".
  const MAX_BYTES = 240;
  // Filer øverst i mappen, som 9Notes ikke læser. En note må derfor ikke hedde sådan.
  const RESERVED_FILES = ['CLAUDE.md', 'AGENTS.md'];

  // Samme nøgle for navne, som filsystemet på macOS regner for ens.
  const nameKey = (name) => String(name).normalize('NFC').toLowerCase();

  const bytes = (s) => new TextEncoder().encode(s).length;

  // Punktum og mellemrum i kanterne: en fil, der starter med punktum, bliver ignoreret,
  // og Windows tåler ikke navne, der slutter med punktum eller mellemrum.
  const trimName = (s) => s.replace(/^[\s.]+|[\s.]+$/g, '');

  function safeName(title, fallback) {
    const clean = trimName(String(title || '').replace(/\p{Cc}/gu, ' ').replace(ILLEGAL_RE, ''));
    const chars = Array.from(clean).slice(0, MAX_CHARS);
    while (bytes(chars.join('')) > MAX_BYTES) chars.pop();
    return trimName(chars.join('')) || fallback;
  }

  // taken holder nameKey-værdier; det valgte navn føjes til.
  function uniqueName(base, ext, taken) {
    let name = base + ext;
    for (let i = 2; taken.has(nameKey(name)); i++) name = `${base} ${i}${ext}`;
    taken.add(nameKey(name));
    return name;
  }

  // Er name det ønskede navn, evt. med " 2" … " 999" efter et navnesammenfald?
  function fits(name, base) {
    const key = nameKey(name);
    const want = nameKey(base);
    return key === want || (key.startsWith(want + ' ') && /^([2-9]|[1-9]\d\d?)$/.test(key.slice(want.length + 1)));
  }

  // Fast rækkefølge, så de samme poster altid får de samme navne.
  const oldestFirst = (a, b) => (a.createdAt || 0) - (b.createdAt || 0) || (String(a.id) < String(b.id) ? -1 : 1);

  // Map<sectionId, mappenavn> for sektionerne, der hverken er slettet eller i papirkurven.
  function sectionFolders(sections, settings) {
    const live = sections.filter((s) => !s.deleted && !s.trashedAt).sort(oldestFirst);
    const taken = new Set([settings.archive, settings.tasks, ...RESERVED_FILES].map(nameKey));
    const base = (s) => safeName(s.name, 'Sektion');
    const kept = new Map();
    for (const s of live) {
      const name = settings.sectionFolders?.[s.id];
      if (!name || !fits(name, base(s)) || taken.has(nameKey(name))) continue;
      kept.set(s.id, name);
      taken.add(nameKey(name));
    }
    return new Map(live.map((s) => [s.id, kept.get(s.id) ?? uniqueName(base(s), '', taken)]));
  }

  /* Map<noteId, sti eller null>. null: noten skal ikke have en fil.
   * ctx = { sections, settings, current: Map<noteId, sti>, fallback: navnet til en titel uden
   * brugbare tegn }. Stier skrives med "/" og er relative til den valgte mappe. */
  function desiredPaths(notes, { sections, settings, current = new Map(), fallback = 'Ny note' }) {
    const folders = sectionFolders(sections, settings);
    const excluded = new Set(settings.excluded);

    // Optagne navne pr. mappe. Øverst må en note heller ikke hedde det samme som en mappe.
    const used = new Map();
    const takenIn = (dir) => {
      const key = nameKey(dir);
      if (!used.has(key)) {
        const reserved = dir ? [] : [settings.archive, settings.tasks, ...folders.values()]
          .flatMap((f) => [f, `${f}.md`]).concat(RESERVED_FILES);
        used.set(key, new Set(reserved.map(nameKey)));
      }
      return used.get(key);
    };

    const result = new Map();
    const wanted = [];
    for (const note of [...notes].sort(oldestFirst)) {
      const title = Md.title(note.html);
      const sectionId = folders.has(note.sectionId) ? note.sectionId : null;
      if (note.deleted || note.trashedAt || !title || (sectionId && excluded.has(sectionId))) {
        result.set(note.id, null);
        continue;
      }
      const folder = note.archivedAt ? settings.archive : sectionId ? folders.get(sectionId) : '';
      // Sektionsmappens gamle navn, hvis sektionen har en mappe nu, men måske havde en anden før.
      const before = !note.archivedAt && sectionId ? settings.sectionFolders?.[sectionId] : null;
      wanted.push({ id: note.id, folder, before, base: safeName(title, fallback) });
    }

    // Først beholder noterne de navne, der stadig passer. Arkivet og sektionerne må have
    // undermapper, og dér bliver noten, også når den får nyt navn, eller sektionsmappen gør.
    // En note uden sektion ligger helt øverst.
    const rest = wanted.filter((w) => {
      w.dir = w.folder;
      const path = current.get(w.id);
      if (!path) return true;
      const parts = path.split('/');
      const file = parts.pop();
      const top = parts.length ? nameKey(parts[0]) : '';
      if (w.folder && top === nameKey(w.folder)) w.dir = parts.join('/');
      else if (w.before && top === nameKey(w.before)) w.dir = [w.folder, ...parts.slice(1)].join('/');
      else if (w.folder || parts.length) return true;
      const taken = takenIn(w.dir);
      if (!/\.md$/i.test(file) || !fits(file.slice(0, -3), w.base) || taken.has(nameKey(file))) return true;
      taken.add(nameKey(file));
      result.set(w.id, w.dir ? `${w.dir}/${file}` : file);
      return false;
    });

    for (const { id, dir, base } of rest) {
      const name = uniqueName(base, '.md', takenIn(dir));
      result.set(id, dir ? `${dir}/${name}` : name);
    }
    return result;
  }

  const Mappe = { nameKey, safeName, uniqueName, sectionFolders, desiredPaths };
  if (typeof module !== 'undefined' && module.exports) module.exports = Mappe;
  else root.Mappe = Mappe;
})(typeof self !== 'undefined' ? self : this);
