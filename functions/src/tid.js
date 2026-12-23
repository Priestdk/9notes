/* Dansk tid. Serveren kører i UTC, men påmindelser og datoer skal passe med Dennis' ur. */
const ZONE = 'Europe/Copenhagen';
const STANDARDTID = '08:00'; // som REMIND_TIME i app.js
const LOKAL = new Intl.DateTimeFormat('sv-SE', { timeZone: ZONE, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const KORT = new Intl.DateTimeFormat('da-DK', { timeZone: ZONE, day: 'numeric', month: 'short' });

export const fraTid = (ms) => LOKAL.format(ms).replace(' ', 'T'); // 2026-12-24T08:00
export const dag = (ms) => fraTid(ms).slice(0, 10);
export const kortDato = (ms) => KORT.format(ms);

// 'ÅÅÅÅ-MM-DD' eller 'ÅÅÅÅ-MM-DDTHH:MM' til millisekunder. null, hvis tidspunktet ikke findes.
export function tilTid(tekst) {
  const m = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}))?$/.exec(String(tekst ?? '').trim());
  if (!m) return null;
  const lokal = `${m[1]}T${m[2] ?? STANDARDTID}`;
  const utc = Date.parse(`${lokal}Z`);
  if (Number.isNaN(utc)) return null;
  // Danmark er en eller to timer foran UTC.
  return [2, 1].map((t) => utc - t * 3600_000).find((t) => fraTid(t) === lokal) ?? null;
}
