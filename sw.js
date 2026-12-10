// Netværk først, cache som reserve: appen virker offline, men henter altid nyeste version når den kan.
const CACHE = '9notes-v11';
const SHELL = ['./', 'index.html', 'style.css', 'app.js', 'sync.js', 'firebase-config.js', 'manifest.webmanifest', 'manifest-mac.webmanifest',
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
