/* Mappe på computeren: kobler afstemningen i mappe.js til en rigtig mappe i Chrome (File System
 * Access API). Klassisk script, der skal indlæses efter md.js, net.js, vejledning.js, mappe.js og opgaver.js og før app.js.
 * Giver den globale NineMappe. app.js kalder NineMappe.start(), når databasen er åben, og
 * NineMappe.changed(), når en note, sektion, liste eller opgave er gemt eller kommet fra skyen.
 *
 * Kun ét vindue ad gangen arbejder med mappen: det, der har Web Lock'en '9notes-mappe'. De andre
 * vinduer beder det om at køre (BroadcastChannel) og viser dets status. Lukkes vinduet med låsen,
 * overtager et af de andre den.
 *
 * Indstillingerne ligger i lageret settings under nøglen 'mappe':
 * { handle, connected, archive, tasks, lists, excluded, fallback, sectionFallback, listFallback, conflict,
 *   sectionFolders, pendingRemovals, pendingLists, guide }. lists: opgavelisterne er med (tasks er mappens navn).
 * guide: vejledningen til AI i CLAUDE.md og AGENTS.md: { on, files: { navn: det, 9Notes skrev sidst },
 *   force: [navne, brugeren lige har valgt til] } (se vejledning.js).
 * Indekset (sidste afstemning pr. fil) ligger i lageret files med stien som nøgle, både for noter
 * og opgavelister (se Opgaver.splitIndex). */
