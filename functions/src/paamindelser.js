/* Sender påmindelser, hvis tid er kommet, som push til brugerens enheder.
 * Opgaverne ændres aldrig her: hver afsendelse noteres i users/{uid}/sent, så
 * samme påmindelse kun sendes én gang, og der opstår ingen sync-konflikter.
 * Er noterne låst, ligger påmindelserne i 'reminders' med låst tekst, som sendes videre uden at
 * kunne læses her; enheden låser den op (sw.js). Under skiftet findes de begge steder. */
import { isLive } from './opgaver.js';

const b64 = (bytes) => Buffer.from(bytes).toString('base64');

const STALE = 3600_000; // påmindelser ældre end en time sendes ikke og læses ikke (serveren kører hvert minut)
const BAD_TOKEN = new Set(['messaging/registration-token-not-registered', 'messaging/invalid-registration-token']);
const alreadyExists = (e) => e?.code === 6 || /ALREADY_EXISTS/i.test(String(e?.message));

export async function sendDueReminders({ db, messaging, uid, now }) {
  const user = db.collection('users').doc(uid);
  const forfaldne = async (store) => (await user.collection(store)
    .where('remindAt', '<=', now).where('remindAt', '>', now - STALE).get()).docs;
  const [tasks, locked] = await Promise.all([forfaldne('tasks'), forfaldne('reminders')]);
  if (!tasks.length && !locked.length) return { sent: 0, skipped: 0 };

  const lists = new Map(tasks.length ? (await user.collection('lists').get()).docs.map((d) => [d.id, d.data()]) : []);
  let devices = (await user.collection('devices').get()).docs.map((d) => ({ id: d.id, ...d.data() }));
  let sent = 0, skipped = 0;

  const due = [
    // De låste først: under skiftet er de de nyeste.
    ...locked.map((d) => {
      const r = d.data();
      return { id: d.id, remindAt: r.remindAt, data: { taskId: d.id, v: String(r.v), kid: r.kid, updatedAt: String(r.updatedAt), iv: b64(r.iv), data: b64(r.data) } };
    }),
    ...tasks.map((d) => d.data())
      .filter((t) => isLive(t) && !t.done && !(lists.has(t.listId) && !isLive(lists.get(t.listId))))
      .map((t) => ({ id: t.id, remindAt: t.remindAt, data: { body: String(t.text || ''), taskId: t.id, listId: String(t.listId || '') } })),
  ];
  for (const task of due) {
    // Påmindelsen gøres til vores, før der sendes: create fejler, hvis en anden kørsel kom først.
    const mark = user.collection('sent').doc(`${task.id}_${task.remindAt}`);
    try { await mark.create({ sentAt: now, notified: false }); }
    catch (e) { if (alreadyExists(e)) continue; throw e; }

    if (!devices.length) { skipped++; continue; }
    const res = await messaging.sendEachForMulticast({
      tokens: devices.map((d) => d.token),
      data: { title: 'Påmindelse', ...task.data },
      webpush: { headers: { Urgency: 'high' } },
    });
    const codes = res.responses.map((r) => (r.success ? null : r.error?.code));
    const dead = devices.filter((_, i) => BAD_TOKEN.has(codes[i]));
    for (const d of dead) await user.collection('devices').doc(d.id).delete();
    devices = devices.filter((d) => !dead.includes(d));

    // Kom intet frem, og skyldtes det en midlertidig fejl, prøves der igen ved næste kørsel.
    const transient = codes.some((c) => c && !BAD_TOKEN.has(c)) && !codes.includes(null);
    if (transient) { await mark.delete(); continue; }
    await mark.set({ sentAt: now, notified: codes.includes(null) });
    sent++;
  }
  return { sent, skipped };
}
