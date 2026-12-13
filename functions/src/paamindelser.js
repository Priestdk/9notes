/* Sender påmindelser, hvis tid er kommet, som push til brugerens enheder.
 * Opgaverne ændres aldrig her: hver afsendelse noteres i users/{uid}/sent, så
 * samme påmindelse kun sendes én gang, og der opstår ingen sync-konflikter. */
import { isLive } from './opgaver.js';

const STALE = 3600_000; // påmindelser ældre end en time sendes ikke og læses ikke (serveren kører hvert minut)
const BAD_TOKEN = new Set(['messaging/registration-token-not-registered', 'messaging/invalid-registration-token']);
const alreadyExists = (e) => e?.code === 6 || /ALREADY_EXISTS/i.test(String(e?.message));

export async function sendDueReminders({ db, messaging, uid, now }) {
  const user = db.collection('users').doc(uid);
  const due = (await user.collection('tasks')
    .where('remindAt', '<=', now).where('remindAt', '>', now - STALE).get()).docs.map((d) => d.data());
  if (!due.length) return { sent: 0, skipped: 0 };

  const lists = new Map((await user.collection('lists').get()).docs.map((d) => [d.id, d.data()]));
  let devices = (await user.collection('devices').get()).docs.map((d) => ({ id: d.id, ...d.data() }));
  let sent = 0, skipped = 0;

  for (const task of due) {
    const list = lists.get(task.listId);
    if (!isLive(task) || task.done || (list && !isLive(list))) continue;
    // Påmindelsen gøres til vores, før der sendes: create fejler, hvis en anden kørsel kom først.
    const mark = user.collection('sent').doc(`${task.id}_${task.remindAt}`);
    try { await mark.create({ sentAt: now, notified: false }); }
    catch (e) { if (alreadyExists(e)) continue; throw e; }

    if (!devices.length) { skipped++; continue; }
    const res = await messaging.sendEachForMulticast({
      tokens: devices.map((d) => d.token),
      data: { title: 'Påmindelse', body: String(task.text || ''), taskId: task.id, listId: String(task.listId || '') },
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