(function () {
  'use strict';

  const LOCK = '9notes-mappe';
  const KEY = 'mappe';
  const WRITE_DELAY = 2000; // skrivning ca. 2 sekunder efter sidste ændring
  const WATCH_DELAY = 1000; // samler hændelser fra FileSystemObserver
  const RETRY_DELAY = 2000; // en kørsel, der stoppede med 'changed', prøves igen
  const MAX_RETRIES = 10; // derefter ventes der på næste udløser
  const ERROR_DELAY = 30 * 1000; // en fejl kan være forbigående (fx under en synkronisering)
  const MAX_ERROR_RETRIES = 3;
  const ACK_DELAY = 5000; // så længe ventes der på, at vinduet med låsen svarer
  const PROGRESS_DELAY = 250; // så ofte sendes fremdriften højst
  const INTERVAL = 5 * 60 * 1000; // gennemgang hvert 5. minut
  const RESERVED_FILES = Vejledning.FILES;

  const nameKey = (name) => Mappe.nameKey(name);
  const changedError = (what) => Object.assign(new Error(`Ændret undervejs: ${what}`), { code: 'changed' });
  const isMissing = (err) => err && (err.name === 'NotFoundError' || err.name === 'TypeMismatchError');

  /* ---------- Folder oven på FileSystemDirectoryHandle ----------
   * Samme grænseflade og adfærd som test/fake-mappe.js (se Folder i mappe.js). tasks er
   * opgavemappens navn: list() springer filerne i den over; de hentes med listTasks(). */
  function createFolder(root, { tasks } = {}) {
    const split = (path) => {
      const parts = path.split('/');
      return { dirs: parts.slice(0, -1), name: parts[parts.length - 1] };
    };
    async function dirAt(parts, create) {
      let dir = root;
      for (const p of parts) dir = await dir.getDirectoryHandle(p, { create });
      return dir;
    }
    async function dirOrNull(parts) {
      try {
        return await dirAt(parts, false);
      } catch (err) {
        if (isMissing(err)) return null;
        throw err;
      }
    }
    // Posten i mappen, der har samme navn, når store og små bogstaver og Unicode-form regnes som ens.
    async function sameName(dir, name) {
      for await (const [n, handle] of dir.entries()) if (nameKey(n) === nameKey(name)) return { name: n, handle };
      return null;
    }
    // Kontrakten i mappe.js: { mtime, size } = filen skal være netop sådan; null = intet navn må
    // findes; undefined = intet tjek. Passer det ikke, kastes 'changed', og intet er rørt.
    async function check(path, expect) {
      if (expect === undefined) return;
      const { dirs, name } = split(path);
      const dir = await dirOrNull(dirs);
      const found = dir && (await sameName(dir, name));
      let ok;
      if (expect === null) ok = !found;
      else if (found && found.name === name && found.handle.kind === 'file') {
        const f = await found.handle.getFile();
        ok = f.lastModified === expect.mtime && f.size === expect.size;
      } else ok = false;
      if (!ok) throw changedError(path);
    }
    // Tidspunkt og størrelse efter en skrivning. Har filen ikke det antal bytes, der blev skrevet,
    // har nogen skrevet i den lige bagefter: mtime -1 får næste gennemgang til at læse den.
    async function statOf(handle, bytes) {
      const f = await handle.getFile();
      return { mtime: bytes === undefined || f.size === bytes ? f.lastModified : -1, size: f.size };
    }
    async function writeData(dir, name, data) {
      const handle = await dir.getFileHandle(name, { create: true });
      // Chrome skriver i en midlertidig fil (navn.crswap) og bytter først ved close().
      const w = await handle.createWritable();
      try {
        await w.write(data);
        await w.close();
      } catch (err) {
        await w.abort().catch(() => {});
        throw err;
      }
      return handle;
    }
    // Fjerner de mapper over filen, der er blevet tomme, men aldrig roden. removeEntry uden
    // recursive fejler, hvis mappen ikke er tom, så en mappe med andre filer bliver stående.
    async function prune(parts) {
      for (let i = parts.length; i > 0; i--) {
        try {
          const parent = await dirAt(parts.slice(0, i - 1), false);
          await parent.removeEntry(parts[i - 1]);
        } catch {
          return;
        }
      }
    }

    return {
      // Hele mappen eller en fejl. En halv liste ville ligne forsvundne filer.
      async list() {
        const files = [];
        const dirs = [];
        async function walk(dir, prefix, top) {
          for await (const [name, handle] of dir.entries()) {
            if (name.startsWith('.')) continue;
            if (handle.kind === 'directory') {
              if (top) dirs.push(name);
              if (top && tasks && nameKey(name) === nameKey(tasks)) continue;
              await walk(handle, `${prefix}${name}/`, false);
            } else if (/\.md$/i.test(name) && !(top && RESERVED_FILES.some((r) => nameKey(r) === nameKey(name)))) {
              const f = await handle.getFile();
              files.push({ path: prefix + name, mtime: f.lastModified, size: f.size });
            }
          }
        }
        await walk(root, '', true);
        return { files, dirs };
      },
      async listTasks(name) {
        const found = await sameName(root, name);
        if (found?.handle.kind !== 'directory') return { dir: null, files: [] };
        const files = [];
        for await (const [n, handle] of found.handle.entries()) {
          if (n.startsWith('.') || handle.kind !== 'file' || !/\.md$/i.test(n)) continue;
          const f = await handle.getFile();
          files.push({ path: `${found.name}/${n}`, mtime: f.lastModified, size: f.size });
        }
        return { dir: found.name, files };
      },
      // Teksten, som den står i filen, også med BOM (md.js fjerner den, når noten læses ind).
      // Er filen ikke gyldig UTF-8, kastes code 'undecodable', og sync springer den over: læst
      // med erstatningstegn ville filens oprindelige bytes gå tabt, når noten blev skrevet tilbage.
      async read(path) {
        const { dirs, name } = split(path);
        let data;
        try {
          data = await (await (await (await dirAt(dirs, false)).getFileHandle(name)).getFile()).arrayBuffer();
        } catch (err) {
          // NotReadableError gælder kun denne fil (fx låst af et andet program). Manglende adgang og
          // en fil, der er forsvundet, har andre navne og stopper kørslen.
          const code = err.name === 'NotReadableError' ? { code: 'unreadable' } : {};
          throw Object.assign(new Error(`${path}: ${err.message}`), { name: err.name, path, ...code });
        }
        try {
          return new TextDecoder('utf-8', { ignoreBOM: true, fatal: true }).decode(data);
        } catch {
          throw Object.assign(new Error(`${path}: ikke UTF-8`), { code: 'undecodable', path });
        }
      },
      // CLAUDE.md eller AGENTS.md øverst: { path, text, stat }. Findes den ikke, er text og stat null.
      async top(name) {
        const found = await sameName(root, name);
        if (!found) return { path: name, text: null, stat: null };
        if (found.handle.kind !== 'file') throw new Error(`${found.name} er en mappe`);
        const f = await found.handle.getFile();
        return { path: found.name, text: await this.read(found.name), stat: { mtime: f.lastModified, size: f.size } };
      },
      async write(path, text, expect) {
        await check(path, expect);
        const { dirs, name } = split(path);
        const data = new TextEncoder().encode(text);
        const handle = await writeData(await dirAt(dirs, true), name, data);
        return statOf(handle, data.length);
      },
      async move(from, to, expect) {
        await check(from, expect);
        const src = split(from);
        const dst = split(to);
        const sameKey = nameKey(from) === nameKey(to);
        // Målet må ikke findes (et kapløb med en anden, der lige har lavet filen).
        if (!sameKey) await check(to, null);
        const fromDir = await dirAt(src.dirs, false);
        const handle = await fromDir.getFileHandle(src.name);
        const toDir = await dirAt(dst.dirs, true);
        let moved = null;
        if (typeof handle.move === 'function') {
          try {
            await handle.move(toDir, dst.name);
            moved = await toDir.getFileHandle(dst.name);
          } catch (err) {
            // move() findes, men virker ikke for alle mapper. Er intet sket, kopieres filen i stedet.
            if (sameKey || err?.name === 'NotAllowedError') throw err;
            await check(from, expect);
            await check(to, null);
          }
        }
        if (!moved) {
          // Uden move(): kopiér og fjern. Et navn, der kun skifter store og små bogstaver, ville
          // her overskrive sig selv på macOS og derefter blive fjernet.
          if (sameKey) throw new Error(`Kan ikke omdøbe ${from} til ${to} i denne browser`);
          const data = await (await handle.getFile()).arrayBuffer();
          moved = await writeData(toDir, dst.name, data);
          // Er kilden rettet, mens kopien blev skrevet (fx gemt i Obsidian), eller kan den ikke
          // fjernes, fjernes kopien i stedet, og kilden bliver, som den er. Ellers ville kopien
          // blive læst ind som en ny note.
          try {
            await check(from, expect);
            await fromDir.removeEntry(src.name);
          } catch (err) {
            await toDir.removeEntry(dst.name).catch(() => toDir.removeEntry(dst.name)).catch(() => {});
            throw err;
          }
        }
        await prune(src.dirs);
        return statOf(moved);
      },
      async remove(path, expect) {
        await check(path, expect);
        const { dirs, name } = split(path);
        await (await dirAt(dirs, false)).removeEntry(name);
        await prune(dirs);
      },
    };
  }

  /* ---------- Lokale lagre (via app.js) ---------- */
  const local = () => window.nineApp.local;
  const loadSettings = async () => (await local().get('settings', KEY)) || null;
  const saveSettings = (patch) => local().merge('settings', KEY, patch);
  const index = {
    async all() {
      return new Map((await local().getAll('files')).map(({ path, ...entry }) => [path, entry]));
    },
    put: (path, entry) => local().put('files', { ...entry, path }),
    delete: (path) => local().delete('files', path),
  };

  /* ---------- Status ---------- */
  // pendingRemovals: stierne til alle forsvundne filer, der ventes svar om; pendingLists er dem af
  // dem, der er opgavelister. skippedReasons: sti → 'size' (for stor), 'encoding' (ikke UTF-8) eller 'unreadable' (kan ikke
  // læses lige nu) for filerne i skipped. failures: fejl i træk. progress: { done, total } under
  // en kørsel, ellers null. guide: CLAUDE.md og AGENTS.md → 'ok', 'edited' (rettet af andre) eller 'error'.
  let status = { state: 'off', folderName: null, lastSync: null, fileCount: 0, skipped: [], skippedReasons: {}, pendingRemovals: [], pendingLists: [], guide: {}, error: null, failures: 0, progress: null };
  const listeners = new Set();
  function setStatus(patch) {
    status = { ...status, ...patch };
    if (status.state !== 'error') Object.assign(status, { error: null, failures: 0 });
    for (const cb of listeners) {
      try {
        cb(NineMappe.status());
      } catch (err) {
        console.warn('Mappe: fejl i onStatus', err);
      }
    }
    if (holder) channel?.postMessage({ type: 'status', status });
  }

  /* ---------- Kørsler ---------- */
  let holder = false; // dette vindue har låsen
  let channel = null;
  let running = null; // løftet for køen
  let queued = null; // { full, allowRemovals: stierne, brugeren har sagt ja til } til næste kørsel
  const ops = []; // ændringer af mappen og indstillingerne, der venter på deres tur i køen
  let connected = false; // en mappe er valgt og forbundet (fra indstillingerne)
  let retries = 0;
  let changeTimer = null;
  let retryTimer = null;
  let watchTimer = null;
  let observer = null;
  let observed = null;

  /* Én kø pr. vindue med låsen: ændringer (ops: connect, disconnect, setExcluded) og kørsler
   * skiftes aldrig midt i hinanden. En ændring venter, til kørslen i gang er færdig, så en
   * kørsel mod den gamle mappe ikke kan skrive i indekset, efter det er ryddet. Ændringerne
   * går før ventende kørsler, så de kører med de nye indstillinger. Løftet opfyldes, når køen
   * er tom. */
  function pump() {
    if (!running) {
      running = (async () => {
        while (ops.length || queued) {
          if (ops.length) {
            const { fn, resolve, reject } = ops.shift();
            await fn().then(resolve, reject);
          } else {
            const next = queued;
            queued = null;
            await syncOnce(next);
          }
        }
      })().finally(() => {
        running = null;
      });
    }
    return running;
  }

  // Kører sync nu eller efter det, der er i køen (ønskerne lægges sammen, og et ja gælder
  // stierne fra begge). Kaster aldrig: udfaldet står i status. I et vindue uden låsen bedes
  // vinduet med låsen om at køre.
  function run({ full = false, allowRemovals = [] } = {}) {
    if (!Array.isArray(allowRemovals)) allowRemovals = []; // fx en besked fra en ældre udgave i et andet vindue
    if (!holder) {
      channel?.postMessage({ type: 'run', full, allowRemovals: [...allowRemovals] });
      return Promise.resolve();
    }
    queued = { full: full || !!queued?.full, allowRemovals: [...new Set([...(queued?.allowRemovals ?? []), ...allowRemovals])] };
    return pump();
  }

  // Stiller en ændring (OPS) i kø. Løftet opfyldes, når ændringen er udført.
  function enqueue(name, args) {
    return new Promise((resolve, reject) => {
      ops.push({ fn: () => OPS[name](...args), resolve, reject });
      pump();
    });
  }

  // Udfører en ændring og venter, til køen er tom. Et vindue uden låsen sender den til vinduet
  // med låsen og venter på, at ændringen (ikke kørslen bagefter) er udført.
  async function perform(name, args) {
    if (holder) {
      await enqueue(name, args);
      await running;
      return;
    }
    if (!channel) throw busyError();
    await new Promise((resolve, reject) => {
      const id = crypto.randomUUID();
      const op = { name, args, resolve, reject, timer: null };
      sent.set(id, op);
      sendOp(id, op);
    });
  }

  // Ændringer, der er sendt til vinduet med låsen og ikke er udført endnu. Svarer det ikke, meldes
  // en fejl. Får et andet vindue låsen imens, sendes de igen; at udføre en ændring to gange skader ikke.
  const sent = new Map();
  const busyError = () => Object.assign(new Error('Et andet vindue bruger mappen og svarer ikke'), { code: 'busy' });
  function sendOp(id, op) {
    clearTimeout(op.timer);
    op.timer = setTimeout(() => {
      sent.delete(id);
      op.reject(busyError());
    }, ACK_DELAY);
    channel.postMessage({ type: 'op', id, name: op.name, args: op.args });
  }
  function settleOp(id, error) {
    const op = sent.get(id);
    if (!op) return;
    sent.delete(id);
    clearTimeout(op.timer);
    if (error) op.reject(new Error(error));
    else op.resolve();
  }
  // Dette vindue har fået låsen: det udfører selv det, der ikke nåede at blive udført.
  function takeOverOps() {
    for (const [id, op] of sent) enqueue(op.name, op.args).then(() => settleOp(id), (err) => settleOp(id, err?.message || String(err)));
  }
  async function onOp({ id, name, args }) {
    if (id) channel.postMessage({ type: 'ack', id });
    let error = null;
    try {
      await enqueue(name, args);
    } catch (err) {
      console.warn('Mappe:', err);
      error = err?.message || String(err);
    }
    if (id) channel.postMessage({ type: 'done', id, error });
  }

  const OPS = {
    /* Er det en anden mappe end den gemte, eller er resetIndex sat, glemmes indekset,
     * sektionsmapperne og de ventende fjernelser: de handler om den anden mappe. Reserverede
     * navne følger appens sprog i en ny mappe og bliver ellers. */
    async connect(handle, { excluded, archive, tasks, lists, resetIndex = false } = {}) {
      const old = (await loadSettings()) || {};
      const other = !!old.handle && !(await old.handle.isSameEntry(handle).catch(() => false));
      const fresh = resetIndex || other || !old.handle;
      const d = window.nineApp.folderDefaults();
      if (resetIndex || other) await local().clear('files');
      await saveSettings({
        handle,
        connected: true,
        archive: archive ?? (fresh ? d.archive : old.archive ?? d.archive),
        tasks: tasks ?? (fresh ? d.tasks : old.tasks ?? d.tasks),
        lists: lists ?? (fresh ? false : old.lists ?? false),
        excluded: excluded ?? old.excluded ?? [],
        fallback: d.fallback,
        sectionFallback: d.sectionFallback,
        listFallback: d.listFallback,
        conflict: d.conflict,
        ...(resetIndex || other ? { sectionFolders: {}, pendingRemovals: [], pendingLists: [], guide: null } : {}),
      });
      connected = true;
      setStatus({ state: 'ok', folderName: handle.name, skipped: [], skippedReasons: {}, pendingRemovals: [], pendingLists: [] });
      queued = { full: true, allowRemovals: [] }; // et ja til fjernelser gjaldt den gamle mappe
    },
    async disconnect() {
      await saveSettings({ connected: false });
      connected = false;
      stopWatching();
      setStatus({ state: 'off' });
    },
    // Slås listerne fra, bliver filerne og indekset, som de er, så det kan fortsætte senere.
    async setLists(on) {
      await saveSettings({ lists: !!on, listFallback: window.nineApp.folderDefaults().listFallback, ...(on ? {} : { pendingLists: [] }) });
      queued = { full: true, allowRemovals: [] };
    },
    // Slås vejledningen fra, fjerner næste kørsel kun det, 9Notes selv har skrevet.
    async setGuide(on) {
      const files = (await loadSettings())?.guide?.files ?? {};
      await saveSettings({ guide: { on: !!on, files, force: on ? [...RESERVED_FILES] : [] } });
      queued = { full: !!queued?.full, allowRemovals: [] };
    },
    async setExcluded(ids) {
      await saveSettings({ excluded: [...ids] });
      queued = { full: !!queued?.full, allowRemovals: [] };
    },
  };

  /* Skriver eller fjerner vejledningen i CLAUDE.md og AGENTS.md. Kører efter noterne, så stien til
   * brugerens regler er kendt. En fejl i en af filerne må ikke stoppe noterne; der prøves igen i
   * næste kørsel. Mangler adgangen til mappen, går fejlen videre. */
  async function syncGuide(folder, settings) {
    const guide = settings.guide;
    if (!guide || (!guide.on && !Object.keys(guide.files).length)) return {};
    const found = Vejledning.find(await window.nineApp.folderApp.notes(), { titleOf: Md.title, key: Net.key });
    const rules = found.note && [...Opgaver.splitIndex(await index.all()).notes].find(([, e]) => e.id === found.note.id)?.[0];
    const next = Vejledning.block({
      lang: window.nineApp.folderDefaults().lang, archive: settings.archive, tasks: settings.tasks, lists: !!settings.lists,
      rules: rules || null, missing: found.note ? 'outside' : found.state,
    });
    const files = { ...guide.files };
    let force = guide.force || [];
    const states = {};
    for (const name of RESERVED_FILES) {
      try {
        const file = await folder.top(name);
        if (guide.on) {
          const r = Vejledning.insert(file.text, next, files[name], force.includes(name));
          if (r.state === 'write') await folder.write(file.path, r.text, file.stat);
          if (r.rec) files[name] = r.rec;
          states[name] = r.state === 'edited' ? 'edited' : 'ok';
          force = force.filter((f) => f !== name);
        } else if (files[name]) {
          const r = Vejledning.remove(file.text, files[name]);
          if (r.state === 'write') await folder.write(file.path, r.text, file.stat);
          if (r.state === 'delete') await folder.remove(file.path, file.stat);
          delete files[name];
        }
      } catch (err) {
        if (err?.name === 'NotAllowedError' || err?.name === 'SecurityError') throw err;
        console.warn(`Mappe: vejledningen i ${name}`, err);
        states[name] = 'error';
      }
    }
    const saved = { on: guide.on, files, force };
    if (JSON.stringify(saved) !== JSON.stringify(guide)) await saveSettings({ guide: saved });
    return states;
  }

  async function permissionOf(handle) {
    if (typeof handle.queryPermission !== 'function') return 'granted';
    return handle.queryPermission({ mode: 'readwrite' });
  }

  async function syncOnce({ full, allowRemovals }) {
    clearTimeout(retryTimer);
    let shown = 0;
    const onProgress = (done, total) => {
      if (Date.now() - shown < PROGRESS_DELAY) return;
      shown = Date.now();
      setStatus({ progress: { done, total } });
    };
    let settings;
    try {
      settings = await loadSettings();
      connected = !!settings?.handle && !!settings.connected;
      if (!connected) {
        stopWatching();
        if (status.state !== 'off') setStatus({ state: 'off' });
        return;
      }
      if (status.folderName !== settings.handle.name) setStatus({ folderName: settings.handle.name });
      if ((await permissionOf(settings.handle)) !== 'granted') {
        setStatus({ state: 'needsPermission' });
        return;
      }
      await watch(settings.handle);
      const folder = createFolder(settings.handle, { tasks: settings.tasks });
      const app = { ...window.nineApp.folderApp, saveSettings };
      const result = await Mappe.sync({
        folder, app, settings, index: { ...index, all: async () => Opgaver.splitIndex(await index.all()).notes }, busyId: window.nineApp.busyId(), allowRemovals, now: Date.now(), full, onProgress,
      });
      const listResult = settings.lists
        ? await Opgaver.sync({ folder, index, app: { ...window.nineApp.listApp, saveSettings }, settings, allowRemovals, now: Date.now(), full })
        : { pendingRemovals: [], skipped: [], skippedReasons: {}, fileCount: 0 };
      const guide = await syncGuide(folder, settings);
      retries = 0;
      // Filerne, der hører til en note eller en opgaveliste.
      const fileCount = Opgaver.splitIndex(await index.all()).notes.size + listResult.fileCount;
      const pendingRemovals = [...result.pendingRemovals, ...listResult.pendingRemovals];
      setStatus({
        state: pendingRemovals.length ? 'confirmRemovals' : 'ok',
        lastSync: Date.now(), fileCount,
        skipped: [...result.skipped, ...listResult.skipped], skippedReasons: { ...result.skippedReasons, ...listResult.skippedReasons },
        pendingRemovals, pendingLists: listResult.pendingRemovals, guide, progress: null,
      });
    } catch (err) {
      if (status.progress) setStatus({ progress: null });
      if (err?.code === 'changed') {
        // Noten eller filen blev ændret undervejs: ikke en fejl, bare prøv igen om lidt. Et ja til
        // fjernelser gælder kun den kørsel, brugeren sagde ja til; ellers spørges der igen.
        if (++retries <= MAX_RETRIES) retryTimer = setTimeout(() => run({ full }), RETRY_DELAY);
        else retries = 0; // næste udløser får alle sine forsøg
        return;
      }
      if (err?.name === 'NotAllowedError' || err?.name === 'SecurityError') {
        const still = settings?.handle && (await permissionOf(settings.handle).catch(() => 'denied'));
        if (still !== 'granted') {
          setStatus({ state: 'needsPermission' });
          return;
        }
      }
      // Mappen kan ikke læses (fx under en synkronisering eller efter en flytning): pause til
      // næste udløser. sync har ikke rørt noterne, når list() eller read() fejler.
      console.warn('Mappe: afstemningen fejlede', err);
      const failures = status.failures + 1;
      setStatus({ state: 'error', error: err?.message || String(err), failures });
      if (failures <= MAX_ERROR_RETRIES) retryTimer = setTimeout(() => run({ full }), ERROR_DELAY);
    }
  }

  /* ---------- Overvågning ---------- */
  async function watch(handle) {
    if (observed && (await observed.isSameEntry(handle).catch(() => false))) return;
    stopWatching();
    observed = handle;
    if (typeof FileSystemObserver !== 'function') return;
    try {
      observer = new FileSystemObserver(() => {
        clearTimeout(watchTimer);
        watchTimer = setTimeout(() => run(), WATCH_DELAY);
      });
      await observer.observe(handle, { recursive: true });
    } catch (err) {
      console.warn('Mappe: kan ikke overvåge mappen; gennemgår den med faste mellemrum', err);
      observer = null;
    }
  }
  function stopWatching() {
    observer?.disconnect();
    observer = null;
    observed = null;
    clearTimeout(watchTimer);
  }

  // Holder låsen, så længe vinduet er åbent. Er den optaget, stilles der i kø, så dette vindue
  // overtager, når vinduet med låsen lukkes.
  function takeLock(onLock) {
    const hold = () => new Promise(() => {});
    if (!navigator.locks) {
      onLock();
      return;
    }
    navigator.locks.request(LOCK, { ifAvailable: true }, (lock) => {
      if (lock) {
        onLock();
        return hold();
      }
      navigator.locks.request(LOCK, () => {
        onLock();
        return hold();
      });
    });
  }

  /* ---------- Grænsefladen ---------- */
  const NineMappe = {
    // Kun på computer i en browser, der kan vælge en mappe.
    get supported() {
      return typeof window.showDirectoryPicker === 'function' && !matchMedia('(max-width: 700px)').matches;
    },

    start() {
      if (typeof BroadcastChannel === 'function') {
        channel = new BroadcastChannel(LOCK);
        channel.onmessage = ({ data }) => {
          if (holder && data?.type === 'run') run(data);
          else if (holder && data?.type === 'op' && OPS[data.name]) onOp(data);
          else if (data?.type === 'ack') clearTimeout(sent.get(data.id)?.timer);
          else if (data?.type === 'done') settleOp(data.id, data.error);
          else if (!holder && data?.type === 'holder') sent.forEach((op, id) => sendOp(id, op));
          else if (holder && data?.type === 'hello') channel.postMessage({ type: 'status', status });
          else if (!holder && data?.type === 'status') setStatus(data.status);
        };
        channel.postMessage({ type: 'hello' });
      }
      // Så changed() virker, allerede mens den første fulde afstemning kører.
      loadSettings().then((s) => {
        connected = !!s?.handle && !!s.connected;
      }).catch(() => {});
      takeLock(() => {
        holder = true;
        channel?.postMessage({ type: 'holder' });
        takeOverOps();
        run({ full: true });
      });
      window.addEventListener('focus', () => run());
      setInterval(() => run(), INTERVAL);
    },

    // Viser vælgeren. Skal kaldes fra et klik.
    async choose() {
      const handle = await window.showDirectoryPicker({ id: LOCK, mode: 'readwrite' });
      const settings = await loadSettings();
      const sameAsBefore = !!settings?.handle && (await settings.handle.isSameEntry(handle).catch(() => false));
      const tasks = (sameAsBefore && settings.tasks) || window.nineApp.folderDefaults().tasks;
      const folder = createFolder(handle, { tasks });
      const { files } = await folder.list();
      const listFiles = (await folder.listTasks(tasks)).files.length;
      return { handle, sameAsBefore, fileCount: files.length, tasks, listFiles, lists: sameAsBefore && settings.lists !== undefined ? settings.lists : !listFiles };
    },

    /* Gemmer mappen og kører den første afstemning (se OPS.connect). I et vindue uden låsen gør
     * vinduet med låsen det; status kommer derfra. */
    connect(handle, options = {}) {
      return perform('connect', [handle, options]);
    },

    // Filerne og noterne bliver, hvor de er. Handle og indeks huskes, så samme mappe kan fortsætte.
    disconnect() {
      return perform('disconnect', []);
    },

    // Kaldes, når en note, sektion, liste eller opgave er gemt: afstemningen kører 2 sekunder efter sidste ændring.
    changed() {
      if (!holder || !connected) return;
      clearTimeout(changeTimer);
      changeTimer = setTimeout(() => run(), WRITE_DELAY);
    },
    status() {
      return { ...status, skipped: [...status.skipped], skippedReasons: { ...status.skippedReasons }, pendingRemovals: [...status.pendingRemovals], pendingLists: [...(status.pendingLists || [])], guide: { ...status.guide } };
    },

    onStatus(callback) {
      listeners.add(callback);
      return () => listeners.delete(callback);
    },

    // Beder om adgang igen. Skal kaldes fra et klik.
    async grant() {
      const settings = await loadSettings();
      if (!settings?.handle) return;
      const state = typeof settings.handle.requestPermission === 'function'
        ? await settings.handle.requestPermission({ mode: 'readwrite' }) : 'granted';
      if (state === 'granted') await run({ full: true });
    },

    // Brugeren har sagt ja til, at noterne og listerne til de forsvundne filer kommer i papirkurven. paths er
    // stierne, brugeren så. Kun de noter kommer i papirkurven; er flere filer forsvundet siden,
    // spørges der om dem for sig.
    confirmRemovals(paths) {
      return run({ allowRemovals: [...paths] });
    },

    // Antal md-filer i opgavemappen, som ikke hører til en liste endnu.
    async newListFiles() {
      const settings = await loadSettings();
      const known = Opgaver.splitIndex(await index.all()).lists;
      const { files } = await createFolder(settings.handle).listTasks(settings.tasks);
      return files.filter((f) => !known.has(f.path)).length;
    },

    // Tager opgavelisterne med i mappen eller holder op med det.
    setLists(on) {
      return perform('setLists', [!!on]);
    },

    // Lægger vejledningen til AI i CLAUDE.md og AGENTS.md eller fjerner den igen.
    setGuide(on) {
      return perform('setGuide', [!!on]);
    },

    // De af filerne til vejledningen, der findes i forvejen med noget i.
    async guideFiles() {
      const folder = createFolder((await loadSettings()).handle);
      const names = [];
      for (const name of RESERVED_FILES) {
        const file = await folder.top(name);
        if (file.text?.trim()) names.push(file.path);
      }
      return names;
    },

    setExcluded(ids) {
      return perform('setExcluded', [[...ids]]);
    },

    createFolder, // til test fra konsollen
  };

  window.NineMappe = NineMappe;
})();
