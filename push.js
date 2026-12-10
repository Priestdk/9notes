/* Push til påmindelser: registrerer denne enhed hos Firebase Cloud Messaging og
 * gemmer dens adresse (token) i users/{uid}/devices, hvor funktionen paamindelser
 * finder den. Selve notifikationen vises af sw.js. */
import { vapidKey } from './firebase-config.js';

export async function registerPush({ app, db, F, V, uid, ask }) {
  if (!vapidKey || !('Notification' in window) || !('serviceWorker' in navigator)) return false;
  if (ask && Notification.permission === 'default') await Notification.requestPermission();
  if (Notification.permission !== 'granted') return false;
  const M = await import(`https://www.gstatic.com/firebasejs/${V}/firebase-messaging.js`);
  if (!(await M.isSupported())) return false;
  const token = await M.getToken(M.getMessaging(app), {
    vapidKey,
    serviceWorkerRegistration: await navigator.serviceWorker.ready,
  });
  if (!token) return false;
  // Et fast id pr. token, så samme enhed ikke gemmes flere gange.
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  const id = [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 40);
  await F.setDoc(F.doc(db, 'users', uid, 'devices', id), { token, updatedAt: Date.now() });
  return true;
}
