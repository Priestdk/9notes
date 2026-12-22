/* Mappe: noterne som md-filer i en mappe, brugeren vælger. Her findes filnavne, de stier,
 * noterne skal have, og planen for, hvad en afstemning skal gøre. Rene funktioner; bruges af
 * app.js og testene (require). Kræver md.js. */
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

  /* ---------- Planen: hvad skal der ske ---------- */

  // Filer over denne størrelse læses ikke ind.
  const MAX_SIZE = 400000;
  // Forsvinder flere filer end dette (eller mere end en fjerdedel af de kendte), spørges brugeren.
  const MAX_REMOVALS = 10;

  const dirOf = (path) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');
  const topOf = (path) => (path.includes('/') ? path.slice(0, path.indexOf('/')) : null);
  const join = (dir, name) => (dir ? `${dir}/${name}` : name);
  const byPath = ([a], [b]) => (a < b ? -1 : a > b ? 1 : 0);

  // Det, 9Notes ikke rører: skjulte navne, filer, der ikke er md, CLAUDE.md og AGENTS.md øverst
  // og alt i opgavemappen. list() i Task 5 springer dem også over; her er det for en sikkerheds skyld.
  function ignored(path, settings) {
    const parts = path.split('/');
    if (parts.some((p) => p.startsWith('.')) || !/\.md$/i.test(path)) return true;
    if (parts.length === 1) return RESERVED_FILES.some((f) => nameKey(f) === nameKey(path));
    return nameKey(parts[0]) === nameKey(settings.tasks);
  }

  // Samme indhold, som editoren ser det. Frontmatter skal være ens tegn for tegn.
  const contentKey = ({ html, frontmatter }) => `${Md.normalize(html)}\u0000${frontmatter ?? ''}`;

  // Kort kontrolsum (cyrb53) uden await, så planen kan sammenligne med indekset.
  function shortHash(s) {
    let h1 = 0xdeadbeef;
    let h2 = 0x41c6ce57;
    for (let i = 0; i < s.length; i++) {
      const ch = s.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
  }

  // Det, indekset husker om noten, da note og fil sidst var ens. Se plan.
  const syncFields = (note) => ({ noteUpdatedAt: note.updatedAt || 0, title: Md.title(note.html), noteKey: shortHash(contentKey(note)) });

  // Html med " (label)" bag titlen (første linje). Lykkes det ikke, kommer titlen øverst som et afsnit.
  function conflictHtml(html, label) {
    const title = Md.title(html);
    const want = `${title} (${label})`.replace(/\s+/g, ' ').trim();
    const ends = /<br\s*\/?>|<\/(?:p|h[1-6]|li|div|td|th)>|<(?:ul|ol|table)\b/gi;
    for (const m of html.matchAll(ends)) {
      const candidate = `${html.slice(0, m.index)} (${label})${html.slice(m.index)}`;
      if (Md.title(candidate).replace(/\s+/g, ' ') === want) return candidate;
    }
    const escaped = want.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return `<p>${escaped}</p>${html}`;
  }

  /* plan(state) → { actions, pendingRemovals, skipped, sectionFolders }. Ren funktion uden I/O.
   *
   * state = { notes, sections, settings, index, files, dirs, busyId, allowRemovals, now }:
   * - index: Map<sti, { id, hash, mtime, size, noteUpdatedAt, title, noteKey }> fra sidste
   *   afstemning. noteUpdatedAt, title og noteKey er Mappe.syncFields(note): notens updatedAt,
   *   titel og en kontrolsum af dens indhold, da note og fil sidst var ens. Med dem skelner planen
   *   mellem en ny titel (filen omdøbes), ny tekst (filen skrives) og kun ny placering eller
   *   rækkefølge (ingen konfliktkopi). Mangler title eller noteKey, regnes de som ændret.
   * - files: Map<sti, { mtime, size, hash, text? }>. text er med, når filen er ny eller ændret.
   * - dirs: mapperne øverst. busyId: noten, brugeren skriver i.
   * - settings.fallback og settings.conflict: navnet til en note uden titel og ordet i
   *   "Titel (konflikt)" på appens sprog. Uden dem bruges 'Ny note' og 'konflikt'.
   *
   * Handlingerne udføres i rækkefølge. Felterne ud over dem i planen:
   * - import og conflict har sectionId (en eksisterende sektion eller null) ud over
   *   sectionFolder og archived. Er sectionId null og sectionFolder sat, er mappen ny og
   *   oprettet med newSection lige før. En konfliktkopi får sektion og arkiv herfra.
   * - import med notens egen html og order flytter kun noten: filen er flyttet udefra, eller
   *   en fil med samme indhold som en note uden fil ligger et andet sted, end noten hører til.
   *   Mappen er brugerens egen orden, så noten følger filen.
   * - conflict med path null: kopien hører til en sektion, der er holdt ude, og får ingen fil.
   * - move med id null flytter en fil, der lige er læst ind som ny note eller skrevet som
   *   konfliktkopi i samme plan. sync finder noten i indekset under from.
   *
   * Det, sync (Task 5) skal gøre efter hver handling, for at planen og indekset passer sammen:
   * - Indekset har højst én post pr. note. Når en sti sættes for et id (import, conflict,
   *   write, move, link), fjernes idets andre poster. remove og trash fjerner stiens post.
   * - import, conflict, write og link sætter postens note-felter til syncFields af noten, som
   *   den er efter handlingen. move flytter posten og beholder note-felterne, så en write
   *   bagefter stadig er nødvendig, hvis den ikke nås.
   * - trash tåler, at noten allerede er i papirkurven eller ikke findes.
   * - move fjerner mappen over from, hvis den bliver tom og ikke er roden, ligesom remove.
   *   Ellers bliver en gammel sektionsmappe stående og bliver til en ny sektion.
   * - sectionFolders i resultatet (Map-agtigt objekt sektions-id → mappenavn) gemmes i
   *   settings.sectionFolders efter kørslen, sammen med mapperne fra newSection. Under kørslen
   *   skal settings.sectionFolders have de gamle navne, så filerne kan findes og flyttes. */
  function plan(state) {
    const { notes, sections, settings, index, busyId = null, allowRemovals = false, now } = state;
    const fallback = settings.fallback || 'Ny note';
    const label = settings.conflict || 'konflikt';
    const files = new Map([...state.files].filter(([p]) => !ignored(p, settings)));
    const dirs = (state.dirs || []).filter((d) => !d.startsWith('.') && nameKey(d) !== nameKey(settings.tasks));
    const notesById = new Map(notes.map((n) => [n.id, n]));
    const isLive = (n) => n && !n.deleted && !n.trashedAt;
    const oldFolders = settings.sectionFolders || {};
    const excluded = new Set(settings.excluded);

    const sectionActions = [];
    const fileActions = [];
    const noteActions = [];
    const pendingRemovals = [];

    // Filer for store til at blive læst. En fil, som 9Notes selv skrev, og som ikke er rørt, er ikke med.
    const skipped = [...files].filter(([p, f]) => f.size > MAX_SIZE && f.hash !== index.get(p)?.hash).map(([p]) => p).sort();
    const untouchable = new Set(skipped);

    /* ---------- Indekset mod mappen ---------- */
    const entries = [...index].filter(([p]) => !ignored(p, settings)).sort(byPath);
    const indexedIds = new Set(entries.map(([, e]) => e.id));
    const newFiles = [...files.keys()].filter((p) => !index.has(p) && !untouchable.has(p)).sort();

    // Flytninger: en forsvundet fil og en ny fil med samme kontrolsum.
    const byHash = new Map();
    for (const p of newFiles) {
      const h = files.get(p).hash;
      if (!byHash.has(h)) byHash.set(h, []);
      byHash.get(h).push(p);
    }
    const movedTo = new Map(); // gammel sti → ny sti
    for (const [p, e] of entries) {
      if (files.has(p)) continue;
      const to = byHash.get(e.hash)?.shift();
      if (to) movedTo.set(p, to);
    }
    const consumed = new Set(movedTo.values());

    /* ---------- Sektionsmapper ---------- */
    const liveSections = sections.filter((s) => !s.deleted && !s.trashedAt);
    const computed = sectionFolders(sections, settings);
    // Mappenavn → sektion. De nye navne går forud for de gamle, der stadig kan ligge på disken.
    const folderSection = new Map();
    for (const [id, f] of computed) folderSection.set(nameKey(f), id);
    for (const s of liveSections) {
      const old = oldFolders[s.id];
      if (old && !folderSection.has(nameKey(old))) folderSection.set(nameKey(old), s.id);
    }
    const known = new Set([settings.archive, settings.tasks].map(nameKey));
    for (const key of folderSection.keys()) known.add(key);
    const hasDir = new Set(dirs.map(nameKey));

    const renamed = new Map(); // sektions-id → ny mappe
    for (const s of liveSections) {
      const on = oldFolders[s.id] ?? computed.get(s.id);
      if (!on || hasDir.has(nameKey(on))) continue;
      // Alle de genkendte filer fra mappen skal være flyttet til samme nye mappe. En fil, der
      // også er rettet, kan ikke genkendes; den bliver til en ny note som andre nye filer.
      const inside = entries.filter(([p]) => topOf(p) !== null && nameKey(topOf(p)) === nameKey(on));
      const targets = new Set(inside.filter(([p]) => movedTo.has(p)).map(([p]) => topOf(movedTo.get(p))));
      const [to] = targets;
      if (targets.size !== 1 || !to || known.has(nameKey(to))) continue;
      renamed.set(s.id, to);
      known.add(nameKey(to));
      folderSection.set(nameKey(to), s.id);
      sectionActions.push({ type: 'renameSection', id: s.id, folder: to });
    }

    // En mappe øverst, som ingen sektion har, bliver til en ny sektion, først når en note skal
    // ligge i den (en import eller konfliktkopi). En tom mappe, en mappe med andre filer (fx
    // billeder efter en slettet sektion), kun tomme filer eller kun filer, der forbindes med
    // noter på deres plads, bliver ikke til en sektion. Se ensureSection.
    const created = new Map(); // midlertidigt sektions-id → mappe
    const isTemp = (id) => typeof id === 'string' && id.startsWith('\u0000');

    // Sektionerne og indstillingerne, som de er, når handlingerne er udført. De nye sektioner
    // kommer med efter første runde.
    let vSections;
    let vSettings;
    let vFolders;
    function virtualSections() {
      vSections = sections.map((s) => (renamed.has(s.id) ? { ...s, name: renamed.get(s.id) } : s))
        .concat([...created].map(([id, name]) => ({ id, name, createdAt: now })));
      vSettings = { ...settings, sectionFolders: { ...oldFolders, ...Object.fromEntries(renamed), ...Object.fromEntries(created) } };
      vFolders = sectionFolders(vSections, vSettings);
    }
    virtualSections();

    /* ---------- Ledige navne ---------- */
    // Optaget: alle filer i mappen og alle stier i indekset, også dem, der er forsvundet, så en
    // ny fil aldrig får en sti, som en trash eller flytning i samme kørsel også handler om.
    // En notes egen, forsvundne sti er dog ledig for den selv, men kun når ingen fil i mappen har
    // samme navn (store og små bogstaver og Unicode-form regnes som ens).
    const onDisk = new Set([...state.files.keys()].map(nameKey));
    const taken = new Set([...onDisk, ...[...index.keys()].map(nameKey)]);
    const ownVanished = new Map([...index].filter(([p]) => !onDisk.has(nameKey(p))).map(([p, e]) => [nameKey(p), e.id]));
    const claimed = new Set();
    const rootReserved = new Set([settings.archive, settings.tasks, ...dirs, ...vFolders.values()]
      .flatMap((f) => [f, `${f}.md`]).concat(RESERVED_FILES).map(nameKey));
    function isFree(path, id = null) {
      const key = nameKey(path);
      if (claimed.has(key) || (taken.has(key) && !(id !== null && ownVanished.get(key) === id))) return false;
      return path.includes('/') || !rootReserved.has(key);
    }
    const claim = (path) => (claimed.add(nameKey(path)), path);
    function freePath(dir, base, id = null) {
      for (let i = 1; ; i++) {
        const path = join(dir, i === 1 ? `${base}.md` : `${base} ${i}.md`);
        if (isFree(path, id)) return claim(path);
      }
    }

    /* ---------- Placering: sektion og arkiv ---------- */
    // Placeringen, en sti giver. I arkivet beholder en eksisterende note sin sektion.
    function placeOf(path, note) {
      const top = topOf(path);
      if (top === null) return { sectionId: null, sectionFolder: null, archived: false };
      if (nameKey(top) === nameKey(settings.archive)) {
        const sid = note && vFolders.has(note.sectionId) ? note.sectionId : null;
        return { sectionId: sid, sectionFolder: sid ? vFolders.get(sid) : null, archived: true };
      }
      return { sectionId: folderSection.get(nameKey(top)) ?? `\u0000ny:${nameKey(top)}`, sectionFolder: top, archived: false };
    }
    // En note skal ligge i en mappe uden sektion: sektionen oprettes (newSection).
    function ensureSection(place) {
      const id = place.sectionId;
      if (!isTemp(id) || created.has(id)) return;
      created.set(id, place.sectionFolder);
      sectionActions.push({ type: 'newSection', folder: place.sectionFolder });
    }
    const placeOfNote = (n) => ({ sectionId: n.sectionId ?? null, sectionFolder: vFolders.get(n.sectionId) ?? null, archived: !!n.archivedAt });
    const samePlace = (a, b) => a.archived === b.archived && (a.archived || a.sectionId === b.sectionId);
    const placeFields = (p) => ({ sectionFolder: p.sectionFolder, sectionId: isTemp(p.sectionId) ? null : p.sectionId, archived: p.archived });

    /* ---------- Første runde: fra mappen til noterne ---------- */
    const patched = new Map(); // noteId → noten, som den er efter handlingerne
    const added = []; // nye noter fra filer og konfliktkopier (midlertidige id'er)
    const current = new Map(); // noteId → stien til notens fil efter første runde
    // noteId → { edited, retitled, write, same }: teksten eller titlen er rettet i appen siden
    // sidste afstemning, noten skal skrives, og filen er uændret.
    const info = new Map();
    const hold = new Set(); // noter, der ikke får flere handlinger i denne kørsel
    const trashes = [];

    const patch = (n, fields) => patched.set(n.id, { ...(patched.get(n.id) ?? n), ...fields });
    function importInto(n, path, version, place, times) {
      ensureSection(place);
      fileActions.push({ type: 'import', id: n.id, path, html: version.html, frontmatter: version.frontmatter ?? null, ...placeFields(place), createdAt: n.createdAt, ...times });
      patch(n, { html: version.html, frontmatter: version.frontmatter ?? null, sectionId: place.archived ? n.sectionId : place.sectionId, archivedAt: place.archived ? n.archivedAt || now : null, ...times });
      current.set(n.id, path);
    }
    // En ny note fra en fil. En fil uden tekst (fx en ny, tom note i Obsidian) venter, til der
    // står noget i den. En sektion, der er holdt ude, ligger ikke i mappen, så en ukendt fil i
    // dens mappe får lov at ligge urørt.
    function importNew(path) {
      const f = files.get(path);
      const version = Md.fileToNote(f.text);
      const place = placeOf(path, null);
      if (!Md.title(version.html) || excluded.has(place.sectionId)) return;
      ensureSection(place);
      const id = `\u0000fil:${path}`;
      fileActions.push({ type: 'import', id: null, path, html: version.html, frontmatter: version.frontmatter, ...placeFields(place), createdAt: f.mtime, order: f.mtime, updatedAt: now });
      added.push({ id, html: version.html, frontmatter: version.frontmatter, sectionId: place.sectionId, archivedAt: place.archived ? now : null, createdAt: f.mtime, order: f.mtime, updatedAt: now });
      current.set(id, path);
    }
    // Den udgave, der taber, bliver en ny note med sin egen fil ved siden af originalen.
    // I en sektion, der er holdt ude, får kopien ingen fil (path null).
    function conflict(n, version, nextTo) {
      const html = conflictHtml(version.html, label);
      const place = placeOf(nextTo, n);
      ensureSection(place);
      const path = excluded.has(place.sectionId) ? null : freePath(dirOf(nextTo), safeName(Md.title(html), fallback));
      const id = `\u0000kopi:${nextTo}`;
      fileActions.push({ type: 'conflict', ofId: n.id, path, html, frontmatter: version.frontmatter ?? null, ...placeFields(place) });
      added.push({ id, html, frontmatter: version.frontmatter ?? null, sectionId: place.sectionId, archivedAt: place.archived ? now : null, createdAt: now, order: now, updatedAt: now });
      if (path) current.set(id, path);
    }

    const seen = new Set();
    for (const [path, e] of entries) {
      const n = notesById.get(e.id);
      const f = files.get(path);
      const busy = e.id === busyId;
      const appChanged = !!n && (n.updatedAt || 0) > (e.noteUpdatedAt || 0);
      // updatedAt stiger også ved ny placering eller rækkefølge. Kun tekst og titel tæller her.
      const edited = appChanged && (e.noteKey === undefined || syncFields(n).noteKey !== e.noteKey);
      const retitled = appChanged && (e.title === undefined || Md.title(n.html) !== e.title);
      const extra = seen.has(e.id); // to poster for samme note: den første gælder
      seen.add(e.id);

      if (f && untouchable.has(path)) {
        if (n && !extra) hold.add(n.id);
        continue;
      }
      if (f && f.hash === e.hash) {
        if (!n || extra) continue; // ukendt note: filen får lov at ligge
        current.set(n.id, path);
        info.set(n.id, { edited, retitled, write: edited, same: true });
        continue;
      }
      if (f) {
        // Filen er ændret siden sidste afstemning.
        if (busy && !extra) {
          hold.add(e.id);
          continue;
        }
        if (!isLive(n) || extra) {
          importNew(path); // noten er væk eller i papirkurven: filens udgave bliver en ny note
          continue;
        }
        const version = Md.fileToNote(f.text);
        if (!Md.title(version.html)) {
          // Filen er tom eller uden titel, fx et øjeblik under en synkronisering: den venter, til
          // der står noget i den, og noten røres ikke.
          hold.add(n.id);
        } else if (contentKey(version) === contentKey(n)) {
          fileActions.push({ type: 'link', id: n.id, path });
          current.set(n.id, path);
          info.set(n.id, { edited, retitled, write: false });
        } else if (!edited) {
          // Teksten er kun rettet i filen. Er noten flyttet i appen, beholder den sin nye placering.
          importInto(n, path, version, placeOfNote(n), { order: now, updatedAt: now });
          info.set(n.id, {});
        } else if (f.mtime > n.updatedAt) {
          if (Md.normalize(n.html) || n.frontmatter) conflict(n, n, path); // en tom note er ikke værd at gemme
          importInto(n, path, version, placeOfNote(n), { order: now, updatedAt: now });
          info.set(n.id, {});
        } else {
          conflict(n, version, path);
          current.set(n.id, path);
          info.set(n.id, { edited, retitled, write: true });
        }
        continue;
      }
      if (extra) continue;
      const to = movedTo.get(path);
      if (to) {
        if (busy) {
          hold.add(e.id);
        } else if (!n) {
          importNew(to);
        } else if (!isLive(n)) {
          fileActions.push({ type: 'link', id: n.id, path: to }); // fjernes i anden runde
          current.set(n.id, to);
        } else {
          const place = placeOf(to, n);
          if (samePlace(place, placeOfNote(n))) fileActions.push({ type: 'link', id: n.id, path: to });
          else importInto(n, to, n, place, { order: n.order, updatedAt: now });
          current.set(n.id, to);
          info.set(n.id, { edited, retitled, write: edited });
        }
        continue;
      }
      // Filen er væk.
      if (busy) hold.add(e.id);
      else trashes.push({ type: 'trash', id: e.id, path });
    }

    const tooMany = trashes.length > MAX_REMOVALS || trashes.length > index.size / 4;
    for (const t of trashes) {
      const n = notesById.get(t.id);
      if (tooMany && !allowRemovals) {
        pendingRemovals.push(t.path);
        if (n) hold.add(n.id);
        continue;
      }
      fileActions.push(t);
      if (isLive(n)) patch(n, { trashedAt: now, archivedAt: null, updatedAt: now });
    }

    // Nye filer: samme indhold som en note uden fil forbinder dem, ellers bliver de nye noter.
    // Noter i en sektion, der er holdt ude, skal ikke have en fil. En fil med samme indhold som
    // en af dem får lov at ligge urørt, så den hverken bliver en dublet eller fjernes.
    const liveIds = new Set(liveSections.map((x) => x.id));
    const hidden = (n) => liveIds.has(n.sectionId) && excluded.has(n.sectionId);
    const unlinked = new Map();
    const hiddenKeys = new Set();
    for (const n of [...notes].sort(oldestFirst)) {
      if (!isLive(n) || indexedIds.has(n.id) || !Md.title(n.html)) continue;
      const key = contentKey(n);
      if (hidden(n)) {
        hiddenKeys.add(key);
        continue;
      }
      if (!unlinked.has(key)) unlinked.set(key, []);
      unlinked.get(key).push(n);
    }
    for (const path of newFiles) {
      if (consumed.has(path)) continue;
      if (excluded.has(placeOf(path, null).sectionId)) continue; // se importNew
      const version = Md.fileToNote(files.get(path).text);
      const match = unlinked.get(contentKey(version))?.shift();
      if (match) {
        // Ligger filen et andet sted, end noten hører til, følger noten filen (se import ovenfor).
        // Noten i brug får ikke import; den forbindes bare.
        const place = placeOf(path, match);
        if (match.id !== busyId && !samePlace(place, placeOfNote(match))) importInto(match, path, match, place, { order: match.order, updatedAt: now });
        else fileActions.push({ type: 'link', id: match.id, path });
        current.set(match.id, path);
        info.set(match.id, {});
      } else if (!hiddenKeys.has(contentKey(version))) {
        importNew(path);
      }
    }
    virtualSections();

    /* ---------- Anden runde: fra noterne til mappen ---------- */
    const vNotes = notes.map((n) => patched.get(n.id) ?? n).concat(added).sort(oldestFirst);
    const desired = desiredPaths(vNotes, { sections: vSections, settings: vSettings, current, fallback });
    const write = (n, path) => noteActions.push({ type: 'write', id: n.id, path, text: Md.noteToFile({ html: n.html, frontmatter: n.frontmatter }) });
    // En ledig sti i den ønskede mappe. Med keepName beholder filen sit navn, hvis det er ledigt.
    function target(n, want, cur, keepName) {
      const path = keepName ? join(dirOf(want), cur.slice(cur.lastIndexOf('/') + 1)) : want;
      return isFree(path, n.id) ? claim(path) : freePath(dirOf(want), safeName(Md.title(n.html), fallback), n.id);
    }

    for (const n of vNotes) {
      if (hold.has(n.id) || isTemp(n.id) && !current.has(n.id)) continue;
      const cur = current.get(n.id);
      const want = desired.get(n.id);
      const { edited = false, retitled = false, write: mustWrite = false, same = false } = info.get(n.id) ?? {};
      if (n.id === busyId) {
        // Noten i brug skrives kun på sin nuværende sti og kun over en uændret fil.
        if (cur && want && same && mustWrite) write(n, cur);
        continue;
      }
      if (!want) {
        // En note uden titel, som ikke er rettet i appen, beholder sin fil.
        const gone = !isLive(n) || (vFolders.has(n.sectionId) && excluded.has(n.sectionId)) || edited;
        if (cur && gone && !isTemp(n.id)) {
          noteActions.push({ type: 'remove', id: n.id, path: cur });
        }
        continue;
      }
      if (!cur) {
        write(n, target(n, want, null, false));
        continue;
      }
      // Navnet følger kun titlen, når titlen er rettet i appen. Er filen omdøbt udefra, beholder
      // den sit navn, også når anden tekst rettes. Skifter mappen (arkiv, sektion), flyttes
      // filen og beholder sit navn, med mindre titlen er ny. Nye noter fra filer og
      // konfliktkopier har ingen ny titel.
      let to = cur;
      if (want !== cur && (dirOf(want) !== dirOf(cur) || retitled)) {
        to = target(n, want, cur, !retitled);
        noteActions.push({ type: 'move', id: isTemp(n.id) ? null : n.id, from: cur, to });
      }
      if (isTemp(n.id)) continue;
      if (mustWrite) write(n, to);
    }

    /* ---------- Sektionsmapperne efter kørslen ---------- */
    // Mapperne øverst, der stadig har md-filer, når handlingerne er udført.
    const after = new Set([...files.keys()].map(nameKey));
    for (const a of [...fileActions, ...noteActions]) {
      if (a.type === 'move') after.delete(nameKey(a.from));
      if (a.type === 'remove') after.delete(nameKey(a.path));
      const added = a.type === 'move' ? a.to : a.type === 'write' || a.type === 'conflict' ? a.path : null;
      if (added) after.add(nameKey(added));
    }
    const leftIn = new Set([...after].filter((p) => p.includes('/')).map((p) => p.slice(0, p.indexOf('/'))));
    const folders = {};
    const inUse = new Set([...vFolders.values()].map(nameKey));
    for (const [id, f] of vFolders) {
      if (isTemp(id)) continue;
      const old = oldFolders[id];
      // Ligger der stadig filer i sektionens gamle mappe, huskes den, så filerne ikke bliver
      // til en ny sektion, men kan følge med senere.
      const keep = old && nameKey(old) !== nameKey(f) && !inUse.has(nameKey(old)) && leftIn.has(nameKey(old));
      folders[id] = keep ? old : f;
    }

    return { actions: [...sectionActions, ...fileActions, ...noteActions], pendingRemovals, skipped, sectionFolders: folders };
  }

  const Mappe = { nameKey, safeName, uniqueName, sectionFolders, desiredPaths, syncFields, plan };
  if (typeof module !== 'undefined' && module.exports) module.exports = Mappe;
  else root.Mappe = Mappe;
})(typeof self !== 'undefined' ? self : this);
