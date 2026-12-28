/* Mappe: noterne som md-filer i en mappe, brugeren vælger. Her findes filnavne, de stier,
 * noterne skal have, og planen for, hvad en afstemning skal gøre (rene funktioner), og til sidst
 * scan og sync, der udfører planen mod en mappe-grænseflade. Bruges af app.js og testene
 * (require). Kræver md.js og ai.js. */
(function (root) {
  const Md = typeof module !== 'undefined' && module.exports ? require('./md.js') : root.Md;
  const Ai = typeof module !== 'undefined' && module.exports ? require('./ai.js') : root.Ai;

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
    const clean = trimName(String(title || '').normalize('NFC').replace(/\p{Cc}/gu, ' ').replace(ILLEGAL_RE, ''));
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

  /* Map<sectionId, mappenavn> for sektionerne, der hverken er slettet eller i papirkurven.
   * En husket mappe beholdes, så længe den passer til sektionens navn. Det gør den også, når
   * mappen hedder præcis det samme som sektionen, selv om navnet har tegn, som safeName fjerner
   * (fx "Idéer #1" eller "[Projekter]"): en sektion får kun sådan et mappenavn, når den er lavet
   * af eller omdøbt efter brugerens egen mappe på disken. Først når sektionen omdøbes i appen,
   * passer navnene ikke længere, og mappen får safeName af det nye navn.
   * dirs er mapperne øverst på disken. Har en sektion ingen mappe, der passer, får den mappen
   * med præcis sit eget navn, hvis den findes, før safeName bruges: ellers ville mappen blive
   * til endnu en sektion med samme navn. */
  function sectionFolders(sections, settings, dirs = []) {
    const live = sections.filter((s) => !s.deleted && !s.trashedAt).sort(oldestFirst);
    const taken = new Set([settings.archive, settings.tasks, ...RESERVED_FILES].map(nameKey));
    const base = (s) => safeName(s.name, settings.sectionFallback || 'Sektion');
    const kept = new Map();
    for (const s of live) {
      const name = settings.sectionFolders?.[s.id];
      if (!name || !(nameKey(name) === nameKey(s.name) || fits(name, base(s))) || taken.has(nameKey(name))) continue;
      kept.set(s.id, name);
      taken.add(nameKey(name));
    }
    for (const s of live) {
      const own = kept.has(s.id) ? undefined : dirs.find((d) => nameKey(d) === nameKey(s.name));
      if (own === undefined || taken.has(nameKey(own))) continue;
      kept.set(s.id, own);
      taken.add(nameKey(own));
    }
    return new Map(live.map((s) => [s.id, kept.get(s.id) ?? uniqueName(base(s), '', taken)]));
  }

  /* Map<noteId, sti eller null>. null: noten skal ikke have en fil.
   * ctx = { sections, settings, current: Map<noteId, sti>, fallback: navnet til en titel uden
   * brugbare tegn, dirs: mapperne øverst (se sectionFolders) }. Stier skrives med "/" og er relative til den valgte mappe. */
  function desiredPaths(notes, { sections, settings, current = new Map(), fallback = 'Ny note', dirs = [] }) {
    const folders = sectionFolders(sections, settings, dirs);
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
  // locked: er noten låst for AI (se lockUnset i plan)? aiKey fortæller, om filen har låsens mærke,
  // og hvilke af AI's links der står i den; den er kun med, når der er noget at huske.
  const linksKey = (links) => (links ? shortHash(links) : '');
  const aiKey = (locked, links) => (locked ? 'L' : '') + linksKey(links);
  const aiField = (key) => (key ? { aiKey: key } : {});
  const syncFields = (note, locked = false) => ({ ...noteFields(note), ...aiField(aiKey(locked, note.aiLinks)) });
  const noteFields = (note) => ({ noteUpdatedAt: note.updatedAt || 0, title: Md.title(note.html), noteKey: shortHash(contentKey(note)) });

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

  // Er en note låst for AI? Se lockUnset under plan.
  const lockedBy = (settings) => (note) => !Ai.mayEdit(note) && (note.aiEdit !== undefined || !!settings.lockUnset);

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
   * - settings.pendingRemovals: stierne fra sidste kørsels pendingRemovals (sync gemmer dem).
   *   En forsvundet fil, som brugeren er spurgt om, bliver ved med at vente, til brugeren svarer
   *   ja (allowRemovals) eller filen dukker op igen, også hvis grænsen nu ville tillade den.
   * - allowRemovals: stierne, brugeren har svaret ja til (listen, der blev vist). Kun de noter
   *   kommer i papirkurven uden at vente; en fil, der er forsvundet siden, spørges der om igen.
   *
   * En forsvundet fil lægger kun noten i papirkurven, hvis noten ikke er rettet i appen siden
   * sidste afstemning (ny tekst eller titel; ny placering alene tæller ikke). En rettet note
   * vinder: den skrives igen på sin ønskede sti, og det er ikke en fjernelse.
   *
   * Låst for AI (se ai.js): en md-fil kan være rettet af AI, så en låst note ændres aldrig af sin fil.
   * Er filen rettet, lægges dens udgave i papirkurven (rejected), og filen skrives igen. Er den
   * slettet, flyttet eller omdøbt, lægges den tilbage (putBack). Kun AI's links kan komme ind
   * (aiLinks), og kun når teksten er den samme. Er alle filer væk på én gang, spørges der som ellers:
   * det ligner ikke en rettelse. settings.lockUnset: noter uden feltet aiEdit er låst. Det er de,
   * når brugeren har svaret på, hvem der må rette i dem.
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
    const { notes, sections, settings, index, busyId = null, allowRemovals = [], now } = state;
    const fallback = settings.fallback || 'Ny note';
    const label = settings.conflict || 'konflikt';
    const files = new Map([...state.files].filter(([p]) => !ignored(p, settings)));
    const dirs = (state.dirs || []).filter((d) => !d.startsWith('.') && nameKey(d) !== nameKey(settings.tasks));
    const notesById = new Map(notes.map((n) => [n.id, n]));
    const isLive = (n) => n && !n.deleted && !n.trashedAt;
    const isLocked = lockedBy(settings);
    const emptied = !files.size && index.size > 0;
    const oldFolders = settings.sectionFolders || {};
    const excluded = new Set(settings.excluded);

    const sectionActions = [];
    const fileActions = [];
    const noteActions = [];
    const pendingRemovals = [];

    // Filer for store til at blive læst, og filer, der ikke er UTF-8 (undecodable fra scan) eller
    // ikke kan læses lige nu (unreadable). En fil, som 9Notes selv skrev, og som ikke er rørt, er ikke med. De røres ikke, og deres noter
    // venter; en fil, der springes over, regnes aldrig som forsvundet.
    const skipped = [...files].filter(([p, f]) => (f.size > MAX_SIZE || f.undecodable || f.unreadable) && f.hash !== index.get(p)?.hash).map(([p]) => p).sort();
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
    const computed = sectionFolders(sections, settings, dirs);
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
      // Er der en låst note i mappen, beholder sektionen sit navn, og noten lægges tilbage.
      if (inside.some(([, e]) => isLive(notesById.get(e.id)) && isLocked(notesById.get(e.id)))) continue;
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
      vFolders = sectionFolders(vSections, vSettings, dirs);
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
    const away = new Map(); // låste noter, hvis fil er flyttet (→ stien nu) eller slettet (→ null)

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
      const version = Ai.fromFile(f.text);
      const place = placeOf(path, null);
      if (!Md.title(version.html) || excluded.has(place.sectionId)) return;
      ensureSection(place);
      const id = `\u0000fil:${path}`;
      fileActions.push({ type: 'import', id: null, path, html: version.html, frontmatter: version.frontmatter, ...(version.aiLinks && { aiLinks: version.aiLinks }), ...placeFields(place), createdAt: f.mtime, order: f.mtime, updatedAt: now });
      added.push({ id, html: version.html, frontmatter: version.frontmatter, sectionId: place.sectionId, archivedAt: place.archived ? now : null, createdAt: f.mtime, order: f.mtime, updatedAt: now });
      current.set(id, path);
    }
    // Den udgave, der taber, bliver en ny note med sin egen fil ved siden af originalen.
    // I en sektion, der er holdt ude, får kopien ingen fil (path null).
    // Findes kopien allerede som note (en tidligere kørsel stoppede halvvejs), laves ingen ny;
    // den får sin fil som andre noter.
    const liveKeys = new Map(notes.filter(isLive).map((n) => [contentKey(n), n.id]));
    function conflict(n, version, nextTo) {
      const html = conflictHtml(version.html, label);
      const have = liveKeys.get(contentKey({ html, frontmatter: version.frontmatter ?? null }));
      if (have !== undefined && have !== n.id) return;
      const place = placeOf(nextTo, n);
      ensureSection(place);
      const path = excluded.has(place.sectionId) ? null : freePath(dirOf(nextTo), safeName(Md.title(html), fallback));
      const id = `\u0000kopi:${nextTo}`;
      fileActions.push({ type: 'conflict', ofId: n.id, path, html, frontmatter: version.frontmatter ?? null, ...placeFields(place) });
      added.push({ id, html, frontmatter: version.frontmatter ?? null, sectionId: place.sectionId, archivedAt: place.archived ? now : null, createdAt: now, order: now, updatedAt: now });
      if (path) current.set(id, path);
    }

    // AI's links er ændret i filen. Er de også ændret i appen, gælder appen.
    const linksTouched = (n, e, version) => {
      const was = (e.aiKey ?? '').replace(/^L/, '');
      return linksKey(version.aiLinks) !== was && linksKey(n.aiLinks) === was;
    };
    function takeLinks(n, path, version) {
      fileActions.push({ type: 'aiLinks', id: n.id, path, aiLinks: version.aiLinks, updatedAt: now });
      patch(n, { aiLinks: version.aiLinks, updatedAt: now });
    }
    // Filens udgave af en låst note. Ligger den der allerede (en kørsel stoppede halvvejs, eller AI
    // prøver igen), lægges den ikke i papirkurven en gang til.
    const trashKeys = new Set(notes.filter((n) => n.trashedAt && !n.deleted).map(contentKey));
    function reject(n, version) {
      const html = conflictHtml(version.html, settings.rejected || 'ikke gemt');
      const key = contentKey({ html, frontmatter: version.frontmatter });
      if (!Md.title(version.html) || trashKeys.has(key)) return;
      trashKeys.add(key);
      fileActions.push({ type: 'rejected', ofId: n.id, html, frontmatter: version.frontmatter });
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
      const locked = isLive(n) && isLocked(n);
      const marked = !!n && (e.aiKey ?? '') !== aiKey(isLocked(n), n.aiLinks); // låsens mærke eller AI's links skal rettes i filen
      const extra = seen.has(e.id); // to poster for samme note: den første gælder
      seen.add(e.id);

      if (f && untouchable.has(path)) {
        if (n && !extra) hold.add(n.id);
        continue;
      }
      if (f && f.hash === e.hash) {
        if (!n || extra) continue; // ukendt note: filen får lov at ligge
        current.set(n.id, path);
        info.set(n.id, { edited, retitled, write: edited, mark: marked, same: true });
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
        const version = Ai.fromFile(f.text);
        if (locked) {
          const same = contentKey(version) === contentKey(n) || shortHash(contentKey(version)) === e.noteKey;
          if (!same) reject(n, version);
          else if (linksTouched(n, e, version)) takeLinks(n, path, version);
          current.set(n.id, path);
          info.set(n.id, { edited, retitled, write: true });
        } else if (!Md.title(version.html)) {
          // Filen er tom eller uden titel, fx et øjeblik under en synkronisering: den venter, til
          // der står noget i den, og noten røres ikke.
          hold.add(n.id);
        } else if (contentKey(version) === contentKey(n)) {
          fileActions.push({ type: 'link', id: n.id, path });
          if (linksTouched(n, e, version)) takeLinks(n, path, version);
          current.set(n.id, path);
          info.set(n.id, { edited, retitled, write: false });
        } else if (!edited) {
          // Teksten er kun rettet i filen. Er noten flyttet i appen, beholder den sin nye placering.
          importInto(n, path, version, placeOfNote(n), { order: now, updatedAt: now });
          if (linksTouched(n, e, version)) takeLinks(n, path, version);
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
        } else if (locked) {
          away.set(n.id, to);
          current.set(n.id, path);
          info.set(n.id, { write: edited, mark: marked });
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
      // Filen er væk. En note, der er rettet i appen siden, er nyere end sletningen: den får
      // ingen sti her og skrives derfor igen i anden runde.
      if (busy) hold.add(e.id);
      else if (locked && !emptied) {
        away.set(n.id, null);
        current.set(n.id, path);
      } else if (isLive(n) && edited) info.set(n.id, { edited, retitled, write: true });
      else trashes.push({ type: 'trash', id: e.id, path });
    }

    // Et ja gælder kun stierne, brugeren blev spurgt om. En fil, der er forsvundet siden, venter
    // og tælles for sig mod grænsen, så den bliver spurgt om igen.
    const approved = new Set(allowRemovals);
    const unapproved = trashes.filter((t) => !approved.has(t.path)).length;
    const tooMany = unapproved > MAX_REMOVALS || unapproved > index.size / 4;
    const asked = new Set(settings.pendingRemovals || []);
    // En ny fil, der ikke blev læst, kan være den forsvundne fil med nyt navn eller i en ny mappe.
    // Det kan kun ses på indholdet, så er der sådan en i samme mappe eller med samme navn, spørges der.
    const nameOf = (p) => nameKey(p.slice(p.lastIndexOf('/') + 1));
    const unread = skipped.filter((p) => !index.has(p));
    const maybeMoved = (path) => unread.some((p) => nameKey(dirOf(p)) === nameKey(dirOf(path)) || nameOf(p) === nameOf(path));
    for (const t of trashes) {
      const n = notesById.get(t.id);
      if (!approved.has(t.path) && (tooMany || asked.has(t.path) || maybeMoved(t.path))) {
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
      const version = Ai.fromFile(files.get(path).text);
      const match = unlinked.get(contentKey(version))?.shift();
      if (match) {
        // Ligger filen et andet sted, end noten hører til, følger noten filen (se import ovenfor).
        // Noten i brug får ikke import; den forbindes bare.
        const place = placeOf(path, match);
        if (match.id !== busyId && !isLocked(match) && !samePlace(place, placeOfNote(match))) importInto(match, path, match, place, { order: match.order, updatedAt: now });
        else fileActions.push({ type: 'link', id: match.id, path });
        current.set(match.id, path);
        info.set(match.id, { mark: aiKey(isLocked(match), match.aiLinks) !== aiKey(version.marked, version.aiLinks) });
      } else if (!hiddenKeys.has(contentKey(version))) {
        importNew(path);
      }
    }
    virtualSections();

    /* ---------- Anden runde: fra noterne til mappen ---------- */
    const vNotes = notes.map((n) => patched.get(n.id) ?? n).concat(added).sort(oldestFirst);
    const desired = desiredPaths(vNotes, { sections: vSections, settings: vSettings, current, fallback, dirs });
    const write = (n, path) => noteActions.push({ type: 'write', id: n.id, path, text: Ai.toFile(n, isLocked(n)) });
    // Teksten er den samme, så kun låsens mærke og AI's links rettes i filen, og resten bliver, som den er skrevet.
    const mark = (n, path) => noteActions.push({ type: 'mark', id: n.id, path });
    // En ledig sti i den ønskede mappe. Med keepName beholder filen sit navn, hvis det er ledigt.
    function target(n, want, cur, keepName) {
      const path = keepName ? join(dirOf(want), cur.slice(cur.lastIndexOf('/') + 1)) : want;
      return isFree(path, n.id) ? claim(path) : freePath(dirOf(want), safeName(Md.title(n.html), fallback), n.id);
    }

    for (const n of vNotes) {
      if (hold.has(n.id) || isTemp(n.id) && !current.has(n.id)) continue;
      const cur = current.get(n.id);
      const want = desired.get(n.id);
      const { edited = false, retitled = false, write: mustWrite = false, mark: mustMark = false, same = false } = info.get(n.id) ?? {};
      if (n.id === busyId) {
        // Noten i brug skrives kun på sin nuværende sti og kun over en uændret fil.
        if (cur && want && same && mustWrite) write(n, cur);
        else if (cur && want && same && mustMark) mark(n, cur);
        continue;
      }
      if (!want) {
        // En note uden titel, som ikke er rettet i appen, beholder sin fil.
        const gone = !isLive(n) || (vFolders.has(n.sectionId) && excluded.has(n.sectionId)) || edited;
        if (away.has(n.id)) {
          // En låst note, der ikke længere skal have en fil, og hvis fil er flyttet: den nye fil er den samme.
          if (gone && away.get(n.id) && isFree(cur, n.id)) {
            noteActions.push({ type: 'putBack', id: n.id, from: away.get(n.id), to: claim(cur), was: cur }, { type: 'remove', id: n.id, path: cur });
          }
        } else if (cur && gone && !isTemp(n.id)) {
          noteActions.push({ type: 'remove', id: n.id, path: cur });
        }
        continue;
      }
      if (away.has(n.id)) {
        // En låst note, hvis fil er flyttet eller slettet: den lægges tilbage, helst på sin gamle sti.
        const from = away.get(n.id);
        const to = target(n, want, null, false);
        if (from) noteActions.push({ type: 'putBack', id: n.id, from, to, was: cur });
        if (!from || mustWrite) write(n, to);
        else if (mustMark) mark(n, to);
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
      else if (mustMark) mark(n, to);
    }

    /* ---------- Sektionsmapperne efter kørslen ---------- */
    // Mapperne øverst, der stadig har md-filer, når handlingerne er udført.
    const after = new Set([...files.keys()].map(nameKey));
    for (const a of [...fileActions, ...noteActions]) {
      if (a.type === 'move' || a.type === 'putBack') after.delete(nameKey(a.from));
      if (a.type === 'remove') after.delete(nameKey(a.path));
      const added = a.type === 'move' || a.type === 'putBack' ? a.to : a.type === 'write' || a.type === 'conflict' ? a.path : null;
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

  /* ---------- Gennemgang og udførelse ----------
   *
   * Folder er grænsefladen til mappen (mappe-browser.js i browseren, test/fake-mappe.js i
   * testene). Alle stier er relative og bruger "/".
   * - list() → { files: [{ path, mtime, size }], dirs: [mapper øverst] }. Springer over det,
   *   9Notes ignorerer (skjulte navne, filer, der ikke er md, CLAUDE.md og AGENTS.md øverst).
   *   size er bytes på disken, samme tal som write og move giver.
   * - listTasks(navn) → { dir, files }: opgavemappens navn på disken (eller null) og md-filerne
   *   direkte i den, til opgaver.js. Stierne begynder med dir.
   * - read(path) → tekst. Samme fil skal give samme tekst hver gang. Er filen ikke gyldig UTF-8,
   *   kastes en fejl med code 'undecodable': så springes filen over i stedet for at blive læst
   *   ind med erstatningstegn (og senere skrevet tilbage uden de oprindelige bytes). Kan netop
   *   den fil ikke læses lige nu (fx låst af et andet program), er code 'unreadable', og kun den
   *   springes over. Er adgangen til mappen væk, eller er filen forsvundet, er det en anden fejl.
   * - write(path, text, expect) → { mtime, size }. Opretter mapper.
   * - move(from, to, expect) → { mtime, size }. to må ikke findes.
   * - remove(path, expect). move og remove fjerner mappen over filen, hvis den bliver tom og
   *   ikke er roden.
   * expect er det, sync tror om filen (path, for move: from): { mtime, size } betyder, at filen
   * skal findes med netop det tidspunkt og den størrelse; null betyder, at der ikke må findes en
   * fil med det navn (store og små bogstaver og Unicode-form regnes som ens). Mappen tjekker det
   * lige før den handler, og passer det ikke, kaster den en fejl med code 'changed' og rører
   * intet. Så overskriver eller fjerner 9Notes aldrig en fil, som nogen har ændret, siden sync
   * kiggede på den: sync stopper, og næste kørsel læser filen ind først. */

  // SHA-256 af teksten (UTF-8) som hex.
  async function hash(text) {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  }

  // Fejlen for "noten eller filen er ændret i mellemtiden". sync stopper, og næste kørsel planlægger forfra.
  const changedError = (what) => Object.assign(new Error(`Ændret undervejs: ${what}`), { code: 'changed' });

  /* scan(folder, index, { full }) → { files: Map<sti, { mtime, size, hash, text? }>, dirs }.
   * index er Map<sti, post> som i plan. En fil læses kun, når tidspunkt eller størrelse afviger
   * fra indekset, eller når full er sat (fx ved start, hvor en fil kan være ændret uden nyt
   * tidspunkt); ellers gælder indeksets kontrolsum. text er med, når indholdet er nyt eller
   * ændret. En fil over grænsen læses slet ikke: den får en kontrolsum, der aldrig passer med
   * indekset, så planen springer den over (skipped). Det samme gælder en fil, der ikke er UTF-8
   * (read kaster code 'undecodable'): den får undecodable: true, og for code 'unreadable' den, der
   * ikke kan læses lige nu: den får unreadable: true. Kan mappen eller en fil ellers
   * ikke læses, afvises løftet. */
  async function scan(folder, index, { full = false } = {}) {
    const listing = await folder.list();
    const files = new Map();
    for (const { path, mtime, size } of listing.files) {
      const e = index.get(path);
      if (!full && e && e.mtime === mtime && e.size === size) {
        files.set(path, { mtime, size, hash: e.hash });
      } else if (size > MAX_SIZE) {
        files.set(path, { mtime, size, hash: `ulæst:${size}:${mtime}` });
      } else {
        let text;
        try {
          text = await folder.read(path);
        } catch (err) {
          if (err?.code !== 'undecodable' && err?.code !== 'unreadable') throw err;
          files.set(path, { mtime, size, hash: `ulæst:${size}:${mtime}`, [err.code]: true });
          continue;
        }
        const h = await hash(text);
        files.set(path, { mtime, size, hash: h, ...(e?.hash === h ? {} : { text }) });
      }
    }
    return { files, dirs: listing.dirs };
  }

  /* sync({ folder, index, app, settings, busyId, allowRemovals, now, full, onProgress })
   *   → { pendingRemovals, skipped, skippedReasons, changed }. skippedReasons: sti → 'size'
   *   (for stor), 'encoding' (ikke UTF-8) eller 'unreadable' for hver fil i skipped.
   * onProgress(udført, i alt) kaldes, før den første handling og efter hver af dem.
   * index: { all() → Map, put(sti, post), delete(sti) }, gerne asynkrone.
   * app: { notes(), sections(), importNote(handling) → id, trashNote(id, baseUpdatedAt),
   *        createSection(mappe) → id, renameSection(id, mappe), saveSettings(ændringer) }.
   * - importNote får import-handlingen med sectionId slået op (også for en sektion, der lige er
   *   oprettet), og for en konfliktkopi en handling med type 'conflict', id null og createdAt,
   *   order og updatedAt = now. Uden id opretter den en ny note; ellers retter den noten.
   * - setAiLinks(id, links, { baseUpdatedAt, updatedAt }) gemmer AI's links i noten og intet andet.
   *   keepRejected({ html, frontmatter, now }) lægger en ny note direkte i papirkurven.
   * - baseUpdatedAt (på importNote-handlingen og som andet argument til trashNote) er notens
   *   updatedAt, som sync kender den. Er den levende notes updatedAt en anden, har brugeren
   *   (eller skyen) rettet noten imens: så skal importNote og trashNote kaste en fejl med code
   *   'changed' og intet ændre. trashNote skal tåle en note, der allerede er i papirkurven
   *   eller ikke findes.
   * - saveSettings får kun de felter, sync ændrer (sectionFolders, pendingRemovals), og skal
   *   flette dem ind i de gemte indstillinger, så brugerens ændringer imens ikke går tabt.
   *
   * Kører scan, plan og så handlingerne i rækkefølge, præcis som planen forventer (se plan).
   * Efter hver handling får indekset filens nye kontrolsum, tidspunkt og størrelse, så 9Notes
   * kan genkende sine egne skriverier. Note-felterne (syncFields) tages fra den udgave af
   * noten, handlingen skrev, læste ind eller forbandt, aldrig fra noten, som den er bagefter:
   * brugeren kan have skrevet videre imens, og den tekst er ikke kommet i filen.
   * Før en fil overskrives, flyttes eller fjernes, læses den igen og sammenlignes med den
   * kontrolsum, sync kender; folder får expect med (se Folder). Er filen ændret, får indeksets
   * post et tidspunkt, der ikke passer, så næste scan læser filen, og sync stopper med 'changed'.
   * Kan mappen ikke læses, afvises løftet, før appen røres. Fejler en handling, stopper
   * kørslen, og fejlen sendes videre; indekset har kun de handlinger, der blev udført. Nye og
   * omdøbte sektioners mapper og pendingRemovals gemmes også, når kørslen stopper. */
  async function sync({ folder, index, app, settings, busyId = null, allowRemovals = [], now, full = false, onProgress = () => {} }) {
    const map = await index.all();
    const { files, dirs } = await scan(folder, map, { full });
    // En fil, der er læst igen og har samme kontrolsum som i indekset, er kun blevet rørt (fx
    // nyt tidspunkt fra Google Drive) eller var mærket med mtime -1 (se expect). Indekset får
    // filens tidspunkt og størrelse, så næste scan ikke læser den igen. Noten og filen røres ikke.
    for (const [path, f] of files) {
      const e = map.get(path);
      if (!e || f.hash !== e.hash || (e.mtime === f.mtime && e.size === f.size)) continue;
      const next = { ...e, mtime: f.mtime, size: f.size };
      map.set(path, next);
      await index.put(path, next);
    }
    // Et øjebliksbillede: noterne i appen kan ændre sig, mens handlingerne udføres.
    const notes = (await app.notes()).map((n) => ({ ...n }));
    const sections = (await app.sections()).map((s) => ({ ...s }));
    const result = plan({ notes, sections, settings, index: map, files, dirs, busyId, allowRemovals, now });

    // Udgaven af hver note, som handlingerne kender den: øjebliksbilledet plus det, der er læst ind.
    const versions = new Map(notes.map((n) => [n.id, n]));
    // Filerne, som sync kender dem: fra scan og fra egne handlinger.
    const disk = new Map([...files].map(([p, f]) => [p, { mtime: f.mtime, size: f.size, hash: f.hash }]));
    const folderId = new Map(Object.entries(settings.sectionFolders || {}).map(([id, f]) => [nameKey(f), id]));
    const resolve = (a) => a.sectionId ?? (a.sectionFolder ? folderId.get(nameKey(a.sectionFolder)) ?? null : null);
    const created = {}; // sektioner, der er oprettet i denne kørsel → mappe
    const renamed = {}; // sektioner, der er omdøbt i denne kørsel → mappe

    // Én post pr. note: idets andre poster fjernes.
    async function put(path, id, entry) {
      if (id === null || id === undefined) throw new Error(`Ingen note til ${path}`);
      for (const [p, e] of map) {
        if (e.id === id && p !== path) {
          map.delete(p);
          await index.delete(p);
        }
      }
      const next = { id, ...entry };
      map.set(path, next);
      await index.put(path, next);
    }
    async function remove(path) {
      map.delete(path);
      await index.delete(path);
    }
    const scanned = (path) => {
      const f = files.get(path);
      if (!f) throw new Error(`Filen er ikke i mappen: ${path}`);
      return { hash: f.hash, mtime: f.mtime, size: f.size };
    };
    // Det, mappen skal tjekke, før den rører path. En kendt fil læses igen: en rettelse med
    // samme tidspunkt og størrelse kan scan ikke se.
    async function expect(path) {
      const known = disk.get(path);
      if (!known) return null;
      const text = await folder.read(path).catch(() => null); // forsvundet imens
      if (text === null || (await hash(text)) !== known.hash) {
        const e = map.get(path);
        if (e) {
          const marked = { ...e, mtime: -1 }; // næste scan læser filen
          map.set(path, marked);
          await index.put(path, marked);
        }
        throw changedError(path);
      }
      return { mtime: known.mtime, size: known.size };
    }
    const baseOf = (id) => versions.get(id)?.updatedAt;
    const isLocked = lockedBy(settings);
    // Mærket og AI's links, som de står i filen nu. Passer de ikke med noten, skrives filen igen.
    function fileAi(path) {
      const f = files.get(path);
      if (f?.text === undefined) return aiField(map.get(path)?.aiKey);
      const { marked, aiLinks } = Ai.fromFile(f.text);
      return aiField(aiKey(marked, aiLinks));
    }
    /* Note-felterne til en fil, som import eller link forbinder med noten. Er filen flyttet
     * udefra (notens forrige post har samme kontrolsum), har den stadig den tekst, posten
     * beskriver, også når noten er rettet siden: en write bagefter skriver notens nye tekst.
     * Stopper kørslen før den, skal indekset stadig vise, at noten er rettet, så felterne fra
     * den forrige post beholdes, som ved move. Ellers er filen notens udgave lige nu. */
    function noteFieldsFor(path, id, version) {
      const h = files.get(path)?.hash;
      const prev = [...map].find(([p, e]) => e.id === id && p !== path && e.hash === h)?.[1];
      return prev ? { noteUpdatedAt: prev.noteUpdatedAt, title: prev.title, noteKey: prev.noteKey } : noteFields(version);
    }

    let failure = null;
    try {
      let done = 0;
      const total = result.actions.length;
      if (total) onProgress(done, total);
      for (const a of result.actions) {
        if (a.type === 'newSection') {
          const id = await app.createSection(a.folder);
          folderId.set(nameKey(a.folder), id);
          created[id] = a.folder;
        } else if (a.type === 'renameSection') {
          await app.renameSection(a.id, a.folder);
          folderId.set(nameKey(a.folder), a.id);
          renamed[a.id] = a.folder;
        } else if (a.type === 'import') {
          const action = { ...a, sectionId: resolve(a), ...(a.id ? { baseUpdatedAt: baseOf(a.id) } : {}) };
          const id = (await app.importNote(action)) ?? a.id;
          const version = { ...(versions.get(id) ?? {}), id, html: a.html, frontmatter: a.frontmatter, updatedAt: a.updatedAt };
          versions.set(id, version);
          await put(a.path, id, { ...scanned(a.path), ...noteFieldsFor(a.path, id, version), ...fileAi(a.path) });
        } else if (a.type === 'conflict') {
          const action = { ...a, id: null, sectionId: resolve(a), createdAt: now, order: now, updatedAt: now };
          const id = await app.importNote(action);
          const version = { id, html: a.html, frontmatter: a.frontmatter, updatedAt: now };
          versions.set(id, version);
          if (a.path) {
            const text = Md.noteToFile(version);
            const stat = await folder.write(a.path, text, await expect(a.path));
            const h = await hash(text);
            disk.set(a.path, { ...stat, hash: h });
            await put(a.path, id, { hash: h, ...stat, ...syncFields(version) });
          }
        } else if (a.type === 'write') {
          const version = versions.get(a.id);
          // Teksten er lavet af denne udgave. Passer de ikke sammen, er der en fejl i planen, og
          // indekset ville huske en tekst, der ikke er i filen.
          if (!version || Ai.toFile(version, isLocked(version)) !== a.text) throw new Error(`Uventet tekst til ${a.path}`);
          const stat = await folder.write(a.path, a.text, await expect(a.path));
          const h = await hash(a.text);
          disk.set(a.path, { ...stat, hash: h });
          await put(a.path, a.id, { hash: h, ...stat, ...syncFields(version, isLocked(version)) });
        } else if (a.type === 'mark') {
          const version = versions.get(a.id);
          const expected = await expect(a.path);
          const text = Ai.retag(await folder.read(a.path), version, isLocked(version));
          const stat = await folder.write(a.path, text, expected);
          const h = await hash(text);
          disk.set(a.path, { ...stat, hash: h });
          const { aiKey: _old, ...rest } = map.get(a.path);
          await put(a.path, a.id, { ...rest, hash: h, ...stat, ...aiField(aiKey(isLocked(version), version.aiLinks)) });
        } else if (a.type === 'rejected') {
          await app.keepRejected({ html: a.html, frontmatter: a.frontmatter, now });
        } else if (a.type === 'aiLinks') {
          await app.setAiLinks(a.id, a.aiLinks, { baseUpdatedAt: baseOf(a.id), updatedAt: a.updatedAt });
          versions.set(a.id, { ...versions.get(a.id), aiLinks: a.aiLinks, updatedAt: a.updatedAt });
        } else if (a.type === 'putBack') {
          const e = map.get(a.was);
          const stat = await folder.move(a.from, a.to, await expect(a.from));
          disk.set(a.to, { ...stat, hash: disk.get(a.from).hash });
          disk.delete(a.from);
          await remove(a.was);
          const { id, mtime, size, ...rest } = e;
          await put(a.to, id, { ...rest, ...stat });
        } else if (a.type === 'move') {
          const e = map.get(a.from);
          if (!e) throw new Error(`Filen er ikke i indekset: ${a.from}`);
          const stat = await folder.move(a.from, a.to, await expect(a.from));
          disk.set(a.to, { ...stat, hash: disk.get(a.from).hash });
          disk.delete(a.from);
          await remove(a.from);
          // Note-felterne følger med: noten er ikke skrevet, blot flyttet.
          const { id, hash: h, mtime, size, ...noteFields } = e;
          await put(a.to, a.id ?? id, { ...noteFields, hash: h, ...stat });
        } else if (a.type === 'remove') {
          await folder.remove(a.path, await expect(a.path));
          disk.delete(a.path);
          await remove(a.path);
        } else if (a.type === 'trash') {
          const n = versions.get(a.id);
          if (n && !n.deleted && !n.trashedAt) await app.trashNote(a.id, n.updatedAt);
          await remove(a.path);
        } else if (a.type === 'link') {
          await put(a.path, a.id, { ...scanned(a.path), ...noteFieldsFor(a.path, a.id, versions.get(a.id)), ...fileAi(a.path) });
        } else {
          throw new Error(`Ukendt handling: ${a.type}`);
        }
        onProgress(++done, total);
      }
    } catch (err) {
      failure = err;
    }

    // Sektionsmapperne gemmes først nu; under kørslen skulle de gamle navne gælde. Stopper
    // kørslen, gemmes kun de sektioner, der faktisk er oprettet eller omdøbt, så de ikke bliver
    // oprettet igen. De filer, der venter på svar, huskes til næste kørsel (se plan).
    const old = settings.sectionFolders || {};
    const folders = failure ? { ...old, ...renamed, ...created } : { ...result.sectionFolders, ...created };
    const patch = {};
    const keys = new Set([...Object.keys(folders), ...Object.keys(old)]);
    if ([...keys].some((k) => folders[k] !== old[k])) patch.sectionFolders = folders;
    const pending = result.pendingRemovals;
    if (JSON.stringify(pending) !== JSON.stringify(settings.pendingRemovals || [])) patch.pendingRemovals = pending;
    const settingsChanged = Object.keys(patch).length > 0;
    if (settingsChanged) {
      try {
        await app.saveSettings(patch);
      } catch (err) {
        failure = failure ?? err;
      }
    }
    if (failure) throw failure;

    const skippedReasons = Object.fromEntries(result.skipped.map((p) => [p, files.get(p)?.unreadable ? 'unreadable' : files.get(p)?.undecodable ? 'encoding' : 'size']));
    return { pendingRemovals: pending, skipped: result.skipped, skippedReasons, changed: result.actions.length > 0 || settingsChanged };
  }

  const Mappe = { nameKey, safeName, uniqueName, fits, sectionFolders, desiredPaths, syncFields, plan, hash, scan, sync };
  if (typeof module !== 'undefined' && module.exports) module.exports = Mappe;
  else root.Mappe = Mappe;
})(typeof self !== 'undefined' ? self : this);
