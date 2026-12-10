/* Sync mellem enheder via Firebase (Google-login + Firestore).
 * IndexedDB i app.js er stadig appens database; Firestore er kun mødestedet.
 * Placering: users/{uid}/{notes|tasks|lists}/{id}. Nyeste updatedAt vinder. */
import { firebaseConfig } from './firebase-config.js';

const STORES = ['notes', 'tasks', 'lists', 'sections'];
const V = '13.4.0';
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
  const { nineApp } = window;

  let user = null;
  let unsubscribers = [];
  let failed = false;      // en ændring kunne ikke sendes: prøves igen ved næste pushPending
  let pushing = 0;
  const queue = new Map(); // "store/id" -> [store, rec]; samler hurtige ændringer (fx skrivning)
  let queueTimer = null;

  const key = (name) => `sync:${user.uid}:${name}`;
  const ref = (store, id) => F.doc(db, 'users', user.uid, store, id);

  function setStatus() {
    button.hidden = false;
    button.classList.toggle('offline', !!user && (failed || !navigator.onLine));
    button.classList.toggle('signed-out', !user);
    if (!user) { button.textContent = 'Log ind for at synkronisere'; button.title = ''; return; }
    button.textContent = failed || !navigator.onLine ? 'Venter på net'
      : pushing || queue.size ? 'Synkroniserer…' : 'Synkroniseret';
    button.title = `Logget ind som ${user.email}`;
  }

  // Skriver kun, hvis posten i skyen ikke er nyere (en anden enhed kan være nået først).
  async function upload(store, rec) {
    await F.runTransaction(db, async (tx) => {
      const snap = await tx.get(ref(store, rec.id));
      if (snap.exists() && snap.data().updatedAt >= rec.updatedAt) return;
      tx.set(ref(store, rec.id), rec);
    });
  }

  async function flushQueue() {
    clearTimeout(queueTimer);
    const items = [...queue.values()];
    queue.clear();
    pushing++; setStatus();
    for (const [store, rec] of items) {
      try { await upload(store, structuredClone(rec)); } catch (e) { failed = true; console.warn('Sync: kunne ikke sende', e); }
    }
    pushing--; setStatus();
  }

  // Alt lokalt, der er ændret siden sidste fuldførte runde, sendes op.
  async function pushPending() {
    if (!user || !navigator.onLine) { setStatus(); return; }
    const startedAt = Date.now();
    const since = Number(localStorage.getItem(key('push')) || 0);
    failed = false;
    for (const store of STORES) {
      for (const rec of await nineApp.getAll(store)) {
        if (rec.updatedAt > since) queue.set(`${store}/${rec.id}`, [store, rec]);
      }
    }
    await flushQueue();
    if (!failed) localStorage.setItem(key('push'), String(startedAt));
  }

  // Lytter efter ændringer fra andre enheder; resolver, når første svar er kommet.
  function listen(store) {
    return new Promise((resolve) => {
      const since = Number(localStorage.getItem(key(`pull:${store}`)) || 0);
      const q = F.query(F.collection(db, 'users', user.uid, store), F.where('updatedAt', '>', since));
      unsubscribers.push(F.onSnapshot(q, async (snap) => {
        let max = Number(localStorage.getItem(key(`pull:${store}`)) || 0);
        for (const ch of snap.docChanges()) {
          if (ch.type === 'removed') continue;
          const rec = ch.doc.data();
          await nineApp.applyRemote(store, rec);
          if (!ch.doc.metadata.hasPendingWrites) max = Math.max(max, rec.updatedAt);
        }
        localStorage.setItem(key(`pull:${store}`), String(max));
        resolve();
      }, (e) => { console.warn('Sync: lytning fejlede', e); failed = true; setStatus(); resolve(); }));
    });
  }

  // Påmindelser: registrér enheden til push (se push.js). Fejler det, virker resten som før.
  async function enablePush(ask) {
    if (!user) return;
    try {
      const { registerPush } = await import('./push.js');
      await registerPush({ app, db, F, V, uid: user.uid, ask });
    } catch (e) { console.warn('Push: kunne ikke registrere enheden', e); }
  }

  window.nineSync = {
    get signedIn() { return !!user; },
    enablePush: () => enablePush(true),
    push(store, rec) {
      if (!user) return;
      queue.set(`${store}/${rec.id}`, [store, rec]);
      clearTimeout(queueTimer);
      queueTimer = setTimeout(flushQueue, 1500);
      setStatus();
    },
  };

  A.onAuthStateChanged(auth, async (u) => {
    unsubscribers.forEach((f) => f());
    unsubscribers = [];
    user = u;
    setStatus();
    if (!user) return;
    // Hent først, send bagefter: så sendes en forældet lokal udgave ikke op.
    await Promise.all(STORES.map(listen));
    await pushPending();
    enablePush(false);
  });

  button.addEventListener('click', async () => {
    if (!user) {
      try { await A.signInWithPopup(auth, new A.GoogleAuthProvider()); }
      catch (e) { if (e.code !== 'auth/popup-closed-by-user') alert(`Login mislykkedes: ${e.message}`); }
    } else if (confirm(`Logget ind som ${user.email}.\n\nLog ud? Noterne bliver liggende på denne enhed.`)) {
      await flushQueue();
      await A.signOut(auth);
    }
  });

  window.addEventListener('online', pushPending);
  window.addEventListener('offline', setStatus);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && queue.size) flushQueue();
  });
  setStatus();
}
