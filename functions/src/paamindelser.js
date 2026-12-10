/* Sender påmindelser, hvis tid er kommet, som push til brugerens enheder.
 * Opgaverne ændres aldrig her: hver afsendelse noteres i users/{uid}/sent, så
 * samme påmindelse kun sendes én gang, og der opstår ingen sync-konflikter. */
import { isLive } from './opgaver.js';

const STALE = 24 * 3600_000; // ældre påmindelser markeres uden at blive sendt
const BAD_TOKEN = new Set(['messaging/registration-token-not-registered', 'messaging/invalid-registration-token']);

export async function sendDueReminders({ db, messaging, uid, now }) {
  const user = db.collection('users').doc(uid);
  const due = (await user.collection('tasks').where('remindAt', '<=', now).get()).docs.map((d) => d.data());
  if (!due.length) return { sent: 0, skipped: 0 };

  const lists = new Map((await user.collection('lists').get()).docs.map((d) => [d.id, d.data()]));
  let devices = (await user.collection('devices').get()).docs.map((d) => ({ id: d.id, ...d.data() }));
  let sent = 0, skipped = 0;

  for (const task of due) {
    const list = lists.get(task.listId);
    if (!isLive(task) || task.done || (list && !isLive(list))) continue;
    const mark = user.collection('sent').doc(`${task.id}_${task.remindAt}`);
    if ((await mark.get()).exists) continue;

    const notify = now - task.remindAt <= STALE && devices.length > 0;
    if (notify) {
      const tokens = devices.map((d) => d.token);
      const res = await messaging.sendEachForMulticast({
        tokens,
        data: { title: 'Påmindelse', body: String(task.text || ''), taskId: task.id, listId: String(task.listId || '') },
        webpush: { headers: { Urgency: 'high' } },
      });
      const dead = devices.filter((_, i) => BAD_TOKEN.has(res.responses[i]?.error?.code));
      for (const d of dead) await user.collection('devices').doc(d.id).delete();
      devices = devices.filter((d) => !dead.includes(d));
      sent++;
    } else skipped++;
    await mark.set({ sentAt: now, notified: notify });
  }
  return { sent, skipped };
}
