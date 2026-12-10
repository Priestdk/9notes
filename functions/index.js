/* 9Notes-broen: en MCP-server som Cloud Function, så Claude kan oprette og læse
 * opgaver i 9Notes. Den skriver direkte i Firestore med Firebases egen adgang,
 * så der er ingen nøglefil. Selve appen er uændret og henter opgaverne via sync.js.
 * Opsætning og deploy: se README.md. */
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getMessaging } from 'firebase-admin/messaging';
import { onRequest } from 'firebase-functions/https';
import { onSchedule } from 'firebase-functions/scheduler';
import { defineSecret } from 'firebase-functions/params';
import { createHandler } from './src/server.js';
import { sendDueReminders } from './src/paamindelser.js';

// Begge ligger i Secret Manager, aldrig i repoet (det er offentligt).
const NINE_MCP_KEY = defineSecret('NINE_MCP_KEY'); // den hemmelige nøgle til connectoren
const NINE_UID = defineSecret('NINE_UID');         // Dennis' bruger-id i Firebase Authentication

initializeApp();
const db = getFirestore();

export const ninemcp = onRequest(
  {
    region: 'europe-west1',
    secrets: [NINE_MCP_KEY, NINE_UID],
    invoker: 'public',  // nøglen styrer adgangen, ikke Google-login
    timeoutSeconds: 30,
    maxInstances: 2,    // loft over forbruget, hvis nogen hamrer løs på adressen
  },
  createHandler({
    db: () => db,
    uid: () => NINE_UID.value().trim(),
    key: () => NINE_MCP_KEY.value().trim(),
  }),
);

// Påmindelser på opgaver: sendes som push til de enheder, der har sagt ja.
export const paamindelser = onSchedule(
  {
    schedule: 'every 15 minutes',
    timeZone: 'Europe/Copenhagen',
    region: 'europe-west1',
    secrets: [NINE_UID],
    maxInstances: 1,
    timeoutSeconds: 60,
  },
  async () => {
    const res = await sendDueReminders({ db, messaging: getMessaging(), uid: NINE_UID.value().trim(), now: Date.now() });
    if (res.sent || res.skipped) console.log('Påmindelser', res);
  },
);
