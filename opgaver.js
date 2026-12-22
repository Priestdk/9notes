/* Opgaver: opgavelisterne som md-filer i opgavemappen. Her læses og rettes filerne (parse,
 * render og merge, rene funktioner), og plan og sync holder listerne og filerne ens, ligesom
 * mappe.js gør for noterne. Bruges af mappe-browser.js og testene (require). Kræver mappe.js.
 *
 * Kun linjer, der er opgaver, og listens overskrift rettes. Alt andet i filen bevares tegn for tegn. */
(function (root) {
  const Mappe = typeof module !== 'undefined' && module.exports ? require('./mappe.js') : root.Mappe;
  const { nameKey } = Mappe;

  const TASK_RE = /^([ \t]*)([-*+]|\d{1,9}[.)])([ \t]+)\[([ xX])\][ \t]+(.*\S.*)$/s;
  const REMIND_RE = /^(.*\S)[ \t]*\u23F0\uFE0F?[ \t]*(\d{4}-\d{2}-\d{2})(?:[ T]+(\d{1,2}:\d{2}))?$/su;
  const HEADING_RE = /^ {0,3}#[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/s;
  const FENCE_RE = /^[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)?(`{3,}|~{3,})/;
  const DEFAULT_TIME = '08:00';

  /* ---------- Felter ----------
   * state samler afkrydsning og påmindelse: 'x' (færdig), 'ÅÅÅÅ-MM-DD TT:MM' eller ''. */
  const two = (n) => String(n).padStart(2, '0');
  function remindText(ms) {
    const d = new Date(ms);
    return `${String(d.getFullYear()).padStart(4, '0')}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
  }
  // Lokal tid i ms, eller null, når datoen eller klokkeslættet ikke findes.
  function remindMs(s) {
    const [y, mo, d, h, mi] = s.split(/[- :]/).map(Number);
    if (h > 23 || mi > 59) return null;
    const date = new Date(y, mo - 1, d, h, mi);
    return date.getFullYear() === y && date.getMonth() === mo - 1 && date.getDate() === d ? date.getTime() : null;
  }
  const oneLine = (s) => String(s ?? '').replace(/[\r\n\u2028\u2029]+/g, ' ').trim();
  // Uden tomme linjer i enderne og uden fælles indrykning.
  function cleanDetails(s) {
    const lines = String(s ?? '').replace(/\r/g, '').split('\n').map((l) => (l.trim() ? l : ''));
    while (lines.length && !lines[0]) lines.shift();
    while (lines.length && !lines[lines.length - 1]) lines.pop();
    let common = null;
    for (const l of lines) {
      if (!l) continue;
      const ws = l.match(/^[ \t]*/)[0];
      if (common === null) common = ws;
      while (!ws.startsWith(common)) common = common.slice(0, -1);
    }
    return lines.map((l) => (l ? l.slice(common.length) : '')).join('\n').trimEnd();
  }
  const fieldsOf = (t) => ({
    text: oneLine(t.text),
    state: t.done ? 'x' : t.remindAt ? remindText(t.remindAt) : '',
    details: cleanDetails(t.details),
  });
  // Det, indekset husker om en opgave ved afstemningen: dens id, updatedAt og felter i appen.
  const snapshot = (t) => ({ id: t.id, u: t.updatedAt || 0, ...fieldsOf(t) });

  /* ---------- Læs en fil ---------- */
  const columns = (ws) => [...ws].reduce((n, c) => (c === '\t' ? n + 4 - (n % 4) : n + 1), 0);
  const indentOf = (line) => line.match(/^[ \t]*/)[0];

  /* parse(text) → { lines, eol, headingLine, heading, tasks }. lines er de rå linjer (delt ved \n).
   * En opgave er { line, end, prefix, mark, gap, text, remind, state, details }: linjerne fra line
   * til end (ikke med) er opgaven og dens detaljer. */
  function parse(text) {
    const lines = text.split('\n');
    const eol = /\r\n/.test(text) ? '\r\n' : '\n';
    const clean = lines.map((l, i) => (i ? l : l.replace(/^\ufeff/, '')).replace(/\r$/, ''));
    let i = 0;
    if (/^---[ \t]*$/.test(clean[0])) {
      const end = clean.findIndex((l, n) => n > 0 && /^(---|\.\.\.)[ \t]*$/.test(l));
      if (end > 0) i = end + 1;
    }
    while (i < clean.length && !clean[i].trim()) i++;
    const title = i < clean.length ? clean[i].match(HEADING_RE) : null;
    const heading = title && title[1].trim() ? title[1].trim() : null;
    const headingLine = heading === null ? -1 : i++;

    const tasks = [];
    // Linjen efter en kodeblok, der starter på linje n, eller null. Kun en lukket blok tæller: ellers
    // ville opgaverne under et enligt ``` se slettede ud, mens nogen er ved at skrive det.
    function afterFence(n) {
      const f = clean[n].match(FENCE_RE);
      if (!f || (f[1][0] === '`' && clean[n].slice(f[0].length).includes('`'))) return null; // ```kode``` på én linje
      const close = new RegExp(`^[ \\t]*\\${f[1][0]}{${f[1].length},}[ \\t]*$`);
      const end = clean.findIndex((l, k) => k > n && close.test(l));
      return end < 0 ? null : end + 1;
    }
    while (i < clean.length) {
      const after = afterFence(i);
      if (after !== null) {
        i = after;
        continue;
      }
      const m = clean[i].match(TASK_RE);
      if (!m) {
        i++;
        continue;
      }
      const line = i;
      const indent = columns(m[1]);
      let end = line + 1;
      for (let j = line + 1; j < clean.length; j++) {
        if (!clean[j].trim()) continue;
        if (columns(indentOf(clean[j])) < indent + 2) break;
        end = j + 1;
      }
      const done = m[4] !== ' ';
      let label = m[5].trim();
      let remind = '';
      const r = label.match(REMIND_RE);
      if (r) {
        const when = `${r[2]} ${(r[3] || DEFAULT_TIME).padStart(5, '0')}`;
        if (remindMs(when) !== null) [label, remind] = [r[1].trim(), when];
      }
      tasks.push({
        line, end, prefix: m[1], mark: m[2], gap: m[3], text: label, remind,
        state: done ? 'x' : remind, details: cleanDetails(clean.slice(line + 1, end).join('\n')),
      });
      i = end;
    }
    return { lines, eol, headingLine, heading, tasks };
  }

  /* ---------- Skriv en fil ---------- */
  const headOf = ({ prefix, mark, gap }, { text, state }) =>
    `${prefix}${mark}${gap}[${state === 'x' ? 'x' : ' '}] ${text}${state && state !== 'x' ? ` \u23F0 ${state}` : ''}`;
  const detailLines = (prefix, details) => (details ? details.split('\n').map((l) => (l ? `${prefix}    ${l}` : '')) : []);
  const byAge = (a, b) => (a.createdAt || 0) - (b.createdAt || 0) || (String(a.id) < String(b.id) ? -1 : 1);

  // En ny fil: åbne opgaver som i appen, så dem, der venter på en påmindelse, og til sidst de færdige.
  function render(name, tasks, now) {
    const rank = (t) => (t.done ? 2 : t.remindAt > now ? 1 : 0);
    const sorted = tasks.filter((t) => oneLine(t.text))
      .sort((a, b) => rank(a) - rank(b) || (a.done ? (b.updatedAt || 0) - (a.updatedAt || 0) : 0) || byAge(a, b));
    const lines = sorted.flatMap((t) => {
      const f = fieldsOf(t);
      return [headOf({ prefix: '', mark: '-', gap: ' ' }, f), ...detailLines('', f.details)];
    });
    return { text: `# ${oneLine(name)}\n${lines.length ? `\n${lines.join('\n')}\n` : ''}`, ids: sorted.map((t) => t.id) };
  }

  /* ---------- Afstem en liste ---------- */
  // Ligner to tekster hinanden så meget, at det er den samme opgave, der er rettet? Er svaret
  // forkert nej, kommer opgaven i papirkurven, og en ny oprettes; det er bedre end omvendt.
  function similar(a, b) {
    const [s, l] = [a.toLowerCase(), b.toLowerCase()].sort((x, y) => x.length - y.length);
    if (s.length >= 4 && (l.startsWith(s) || l.endsWith(s))) return 1;
    let p = 0;
    while (p < s.length && s[p] === l[p]) p++;
    let e = 0;
    while (e < s.length - p && s[s.length - 1 - e] === l[l.length - 1 - e]) e++;
    return (p + e) / l.length;
  }
  const SAME = 0.7;

  // Parrer filens opgaver med andre, der har text, state og details. → Array(index i others eller -1)
  function pair(inFile, others, { fuzzy }) {
    const result = inFile.map(() => -1);
    const free = new Set(others.keys());
    const take = (test) => inFile.forEach((t, i) => {
      if (result[i] !== -1) return;
      for (const j of free) if (test(t, others[j])) { result[i] = j; free.delete(j); return; }
    });
    take((a, b) => a.text === b.text && a.state === b.state && a.details === b.details);
    take((a, b) => a.text === b.text && a.state === b.state);
    take((a, b) => a.text === b.text);
    if (fuzzy) {
      const scores = [];
      inFile.forEach((t, i) => {
        if (result[i] === -1) for (const j of free) scores.push([similar(t.text, others[j].text), i, j]);
      });
      for (const [score, i, j] of scores.sort((a, b) => b[0] - a[0] || a[1] - b[1] || a[2] - b[2])) {
        if (score < SAME || result[i] !== -1 || !free.has(j)) continue;
        result[i] = j;
        free.delete(j);
      }
    }
    return result;
  }

  /* merge({ list, tasks, base, text, mtime, now }) → { text, ids, creates, updates, trash, name }
   * list: listen i appen. tasks: alle appens opgaver (også fra andre lister og papirkurven).
   * base: { text, name, tasks: [snapshot] } fra sidste afstemning (tasks svarer til opgaverne i
   * base.text i rækkefølge), eller null. text og mtime: filen nu.
   * Resultatet: text er filens nye tekst (den samme, når intet skal skrives) og ids dens opgaver i
   * rækkefølge (null: den næste i creates). updates: [{ id, fields }]. name: listens nye navn eller null. */
  function merge({ list, tasks, base, text, mtime, now }) {
    const file = parse(text);
    const was = base ? parse(base.text) : { tasks: [], heading: null };
    const byId = new Map(tasks.map((t) => [t.id, t]));
    const inList = (t) => !!t && !t.deleted && !t.trashedAt && t.listId === list.id;
    const known = new Set(base ? base.tasks.map((s) => s.id) : []);
    const creates = [];
    const updates = [];
    const trash = [];
    const edits = new Map(); // indeks i file.tasks → null (fjernes) eller { text, state, details }

    // Filens felter til appen. En påmindelse, der er overstået, sættes ikke.
    function stateFields(state) {
      if (state === 'x') return { done: true, remindAt: null };
      const ms = state ? remindMs(state) : null;
      return { done: false, remindAt: ms !== null && ms > now ? ms : null };
    }
    function create(t) {
      const { done, remindAt } = stateFields(t.state);
      creates.push({ text: t.text, done, ...(remindAt ? { remindAt } : {}), ...(t.details ? { details: t.details } : {}) });
      return null;
    }
    function update(t, want) {
      const have = fieldsOf(t);
      const fields = {};
      if (want.text !== have.text) fields.text = want.text;
      if (want.details !== have.details) fields.details = want.details;
      if (want.state !== have.state) {
        const s = stateFields(want.state);
        if (!!t.done !== s.done) fields.done = s.done;
        if ((t.remindAt || null) !== s.remindAt) fields.remindAt = s.remindAt;
        if (s.done) fields.remindAt = null;
      }
      if (Object.keys(fields).length) updates.push({ id: t.id, fields });
    }
    function edit(i, want) {
      const t = file.tasks[i];
      if (want.text !== t.text || want.state !== t.state || want.details !== t.details) edits.set(i, want);
    }

    const pairs = pair(file.tasks, was.tasks, { fuzzy: true });
    const loose = file.tasks.map((t, i) => ({ t, i })).filter(({ i }) => pairs[i] === -1);
    const unlinked = tasks.filter((t) => inList(t) && !known.has(t.id) && oneLine(t.text)).sort(byAge);
    const adopted = pair(loose.map(({ t }) => t), unlinked.map(fieldsOf), { fuzzy: false });
    const adoptedBy = new Map(loose.map(({ i }, n) => [i, adopted[n] === -1 ? null : unlinked[adopted[n]]]));

    const ids = [];
    const used = new Set();
    file.tasks.forEach((t, i) => {
      if (pairs[i] === -1) {
        const own = adoptedBy.get(i);
        if (!own) {
          ids.push(create(t));
          return;
        }
        // Samme opgave i filen og appen uden en fælles fortid: den nyeste gælder, og detaljer,
        // der kun står det ene sted, bevares.
        used.add(own.id);
        const have = fieldsOf(own);
        const newest = mtime > (own.updatedAt || 0) ? t : have;
        const want = { text: t.text, state: newest.state, details: !t.details ? have.details : !have.details ? t.details : newest.details };
        update(own, want);
        edit(i, want);
        ids.push(own.id);
        return;
      }
      const old = was.tasks[pairs[i]];
      const snap = base.tasks[pairs[i]];
      const own = byId.get(snap.id);
      used.add(snap.id);
      const inFile = (k) => t[k] !== old[k];
      if (!inList(own)) {
        // Væk fra listen i appen. Er teksten rettet i filen siden, bliver den til en ny opgave.
        if ((inFile('text') || inFile('details')) && mtime > (own?.updatedAt || 0)) ids.push(create(t));
        else edits.set(i, null);
        return;
      }
      const have = fieldsOf(own);
      const touched = (own.updatedAt || 0) !== snap.u;
      const inApp = (k) => touched && have[k] !== snap[k] && (k !== 'text' || have.text);
      const toFile = { text: t.text, state: t.state, details: t.details };
      const toApp = { ...have };
      for (const k of ['text', 'state', 'details']) {
        if (inFile(k) && (!inApp(k) || mtime > own.updatedAt)) toApp[k] = t[k];
        else if (inApp(k)) toFile[k] = have[k];
      }
      update(own, toApp);
      edit(i, toFile);
      ids.push(own.id);
    });

    // Opgaver, der er fjernet fra filen. Er de rettet i appen siden, skrives de igen.
    const append = [];
    for (const snap of base ? base.tasks : []) {
      const own = byId.get(snap.id);
      if (used.has(snap.id) || !inList(own)) continue;
      const have = fieldsOf(own);
      const edited = (own.updatedAt || 0) !== snap.u && ['text', 'state', 'details'].some((k) => have[k] !== snap[k]);
      if (edited) append.push(own);
      else trash.push(own.id);
    }
    append.push(...unlinked.filter((t) => !used.has(t.id)));
    append.sort(byAge);

    // Navnet: overskriften i filen eller listens navn i appen, det, der er ændret (senest).
    let name = null;
    let heading = file.heading;
    if (file.heading !== null) {
      const have = oneLine(list.name);
      const fileNamed = base ? file.heading !== was.heading : false;
      const appNamed = base ? have !== oneLine(base.name) : false;
      if (fileNamed && (!appNamed || mtime > (list.updatedAt || 0))) name = file.heading === have ? null : file.heading;
      else if (appNamed) heading = have;
    }

    // Kun de ændrede linjer skrives om.
    const { lines, eol } = file;
    const cr = eol === '\r\n' ? '\r' : '';
    const out = [];
    let at = 0;
    const last = file.tasks.length - 1;
    function addNew() {
      const like = file.tasks[last];
      const style = { prefix: like?.prefix ?? '', mark: like && /^[-*+]$/.test(like.mark) ? like.mark : '-', gap: ' ' };
      if (!append.length) return;
      if (last < 0) {
        while (out.length && !out[out.length - 1].trim()) out.pop();
        if (out.length) out.push(cr);
      }
      // Var den forrige linje filens sidste uden linjeskift, får den et nu.
      if (cr && out.length && !out[out.length - 1].endsWith('\r')) out[out.length - 1] += cr;
      for (const t of append) {
        const f = fieldsOf(t);
        for (const l of [headOf(style, f), ...detailLines(style.prefix, f.details)]) out.push(l + cr);
        ids.push(t.id);
      }
      if (at >= lines.length || last < 0) out.push('');
    }
    file.tasks.forEach((t, i) => {
      while (at < t.line) out.push(lines[at++]);
      if (!edits.has(i)) {
        while (at < t.end) out.push(lines[at++]);
      } else {
        const want = edits.get(i);
        if (want) {
          const raw = lines[t.line];
          const bom = raw.startsWith('\ufeff') ? '\ufeff' : '';
          out.push(want.text === t.text && want.state === t.state ? raw : bom + headOf(t, want) + (raw.endsWith('\r') || t.line < lines.length - 1 ? cr : ''));
          if (want.details === t.details) out.push(...lines.slice(t.line + 1, t.end));
          else {
            const extra = detailLines(t.prefix, want.details).map((l) => l + cr);
            if (cr && extra.length && !out[out.length - 1].endsWith('\r')) out[out.length - 1] += cr;
            out.push(...extra);
            if (extra.length && t.end >= lines.length) out.push('');
          }
        }
        at = t.end;
      }
      if (i === last) addNew();
    });
    while (at < lines.length) out.push(lines[at++]);
    if (last < 0) addNew();
    if (heading !== file.heading) {
      const raw = out[file.headingLine];
      out[file.headingLine] = `${raw.startsWith('\ufeff') ? '\ufeff' : ''}# ${heading}${raw.endsWith('\r') ? '\r' : ''}`;
    }
    // En streg, der er rykket op på første linje, ville blive læst som starten på frontmatter.
    const rule = (l) => /^\ufeff?---[ \t]*\r?$/.test(l ?? '');
    if (rule(out[0]) && !rule(lines[0])) out.unshift(cr);
    const next = out.join('\n');
    if (parse(next).tasks.length !== ids.length) throw new Error('Opgavefilen kan ikke skrives uden at ændre betydning');
    return { text: next, ids, creates, updates, trash, name };
  }

  /* ---------- Planen for alle lister ----------
   * Listernes poster i indekset har kind 'list' og ligger under filens sti:
   * { id, kind, hash, mtime, size, text, name, tasks: [snapshot] }. text er filens tekst og tasks
   * dens opgaver i rækkefølge ved sidste afstemning. En liste i papirkurven har ingen fil, men dens
   * post huskes under nøglen TRASHED + id, så filens anden tekst kommer med, hvis den gendannes. */
  const TRASHED = '\u0000liste/';
  const MAX_SIZE = 400000;
  const MAX_REMOVALS = 10;
  const nameOf = (path) => path.slice(path.lastIndexOf('/') + 1);
  const isLive = (r) => !!r && !r.deleted && !r.trashedAt;

  // Deler indekset i noternes og listernes poster.
  function splitIndex(map) {
    const notes = new Map();
    const lists = new Map();
    for (const [p, e] of map) (e.kind === 'list' ? lists : notes).set(p, e);
    return { notes, lists };
  }

  /* plan({ lists, tasks, settings, index, files, dir, allowRemovals, now }) → { actions, pendingRemovals, skipped }.
   * index: listernes poster. files: Map fra Mappe.scan med filerne direkte i opgavemappen. dir:
   * mappens navn på disken eller null. Handlinger:
   * - merge { id (null: ny liste), name, from (filens sti nu eller null), to, oldText, result }
   * - trash { id, path }: filen er væk, og listen skal i papirkurven
   * - removeFile { id, path, entry }: listen er væk, og filen skal fjernes
   * - forget { path, entry }: både liste og fil er væk */
  function plan({ lists, tasks, settings, index, files, dir, allowRemovals = [], now }) {
    const folder = dir ?? settings.tasks;
    const byId = new Map(lists.map((l) => [l.id, l]));
    const entries = [...index].filter(([p]) => !p.startsWith(TRASHED)).sort(([a], [b]) => (a < b ? -1 : 1));
    const actions = [];
    const pendingRemovals = [];
    const skipped = [...files].filter(([p, f]) => (f.size > MAX_SIZE || f.undecodable || f.unreadable) && f.hash !== index.get(p)?.hash).map(([p]) => p).sort();
    const untouchable = new Set(skipped);
    const newFiles = [...files.keys()].filter((p) => !index.has(p) && !untouchable.has(p)).sort();

    // Omdøbte filer: en forsvundet og en ny fil med samme indhold eller, hvis den også er rettet,
    // samme overskrift.
    const free = new Set(newFiles);
    const movedTo = new Map();
    const gone = entries.filter(([p]) => !files.has(p));
    const match = (test) => {
      for (const [p, e] of gone) {
        const to = !movedTo.has(p) && [...free].find((n) => test(e, files.get(n)));
        if (!to) continue;
        movedTo.set(p, to);
        free.delete(to);
      }
    };
    match((e, f) => f.hash === e.hash);
    match((e, f) => { const h = parse(e.text).heading; return h !== null && h === parse(f.text ?? '').heading; });

    // Optagne navne: alle filer i mappen og alle stier i indekset, også de forsvundne.
    const onDisk = new Set([...files.keys()].map((p) => nameKey(nameOf(p))));
    const taken = new Set([...onDisk, ...entries.map(([p]) => nameKey(nameOf(p)))]);
    function pathFor(name, own) {
      const base = Mappe.safeName(oneLine(name), settings.listFallback || 'Ny liste');
      if (own && !onDisk.has(nameKey(nameOf(own))) && Mappe.fits(nameOf(own).slice(0, -3), base)) return own;
      return `${folder}/${Mappe.uniqueName(base, '.md', taken)}`;
    }

    const handled = new Set(); // lister, der har en handling eller venter
    function mergeInto(list, { base, path, oldPath = null, text, mtime }) {
      handled.add(list.id);
      const result = merge({ list, tasks, base, text, mtime, now });
      const name = result.name ?? list.name;
      // Filen følger listens navn, når det er ændret i appen. Er den omdøbt udefra, beholder den sit navn.
      const renamed = base && result.name === null && oneLine(list.name) !== oneLine(base.name);
      let to = path;
      if (!path) to = pathFor(name, oldPath);
      else if (renamed && !Mappe.fits(nameOf(path).slice(0, -3), Mappe.safeName(oneLine(name), settings.listFallback || 'Ny liste'))) to = pathFor(name, null);
      actions.push({ type: 'merge', id: list.id, name, from: path, to, oldText: path ? text : null, result });
    }
    function createFrom(path) {
      const f = files.get(path);
      const name = parse(f.text).heading ?? nameOf(path).slice(0, -3);
      const result = merge({ list: { id: null, name }, tasks: [], base: null, text: f.text, mtime: f.mtime, now });
      actions.push({ type: 'merge', id: null, name, from: path, to: path, oldText: f.text, result, createdAt: Math.min(f.mtime, now) });
    }
    // Er listen eller en af dens opgaver rettet i appen siden sidste afstemning?
    function edited(list, e) {
      const known = new Map(e.tasks.map((s) => [s.id, s]));
      return oneLine(list.name) !== oneLine(e.name) || tasks.some((t) => {
        if (!isLive(t) || t.listId !== list.id) return false;
        const s = known.get(t.id);
        const have = snapshot(t);
        return !s || (have.u !== s.u && ['text', 'state', 'details'].some((k) => have[k] !== s[k]));
      });
    }

    const trashes = [];
    const fresh = [...free];
    for (const [path, e] of entries) {
      const list = byId.get(e.id);
      if (untouchable.has(path) || handled.has(e.id)) {
        handled.add(e.id);
        continue;
      }
      const cur = files.has(path) ? path : movedTo.get(path);
      if (cur) {
        const f = files.get(cur);
        const text = f.text ?? e.text;
        if (!isLive(list)) {
          if (f.hash === e.hash) actions.push({ type: 'removeFile', id: e.id, path: cur, entryPath: path, entry: list && !list.deleted ? e : null });
          else if (text.trim()) fresh.push(cur); // filen er rettet siden: den bliver til en ny liste
        } else if (!text.trim()) handled.add(e.id); // tom, fx et øjeblik under en synkronisering
        else mergeInto(list, { base: e, path: cur, text, mtime: f.mtime });
      } else if (!isLive(list)) actions.push({ type: 'forget', path, entry: list && !list.deleted ? e : null });
      else if (edited(list, e)) mergeInto(list, { base: e, path: null, oldPath: path, text: e.text, mtime: 0 });
      else {
        handled.add(e.id);
        trashes.push({ type: 'trash', id: e.id, path });
      }
    }

    // Som for noterne: mange forsvundne filer, eller en ny fil, der ikke kunne læses, giver et spørgsmål.
    const approved = new Set(allowRemovals);
    const asked = new Set(settings.pendingLists || []);
    const unapproved = trashes.filter((t) => !approved.has(t.path)).length;
    const wait = unapproved > MAX_REMOVALS || unapproved > entries.length / 4 || skipped.some((p) => !index.has(p));
    for (const t of trashes) {
      if (!approved.has(t.path) && (wait || asked.has(t.path))) pendingRemovals.push(t.path);
      else actions.push(t);
    }

    // Nye filer: samme navn som en liste uden fil lægger dem sammen; ellers bliver de nye lister.
    const waiting = lists.filter((l) => isLive(l) && !handled.has(l.id)).sort(byAge);
    for (const path of fresh.sort()) {
      const f = files.get(path);
      if (!f.text?.trim()) continue;
      const name = parse(f.text).heading ?? nameOf(path).slice(0, -3);
      const list = waiting.find((l) => !handled.has(l.id) && nameKey(oneLine(l.name)) === nameKey(name));
      if (list) mergeInto(list, { base: null, path, text: f.text, mtime: f.mtime });
      else createFrom(path);
    }
    for (const list of waiting) {
      if (handled.has(list.id)) continue;
      const old = index.get(TRASHED + list.id);
      if (old) mergeInto(list, { base: old, path: null, text: old.text, mtime: 0 });
      else {
        const { text, ids } = render(list.name, tasks.filter((t) => isLive(t) && t.listId === list.id), now);
        actions.push({ type: 'merge', id: list.id, name: list.name, from: null, to: pathFor(list.name, null), oldText: null, result: { text, ids, creates: [], updates: [], trash: [], name: null } });
      }
    }
    // En liste, der er slettet permanent, skal ikke huskes.
    for (const [key, e] of index) if (key.startsWith(TRASHED) && !(byId.get(e.id) && !byId.get(e.id).deleted)) actions.push({ type: 'forget', path: key, entry: null });
    return { actions, pendingRemovals, skipped };
  }

  /* sync({ folder, index, app, settings, allowRemovals, now, full })
   *   → { pendingRemovals, skipped, skippedReasons, fileCount }
   * folder: grænsefladen i mappe.js plus listTasks(navn) → { dir, files }. index: { all, put, delete }.
   * app: { lists(), tasks(), createList({ name, now }) → id, updateList(id, felter, { baseUpdatedAt, updatedAt }),
   *        trashList(id, baseUpdatedAt), applyTasks(listId, { creates, updates, trash }) → nye id'er,
   *        saveSettings(ændringer) }.
   * baseUpdatedAt er postens updatedAt, som sync kender den. Er den en anden nu, kaster appen
   * 'changed' og ændrer intet; applyTasks tjekker alle opgaverne, før den retter den første.
   * Appen får filens ændringer, før filen skrives, og indekset opdateres til sidst. Stopper en
   * kørsel undervejs, finder næste kørsel opgaverne igen på teksten, så der ikke kommer dubletter. */
  async function sync({ folder, index, app, settings, allowRemovals = [], now, full = false }) {
    const map = splitIndex(await index.all()).lists;
    const listing = await folder.listTasks(settings.tasks);
    const { files } = await Mappe.scan({ list: async () => ({ files: listing.files, dirs: [] }), read: (p) => folder.read(p) }, map, { full });
    const lists = (await app.lists()).map((l) => ({ ...l }));
    const tasks = (await app.tasks()).map((t) => ({ ...t }));
    const result = plan({ lists, tasks, settings, index: map, files, dir: listing.dir, allowRemovals, now });
    const listById = new Map(lists.map((l) => [l.id, l]));
    const taskById = new Map(tasks.map((t) => [t.id, t]));

    async function drop(key) {
      if (!map.delete(key)) return;
      await index.delete(key);
    }
    // Én post pr. liste. Er den uændret, skrives den ikke.
    async function put(key, entry) {
      for (const [p, e] of [...map]) if (e.id === entry.id && p !== key) await drop(p);
      if (JSON.stringify(map.get(key)) === JSON.stringify(entry)) return;
      map.set(key, entry);
      await index.put(key, entry);
    }
    // Filen skal være den, planen bygger på. Den læses igen, for en rettelse med samme tidspunkt
    // og størrelse kan scan ikke se. (Samme regel som i Mappe.sync.)
    async function expect(path) {
      const f = files.get(path);
      const text = await folder.read(path).catch(() => null);
      if (text === null || (await Mappe.hash(text)) !== f.hash) {
        const e = map.get(path);
        if (e) await put(path, { ...e, mtime: -1 });
        throw Object.assign(new Error(`Ændret undervejs: ${path}`), { code: 'changed' });
      }
      return { mtime: f.mtime, size: f.size };
    }
    const later = (t) => Math.max(now, (t.updatedAt || 0) + 1);

    async function runMerge(a) {
      const { result: r } = a;
      let id = a.id;
      if (id === null) id = await app.createList({ name: a.name, now });
      else if (r.name !== null) {
        const l = listById.get(id);
        const updatedAt = later(l);
        await app.updateList(id, { name: r.name }, { baseUpdatedAt: l.updatedAt, updatedAt });
        Object.assign(l, { name: r.name, updatedAt });
      }
      let ids = r.ids;
      if (r.creates.length || r.updates.length || r.trash.length) {
        const stamp = (tid) => ({ id: tid, baseUpdatedAt: taskById.get(tid).updatedAt, updatedAt: later(taskById.get(tid)) });
        const change = {
          creates: r.creates.map((c, i) => ({ ...c, createdAt: (a.createdAt ?? now) + i, updatedAt: now })),
          updates: r.updates.map((u) => ({ ...stamp(u.id), fields: u.fields })),
          trash: r.trash.map(stamp),
        };
        const newIds = [...(await app.applyTasks(id, change))];
        newIds.forEach((n, i) => taskById.set(n, { ...change.creates[i], id: n, listId: id }));
        for (const u of change.updates) Object.assign(taskById.get(u.id), u.fields, { updatedAt: u.updatedAt });
        ids = ids.map((x) => x ?? newIds.shift());
      }
      const f = a.from ? files.get(a.from) : null;
      let stat = f && { mtime: f.mtime, size: f.size };
      if (f && a.to !== a.from) stat = await folder.move(a.from, a.to, await expect(a.from));
      const same = f && r.text === a.oldText;
      if (!same) stat = await folder.write(a.to, r.text, f ? (a.to === a.from ? await expect(a.from) : stat) : null);
      await put(a.to, {
        id, kind: 'list', hash: same ? f.hash : await Mappe.hash(r.text), mtime: stat.mtime, size: stat.size,
        text: r.text, name: a.name, tasks: ids.map((x) => snapshot(taskById.get(x))),
      });
    }
    const keep = (key, id, entry) => (entry ? put(TRASHED + id, entry) : drop(key));

    let failure = null;
    try {
      for (const a of result.actions) {
        if (a.type === 'merge') await runMerge(a);
        else if (a.type === 'removeFile') {
          await folder.remove(a.path, await expect(a.path));
          await keep(a.entryPath, a.id, a.entry);
        } else if (a.type === 'trash') {
          await app.trashList(a.id, listById.get(a.id).updatedAt);
          await keep(a.path, a.id, map.get(a.path));
        } else await keep(a.path, a.entry?.id, a.entry);
      }
    } catch (err) {
      failure = err;
    }
    if (JSON.stringify(result.pendingRemovals) !== JSON.stringify(settings.pendingLists || [])) await app.saveSettings({ pendingLists: result.pendingRemovals });
    if (failure) throw failure;
    const skippedReasons = Object.fromEntries(result.skipped.map((p) => [p, files.get(p).unreadable ? 'unreadable' : files.get(p).undecodable ? 'encoding' : 'size']));
    return { pendingRemovals: result.pendingRemovals, skipped: result.skipped, skippedReasons, fileCount: [...map.keys()].filter((k) => !k.startsWith(TRASHED)).length };
  }

  const Opgaver = { parse, render, merge, snapshot, remindMs, remindText, splitIndex, plan, sync };
  if (typeof module !== 'undefined' && module.exports) module.exports = Opgaver;
  else root.Opgaver = Opgaver;
})(typeof self !== 'undefined' ? self : this);
