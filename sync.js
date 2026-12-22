/* Sync mellem enheder via Firebase (Google-login + Firestore).
 * IndexedDB i app.js er stadig appens database; Firestore er kun mødestedet. Nyeste updatedAt vinder.
 * Der er to tilstande:
 *   plain   kontoen er ikke skiftet endnu: users/{uid}/{notes|tasks|lists|sections}/{id}, læsbart som før
 *   locked  alt er låst med kontoens nøgle: users/{uid}/{e_notes|…}/{id} (se laas.js og krypto.js)
 * Mangler enheden nøglen, er mode null: så sendes og hentes intet, og appen virker lokalt. */
import * as config from './firebase-config.js';

const { firebaseConfig, bridgeKey = null } = config;
const { Laas } = window;
const { STORES } = Laas;
const V = '13.4.0';
const RETRY = 60_000;
const button = document.getElementById('syncStatus');

if (firebaseConfig) init();

async function init() {
  const [{ initializeApp }, A, F] = await Promise.all([
    import(`https://www.gstatic.com/firebasejs/${V}/firebase-app.js`),
    import(`https://www.gstatic.com/firebasejs/${V}/firebase-auth.js`),
    import(`https://www.gstatic.com/firebasejs/${V}/firebase-firestore.js`),
  ]);
  const app = initializeApp(firebaseConfig);
  const auth = A.getAuth(app);
  const db = F.initializeFirestore(app, { ignoreUndefinedProperties: true });
  // Kun til afprøvning: findes ikke i den rigtige firebase-config.js.
  if (firebaseConfig.emulator) {
    A.connectAuthEmulator(auth, firebaseConfig.emulator.auth, { disableWarnings: true });
    F.connectFirestoreEmulator(db, ...firebaseConfig.emulator.firestore);
  }
  const { nineApp } = window;

  let user = null;
  let laas = null;
  let mode = null;         // 'plain', 'locked' eller null (pause)
  let lock = { state: 'signedOut' }; // se status() i laas.js; desuden checking, error og working
  let epoch = 0;           // tæller op ved hver ny start, så gamle svar ignoreres
  let starting = false;    // første hentning og afsendelse er ikke færdig
  let busy = false;        // denne enhed er selv ved at ændre kontoens nøgle
  let retryTimer = null;
  let unsubscribers = [];
  let failed = false;      // en ændring kunne ikke sendes: prøves igen ved næste pushPending
  let unread = new Set();  // poster i skyen, der ikke kunne låses op
  let seen = new Map();    // "store/id" -> updatedAt i skyen, som den er hentet (kun locked)
  let pushing = 0;
  const queue = new Map(); // "store/id" -> [store, rec]; samler hurtige ændringer (fx skrivning)
  let queueTimer = null;
  const watchers = new Set();

  // Markørerne hører til en bestemt nøgle, så alt hentes og sendes forfra efter et skift.
  const key = (name) => `sync:${user.uid}:${mode === 'locked' ? `${laas.kid}:` : ''}${name}`;
  const ref = (...path) => F.doc(db, 'users', user.uid, ...path);

  // Noter, der er for store til skyen: id -> titel. De bliver på enheden.
  const bigKey = () => `sync:${user.uid}:big`;
  const big = () => JSON.parse(localStorage.getItem(bigKey()) || '{}');
  function setBig(id, title) {
    const all = big();
    if (title === undefined && !(id in all)) return;
    if (title === undefined) delete all[id]; else all[id] = title;
    localStorage.setItem(bigKey(), JSON.stringify(all));
  }

  /* ---------- Skyen, som laas.js ser den ---------- */
  const toFire = (v) => (v instanceof Uint8Array ? F.Bytes.fromUint8Array(v)
    : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toFire(x)])) : v);
  const fromFire = (v) => (v instanceof F.Bytes ? v.toUint8Array()
    : Array.isArray(v) ? v.map(fromFire)
      : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fromFire(x)])) : v);
  const data = (snap) => (snap.exists() ? fromFire(snap.data()) : null);

  function webCloud(uid) {
    const at = (path) => F.doc(db, 'users', uid, ...path.split('/'));
    const col = (store) => F.collection(db, 'users', uid, store);
    return {
      get: async (path) => data(await F.getDocFromServer(at(path))),
      list: async (store) => (await F.getDocsFromServer(col(store))).docs.map((d) => ({ id: d.id, data: fromFire(d.data()) })),
      async hasLegacy() {
        for (const s of STORES) if (!(await F.getDocsFromServer(F.query(col(s), F.limit(1)))).empty) return true;
        return false;
      },
      tx: (fn) => F.runTransaction(db, (t) => fn({
        get: async (path) => data(await t.get(at(path))),
        set: (path, doc) => { t.set(at(path), toFire(doc)); },
        delete: (path) => { t.delete(at(path)); },
      })),
    };
  }

  /* ---------- Statuslinjen ---------- */
  const paused = () => ['new', 'needKey', 'lost'].includes(lock.state);

  function statusText() {
    if (!navigator.onLine) return txt('venter_paa_net');
    if (paused()) return txt('mangler_noegle');
    if (lock.working) return txt('laas_arbejder');
    if (lock.error && lock.error !== 'unavailable') return txt('laas_ikke_faerdig');
    if (failed || lock.error) return txt('venter_paa_net');
    if (!mode || starting || pushing || queue.size) return txt('synkroniserer');
    if (Object.keys(big()).length) return txt('note_for_stor');
    if (unread.size) return txt('noget_ulaest');
    return txt('synkroniseret');
  }
  function setStatus() {
    button.hidden = false;
    button.classList.toggle('offline', !!user && (failed || !!lock.error || paused() || !navigator.onLine));
    button.classList.toggle('signed-out', !user);
    button.textContent = user ? statusText() : txt('log_ind');
    button.title = user ? txt('logget_ind_som', { email: user.email }) : '';
  }
  function setLock(next) {
    lock = next;
    setStatus();
    for (const fn of watchers) fn(lock);
  }

  /* ---------- Send ---------- */
  // Læsbart, som før skiftet. Skriver kun, hvis posten i skyen ikke er nyere.
  async function sendPlain(store, rec) {
    await F.runTransaction(db, async (tx) => {
      const snap = await tx.get(ref(store, rec.id));
      if (snap.exists() && snap.data().updatedAt >= rec.updatedAt) return;
      tx.set(ref(store, rec.id), rec);
    });
  }

  async function flushQueue() {
    clearTimeout(queueTimer);
    if (!mode) { queue.clear(); return; } // det, der mangler, findes igen af pushPending
    const items = [...queue.values()];
    queue.clear();
    const [my, m] = [epoch, mode];
    pushing++; setStatus();
    await Laas.each(items, async ([store, rec]) => {
      if (my !== epoch) { failed = true; return; }
      try {
        if (m === 'plain') await sendPlain(store, structuredClone(rec));
        else { await laas.send(store, structuredClone(rec)); setBig(rec.id); }
      } catch (e) {
        if (e.code === 'too-large') { setBig(e.id, e.title); return; }
        failed = true;
        // Kun fejlens kode: teksten kan nævne dokumentet.
        console.warn('Sync: kunne ikke sende', e.code || e.name);
        if (e.code === 'permission-denied') retryLater(); // nøglen kan være skiftet på en anden enhed
      }
    });
    pushing--; setStatus();
  }

  // Alt lokalt, der er ændret siden sidste fuldførte runde, sendes op.
  async function pushPending() {
    if (!user || !mode || !navigator.onLine) { setStatus(); return; }
    const my = epoch;
    const startedAt = Date.now();
    const since = Number(localStorage.getItem(key('push')) || 0);
    failed = false;
    for (const store of STORES) {
      for (const rec of await nineApp.getAll(store)) {
        if (rec.updatedAt > since && !(seen.get(`${store}/${rec.id}`) >= rec.updatedAt)) queue.set(`${store}/${rec.id}`, [store, rec]);
      }
    }
    if (my !== epoch) return;
    await flushQueue();
    if (!failed && my === epoch) localStorage.setItem(key('push'), String(startedAt));
  }

  /* ---------- Hent ---------- */
  // Lytter efter ændringer fra andre enheder; resolver, når første svar er kommet og er gemt.
  function listen(store) {
    const my = epoch;
    const m = mode;
    const marker = key(`pull:${store}`);
    let chain = Promise.resolve(); // svarene behandles ét ad gangen, så markøren ikke springer noget over
    let stuck = Infinity;          // den ældste post, der ikke kunne læses: markøren går ikke forbi den
    return new Promise((resolve) => {
      const since = Number(localStorage.getItem(marker) || 0);
      const q = F.query(F.collection(db, 'users', user.uid, m === 'locked' ? `e_${store}` : store), F.where('updatedAt', '>', since));
      unsubscribers.push(F.onSnapshot(q, (snap) => {
        chain = chain.then(async () => {
          let max = Number(localStorage.getItem(marker) || 0);
          for (const ch of snap.docChanges()) {
            if (my !== epoch) return;
            if (ch.type === 'removed') continue;
            const doc = m === 'locked' ? fromFire(ch.doc.data()) : ch.doc.data();
            const id = `${store}/${ch.doc.id}`;
            let rec = doc;
            if (m === 'locked') {
              try { rec = await laas.read(store, doc); unread.delete(id); } catch (e) {
                console.warn('Sync: en post kunne ikke låses op', e.code || e.name);
                unread.add(id);
                stuck = Math.min(stuck, doc.updatedAt);
                continue;
              }
              if (my !== epoch) return;
              seen.set(id, rec.updatedAt);
            }
            await nineApp.applyRemote(store, rec);
            if (!ch.doc.metadata.hasPendingWrites) max = Math.max(max, rec.updatedAt);
          }
          // Er alt læst igen (fx rettet på en anden enhed), slippes markøren fri.
          if (![...unread].some((id) => id.startsWith(`${store}/`))) stuck = Infinity;
          localStorage.setItem(marker, String(Math.min(max, stuck - 1)));
          setStatus();
        }).catch((e) => console.warn('Sync: en ændring kunne ikke gemmes', e.name)).then(resolve);
      }, (e) => {
        console.warn('Sync: lytning fejlede', e.code);
        if (my === epoch) { failed = true; setStatus(); retryLater(); }
        resolve();
      }));
    });
  }

  /* ---------- Start ---------- */
  function retryLater() {
    if (!retryTimer) retryTimer = setTimeout(restart, RETRY);
  }
  function stop() {
    epoch++;
    unsubscribers.forEach((f) => f());
    unsubscribers = [];
    clearTimeout(retryTimer);
    retryTimer = null;
    mode = null;
    starting = false;
    seen = new Map();
    unread = new Set();
  }

  // Skifter en anden enhed (eller et andet vindue) til låste noter eller en ny nøgle, starter vi forfra.
  function watchAccount() {
    unsubscribers.push(F.onSnapshot(ref('keys', 'account'), (snap) => {
      if (snap.metadata.fromCache || busy || !mode) return;
      const a = snap.data();
      const asBefore = mode === 'plain' ? !a : a && a.kid === laas.kid && a.state === 'active' && !a.previous;
      if (!asBefore) restart();
    }, (e) => console.warn('Sync: kontoen kan ikke læses', e.code)));
  }

  async function restart() {
    stop();
    if (!user) { setLock({ state: 'signedOut' }); return; }
    const my = epoch;
    setLock({ state: 'checking' });
    try {
      const st = await laas.status();
      if (my !== epoch) return;
      if (st.todo.length) {
        // Et skift, der er begyndt her eller på en anden godkendt enhed, gøres færdigt først.
        setLock({ ...st, working: { done: 0, total: 0 } });
        await laas.finish((done, total) => { if (my === epoch && (done % 10 === 0 || done === total)) setLock({ ...st, working: { done, total } }); });
        if (my !== epoch) return;
        st.todo = [];
      }
      if (st.state === 'legacy') mode = 'plain';
      else if (st.state === 'ready') mode = 'locked';
      setLock(st);
      if (!mode) return;
      if (mode === 'locked') forgetOldMarkers();
      starting = true;
      setStatus();
      watchAccount();
      // Hent først, send bagefter: så sendes en forældet lokal udgave ikke op.
      await Promise.all(STORES.map(listen));
      if (my !== epoch) return;
      await pushPending();
      if (my !== epoch) return;
      starting = false;
      setStatus();
      enablePush(false);
    } catch (e) {
      if (my !== epoch) return;
      console.warn('Sync: ikke klar', e.code || e.name);
      setLock({ ...lock, working: null, error: e.code || 'unknown', count: e.count, title: e.title });
      retryLater();
    }
  }

  function forgetOldMarkers() {
    const prefix = `sync:${user.uid}:`;
    for (const k of Object.keys(localStorage)) {
      if (k.startsWith(prefix) && k !== bigKey() && !k.startsWith(`${prefix}${laas.kid}:`)) localStorage.removeItem(k);
    }
  }

  // Påmindelser: registrér enheden til push (se push.js). Fejler det, virker resten som før.
  async function enablePush(ask) {
    if (!user) return;
    try {
      const { registerPush } = await import('./push.js');
      await registerPush({ app, db, F, V, uid: user.uid, ask });
    } catch (e) { console.warn('Push: kunne ikke registrere enheden', e); }
  }

  /* ---------- Det, vinduet Fortrolighed bruger (fortrolighed.js) ---------- */
  // Ændrer kontoens nøgle og starter synkroniseringen igen med den nye tilstand.
  async function changing(fn) {
    busy = true;
    try { return await fn(); } finally { busy = false; restart(); }
  }
  async function signOut() {
    await flushQueue();
    await A.signOut(auth);
  }
  const lockApi = {
    get state() { return lock; },
    onChange(fn) { watchers.add(fn); fn(lock); },
    retry: restart,
    signOut,
    // Før skiftet: alt skal være sendt og hentet, og ingen note må være for stor.
    async prepare() {
      if (mode !== 'plain') return { error: 'offline' };
      await pushPending();
      if (failed || !navigator.onLine) return { error: 'offline' };
      const titles = await laas.tooLarge();
      return titles.length ? { error: 'tooLarge', titles } : { ok: true };
    },
    begin: () => laas.begin(),
    confirms: (code, typed) => laas.confirms(code, typed),
    register: () => changing(() => laas.register()),
    async unlockWith(text) {
      const res = await laas.unlockWith(text);
      if (res.ok) restart();
      return res;
    },
    // onUsed kaldes, når den nye enhed har hentet nøglen (dokumentet er væk).
    async addDevice(onUsed) {
      const d = await laas.addDevice();
      let there = false;
      const unwatch = F.onSnapshot(ref(...d.path.split('/')), (snap) => {
        if (snap.metadata.fromCache) return;
        if (snap.exists()) there = true;
        else if (there) { unwatch(); onUsed(); }
      }, () => {});
      return { ...d, close: async () => { unwatch(); await d.close(); } };
    },
    showCode: () => laas.showCode(),
    beginChange: (m) => laas.beginChange(m),
    commitChange: () => changing(() => laas.commitChange()),
    bridge: () => laas.bridge(bridgeKey),
    setBridge: (on) => (on ? laas.grantBridge(bridgeKey) : laas.revokeBridge()),
  };

  window.nineSync = {
    get signedIn() { return !!user; },
    enablePush: () => enablePush(true),
    lock: lockApi,
    push(store, rec) {
      if (!user || !mode) return; // på pause: pushPending sender det, når nøglen er på plads
      queue.set(`${store}/${rec.id}`, [store, rec]);
      clearTimeout(queueTimer);
      queueTimer = setTimeout(flushQueue, 1500);
      setStatus();
    },
  };
  window.NineFortrolighed?.start(lockApi);

  A.onAuthStateChanged(auth, (u) => {
    queue.clear();
    user = u;
    laas = u && Laas.create({ uid: u.uid, cloud: webCloud(u.uid), app: nineApp, local: nineApp.local });
    failed = false;
    restart();
  });

  button.addEventListener('click', async () => {
    if (!user) {
      try { await A.signInWithPopup(auth, new A.GoogleAuthProvider()); }
      catch (e) { if (e.code !== 'auth/popup-closed-by-user') ask(txt('login_fejl', { fejl: e.message }), { alert: true }); }
      return;
    }
    if (paused() || lock.working || (lock.error && lock.error !== 'unavailable')) { window.NineFortrolighed.open(); return; }
    const titles = Object.values(big());
    if (titles.length) { const titler = titles.join('\n'); await ask(txt('note_for_stor_tekst', { titler }), { alert: true }); }
    if (await ask(txt('log_ud_spoerg', { email: user.email }))) await signOut();
  });

  window.addEventListener('online', () => (mode ? pushPending() : user && restart()));
  window.addEventListener('offline', setStatus);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') { if (queue.size) flushQueue(); return; }
    // Kan være godkendt i et andet vindue imens.
    if (user && !mode && !busy && !lock.working && lock.state !== 'checking' && lock.state !== 'new') restart();
  });
  setStatus();
}
