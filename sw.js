// Netværk først, cache som reserve: appen virker offline, men henter altid nyeste version når den kan.
importScripts('sprog.js', 'krypto.js');
const CACHE = '9notes-v67';
const SHELL = ['./', 'index.html', 'style.css', 'app.js', 'sync.js', 'push.js', 'firebase-config.js', 'sprog.js', 'links.js', 'md.js', 'net.js', 'ai.js', 'vejledning.js', 'overblik.js', 'soeg.js', 'graf.js', 'mappe.js', 'opgaver.js', 'mappe-browser.js', 'krypto.js', 'laas.js', 'qr.js', 'fortrolighed.js', 'tekster.csv', 'manifest.webmanifest', 'manifest-mac.webmanifest',
  'assets/9notes-ikon.svg', 'assets/9notes-192.png', 'assets/9notes-512.png', 'assets/9notes-1024.png',
  'assets/9notes-maskable-192.png', 'assets/9notes-maskable-512.png', 'assets/9notes-mac-512.png', 'assets/9notes-ios-1024.png', 'assets/9notes-ikon-lille.svg', 'assets/number9-logo.svg', 'assets/number9-logo-hvid.svg',
  'fonts/Outfit-Variable-latin.woff2', 'fonts/Outfit-Variable-latin-ext.woff2'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)));
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) =>
    Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))));
  self.clients.claim();
});

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  // Firebase (login, database og biblioteker) går direkte på nettet.
  if (new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(
    // no-cache: spørg altid serveren, så nye og gamle filer ikke blandes.
    fetch(e.request, { cache: 'no-cache' })
      .then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy));
        return res;
      })
      .catch(() => caches.match(e.request))
  );
});

// Påmindelser: funktionen paamindelser sender en data-besked via Firebase Cloud Messaging.
self.addEventListener('push', (e) => {
  let msg = {};
  try { msg = e.data.json(); } catch { /* tom eller ukendt besked */ }
  const d = msg.data || msg;
  e.waitUntil((async () => {
    // Låst med kontoens nøgle: teksten låses op her på enheden (data findes kun i låste beskeder).
    const secret = d.data ? await unlockReminder(d).catch(() => null) : { text: d.body, listId: d.listId };
    const texts = await swTexts();
    await self.registration.showNotification(texts('paamindelse'), {
      body: secret ? secret.text || '' : texts('paamindelse_laast'),
      tag: d.taskId || undefined, // en dublet erstatter den første
      icon: 'assets/9notes-192.png',
      data: { listId: secret?.listId || '' },
    });
  })());
});

async function unlockReminder(d) {
  const row = (await lockRows()).find((r) => r.kid === d.kid);
  if (!row) return null;
  const box = await Krypto.open(row.secret, row.uid);
  return box.unlockReminder(d.taskId, { v: Number(d.v), kid: d.kid, updatedAt: Number(d.updatedAt), iv: Krypto.fromB64(d.iv), data: Krypto.fromB64(d.data) });
}

// Nøglerne i appens database. Den åbnes uden versionsnummer og lukkes straks igen, så den hverken
// oprettes eller opgraderes herfra og ikke står i vejen for en ny version af appen.
function lockRows() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('noter');
    req.onupgradeneeded = () => req.transaction.abort(); // databasen findes ikke
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      const done = (rows) => { db.close(); resolve(rows); };
      if (!db.objectStoreNames.contains('settings')) { done([]); return; }
      const all = db.transaction('settings').objectStore('settings').getAll();
      all.onsuccess = () => done(all.result.filter((r) => String(r.key).startsWith('laas:')));
      all.onerror = () => done([]);
    };
  });
}

// Serveren kender ikke enhedens sprog, så teksterne hentes her fra tekster.csv.
async function swTexts() {
  let txt = (key) => ({ paamindelse: 'Påmindelse', paamindelse_laast: 'Du har en påmindelse' })[key];
  try {
    const res = (await caches.match('tekster.csv')) || (await fetch('tekster.csv'));
    const table = Sprog.parse(await res.text());
    txt = Sprog.translator(table, Sprog.pickLanguage(table.langs, self.navigator.languages));
  } catch { /* de danske ovenfor */ }
  return (key) => (key === 'paamindelse' ? txt('paamindelse') : txt('paamindelse_laast'));
}

// Klik på notifikationen åbner opgavens liste, i et åbent vindue hvis der er et.
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL(`./?list=${encodeURIComponent(e.notification.data?.listId || '')}`, self.registration.scope).href;
  e.waitUntil((async () => {
    // Kun 9Notes' egne vinduer: andre projekter kan dele github.io-domænet.
    const wins = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true }))
      .filter((c) => c.url.startsWith(self.registration.scope));
    for (const win of wins) {
      try { await win.navigate(url); await win.focus(); return; } catch { /* fx et vindue uden service worker */ }
    }
    await self.clients.openWindow(url);
  })());
});
