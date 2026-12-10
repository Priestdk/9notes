# Påmindelser på opgaver – implementeringsplan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Åbne opgaver kan få en påmindelsesdato. Til den dato venter de i listen "Påmindelser", og på datoen kl. 08:00 kommer de tilbage i deres liste med en push-notifikation, også når appen er lukket.

**Architecture:** Et nyt felt `remindAt` på opgaver styrer kun visningen. Opgaven beholder sit `listId`. En tidsstyret Cloud Function sender FCM-beskeder til de enheder, der er gemt i `users/{uid}/devices`, og noterer hver afsendelse i `users/{uid}/sent`. Serveren ændrer aldrig opgaver.

**Tech Stack:** Vanilla JS PWA uden byggetrin, IndexedDB, Firebase JS SDK 13.4.0 fra gstatic, Cloud Functions v2 (Node 22, firebase-functions 7, firebase-admin 14), node:test.

**Spec:** `docs/superpowers/specs/2026-12-10-paamindelser-design.md`

## Global Constraints

- Ingen ændringer i `functions/src/opgaver.js`, `noter.js` eller `server.js`. Broens opførsel er uændret.
- Ingen ændringer i eksisterende poster. Det eneste nye felt i IndexedDB/Firestore-poster er `remindAt` på opgaver.
- Hemmeligheder og personlige oplysninger kommer aldrig i repoet. Den offentlige VAPID-nøgle må godt ligge der.
- Påmindelsestidspunkt: kl. 08:00 lokal tid på den valgte dato. Tidligste dato er i morgen.
- Funktionen hedder `paamindelser`. Den bruger region `europe-west1`, kører `every 15 minutes` med tidszone `Europe/Copenhagen`, har `maxInstances: 1` og hemmeligheden `NINE_UID`.
- Sendte påmindelser identificeres med dokument-id'et `${taskId}_${remindAt}` i `users/{uid}/sent`.
- Påmindelser, der er mere end 24 timer gamle og ikke sendt, markeres som sendt uden at blive sendt.
- Firestore-regler deployes ikke fra CLI. Brugeren indsætter `firestore.rules` i konsollen.
- Firebase-biblioteker hentes i samme version som `sync.js` (`V = '13.4.0'`).
- Tekster i UI skrives på dansk og følger The Nine Design: stille knapper, `small`/`ink-muted` til metadata.
- Service workerens `CACHE` hæves ved hver ændring af app-filer.

## Review Focus

1. **Flere enheder:** samme påmindelse må give højst én notifikation pr. enhed, også når funktionen kører to gange tæt på hinanden. Det dækkes af testen `sender ikke igen, når sent findes` i Task 1.
2. **En opgave flyttes til papirkurven, eller dens liste gør, før datoen:** der sendes ingen notifikation. Det dækkes af testen `springer opgaver i papirkurven og i slettede lister over` i Task 1.
3. **Appen er åben, når klokken bliver 08:00:** opgaven dukker op i sin liste uden genindlæsning. Det tjekkes i Task 2, trin 4.
4. **Afkrydsning af en ventende opgave via broen, eller i appen efter datoen:** den står under Færdige og venter aldrig. Det tjekkes i Task 2, trin 4.
5. **Et ugyldigt eller udløbet FCM-token:** det slettes, og de andre enheder får stadig beskeden. Det dækkes af testen `sletter ugyldige tokens` i Task 1.

---

### Task 1: Funktionen der sender påmindelser

**Files:**
- Create: `functions/src/paamindelser.js`
- Modify: `functions/index.js` (ny eksport)
- Modify: `functions/test/fake-firestore.js` (understøt `<=` i `where` og `DocRef.delete()`)
- Create: `functions/test/paamindelser.test.js`
- Modify: `functions/test/api.test.js` (endpoint og admin-metoder)
- Modify: `functions/README.md` (afsnit om påmindelser og opsætning)

**Interfaces:**
- Produces: `export async function sendDueReminders({ db, messaging, uid, now }) -> { sent: number, skipped: number }`
- `messaging` har samme form som firebase-admin's `getMessaging()`: `sendEachForMulticast({ tokens, data, webpush }) -> { responses: [{ success, error?: { code } }] }`
- Beskedens `data`: `{ title: 'Påmindelse', body: task.text, taskId: task.id, listId: task.listId }` (alle strenge)
- `devices`-dokumenter: `{ token: string, updatedAt: number }`. `sent`-dokumenter: `{ sentAt: number, notified: boolean }`

- [ ] **Step 1: Udvid den falske Firestore.** `where(field, '<=', value)` skal filtrere på `d[field] <= value` (og stadig '=='), og `DocRef.delete()` skal fjerne dokumentet. Andre operatorer kaster fortsat en fejl.

- [ ] **Step 2: Skriv de fejlende tests** i `functions/test/paamindelser.test.js` med `FakeFirestore` og en falsk messaging, der logger kald og kan svare med fejl for bestemte tokens. Brug `now = 1_000_000_000_000`.
  - `sender forfaldne påmindelser til alle enheder`: én opgave med `remindAt = now - 60_000`, to enheder. Forvent ét kald med begge tokens, `data.body === task.text`, og `sent/${id}_${remindAt}` med `notified: true`.
  - `sender ikke fremtidige påmindelser`: `remindAt = now + 60_000` giver 0 kald.
  - `sender ikke igen, når sent findes`: kald `sendDueReminders` to gange. Det giver ét kald i alt.
  - `springer færdige opgaver over`: `done: true` giver 0 kald.
  - `springer opgaver i papirkurven og i slettede lister over`: en opgave med `trashedAt`, en med `deleted: true` og en, hvis liste har `trashedAt`. Det giver 0 kald.
  - `markerer gamle påmindelser uden at sende`: `remindAt = now - 25 * 3600_000` giver 0 kald og `sent` med `notified: false`.
  - `sletter ugyldige tokens`: én enhed svarer `messaging/registration-token-not-registered`. Det dokument er væk, og det andet findes stadig.
  - `uden enheder noteres påmindelsen som sendt`: 0 enheder giver `sent` med `notified: false`. Uden enheder skal den ikke prøve igen hvert kvarter.
  - `opgaven ændres ikke`: tasks-dokumentet er identisk før og efter.

- [ ] **Step 3: Kør testene og se dem fejle.** Kør `cd functions && node --test test/paamindelser.test.js`. Forventet: FAIL, fordi modulet ikke findes.

- [ ] **Step 4: Implementér `sendDueReminders`.** Hent `users/{uid}/tasks` med `where('remindAt', '<=', now)`. Hent lister og enheder én gang pr. kørsel. Brug `webpush: { headers: { Urgency: 'high' } }`. Fejlkoderne `messaging/registration-token-not-registered` og `messaging/invalid-registration-token` sletter token-dokumentet.

- [ ] **Step 5: Kør alle tests.** Kør `cd functions && npm test`. Forventet: alle PASS.

- [ ] **Step 6: Eksportér funktionen.** I `functions/index.js` eksporteres `paamindelser = onSchedule({ schedule: 'every 15 minutes', timeZone: 'Europe/Copenhagen', region: 'europe-west1', secrets: [NINE_UID], maxInstances: 1, timeoutSeconds: 60 }, () => sendDueReminders({ db, messaging: getMessaging(), uid: NINE_UID.value().trim(), now: Date.now() }))`. Udvid `api.test.js`:
  - `paamindelser.__endpoint` har region `['europe-west1']` og `scheduleTrigger.schedule === 'every 15 minutes'`.
  - `typeof getMessaging(app).sendEachForMulticast === 'function'`.
  - Den rigtige `DocumentReference` har `delete`.
  - `where('remindAt', '<=', 1)` kaster ikke.

  Kør `npm test`. Forventet: PASS.

- [ ] **Step 7: Opdatér README og commit.**
  - Tilføj et afsnit "Påmindelser" i `functions/README.md`: hvad funktionen gør, Web Push-nøglen og de nye regler, som brugeren selv indsætter i konsollen.
  - Fjern linjen "Opgaver i 9Notes har ingen frist …", så den passer.
  - Kør `git add functions && git commit -m "Påmindelser: funktion, der sender forfaldne påmindelser"`.

### Task 2: Påmindelser i appen (data, visning og menu)

**Files:**
- Modify: `app.js`, `index.html`, `style.css`, `sw.js` (kun `CACHE`)

**Interfaces:**
- Produces (globalt i `app.js`, bruges af Task 3):
  - `isWaiting(t: Task, now = Date.now()) -> boolean`, som er `isLive(t) && !t.done && t.remindAt > now`.
  - `remindAtFor(dateStr: 'YYYY-MM-DD') -> number`, som er `new Date(y, m-1, d, 8).getTime()`.
  - `waitingTasks() -> Task[]`: ventende opgaver, hvis liste ikke er i papirkurven, sorteret efter `remindAt`.
  - `async setReminder(id: string, remindAt: number|null)`, som gemmer via `save` og renderer.
  - `openTaskList(listId: string)`, som åbner opgavelisten (bruges af notifikationsklik).
- Ny visning `view === 'reminders'` i `setView`. Ny skærm `<main id="remindersPane">` med samme header-mønster som `trashPane` og titlen "Påmindelser". Tom tekst: "Ingen påmindelser".

- [ ] **Step 1: Data og filtrering.**
  - Tilføj `isWaiting`, `remindAtFor` og `waitingTasks`.
  - `renderTasks` og antallet af åbne opgaver i `renderLists` (linjen med `!t.done`) udelader ventende opgaver.
  - `updateTask(id, { done: true })` sætter også `remindAt: null`.
  - `clearDone` er uændret.

- [ ] **Step 2: Sæt påmindelse.**
  - Åbne opgaver (ikke `#doneTasks`) får en handling `button.task-action.remind`. Den har `title="Påmindelse"` og et klokke-ikon som SVG i samme stil som de andre ikoner, og står før `add-details`.
  - Klik åbner et skjult `<input type="date" id="remindPicker">` med `min` = i morgen (lokal dato), via `showPicker()`. Findes `showPicker` ikke, vises feltet i rækken.
  - Ved `change` kaldes `setReminder(id, remindAtFor(value))`. I samme klik kaldes `window.nineSync?.enablePush?.()` (Task 3), så tilladelsen bliver spurgt direkte i brugerens klik.

- [ ] **Step 3: Visningen Påmindelser og menupunktet.**
  - I `#moreMenu` tilføjes `<button class="nav-item" role="menuitem" id="remindersNav">Påmindelser <span class="count" id="remindersCount"></span></button>` mellem `themeNav` og `archiveNav`.
  - Antallet opdateres samme sted som `archiveCount`.
  - Hver række i visningen viser opgavens tekst og under den `small`/`ink-muted`, fx "fre. 12. dec. · Opgaver" (`toLocaleDateString('da-DK', { weekday: 'short', day: 'numeric', month: 'short' })` og listens navn).
  - Knapperne er "Skift dato" (åbner `remindPicker` for rækken) og "Fjern påmindelse" (`setReminder(id, null)`).
  - Mobil: visningen er en liste-skærm med Tilbage-knap som Arkiv. `remember()` og genstart kan vende tilbage til den.

- [ ] **Step 4: Timer og lokal notifikation.**
  - `scheduleNextReminder()` sætter én `setTimeout` til den nærmeste `remindAt` (højst 2^31−1 ms). Den kaldes efter hver render og ved `visibilitychange` til visible.
  - Når timeren udløber, renderes der igen.
  - Er man ikke logget ind (`!window.nineSync?.signedIn`), og er `Notification.permission === 'granted'`, vises `new Notification('Påmindelse', { body: t.text, tag: t.id })`.
  - Hæv `CACHE` i `sw.js`.

  Verificér i preview (config "9notes", tab "seed"):
  - Opret en testliste med en opgave, og sæt `remindAt = Date.now() + 5000` via `setReminder`. Opgaven er væk fra listen og står i Påmindelser, og antallet er 1.
  - Efter 6 sekunder står den i listen uden genindlæsning.
  - "Fjern påmindelse" giver opgaven tilbage straks.
  - En opgave med `done: true` og en fremtidig `remindAt` står under Færdige, ikke i Påmindelser.
  - Afkrydsning sætter `remindAt` til `null`.
  - En opgave i en liste i papirkurven vises ikke i Påmindelser.
  - Tjek visningen i lyst og mørkt tema og på mobil (`resize_window` mobile).
  - Ryd testdata op med `purge`.

- [ ] **Step 5: Commit.** Kør `git add app.js index.html style.css sw.js && git commit -m "Påmindelser i appen: sæt dato, visning i menuen"`.

### Task 3: Push på enhederne

**Files:**
- Create: `push.js` (ES-modul)
- Modify: `sync.js`, `sw.js`, `firebase-config.js`, `firestore.rules`, `app.js` (`?list=` ved start), `sw.js` `SHELL` (tilføj `push.js`)

**Interfaces:**
- Consumes: `openTaskList(listId)` fra Task 2.
- Produces:
  - `export async function registerPush({ app, db, F, uid, ask }) -> boolean`. Den henter et token med `getToken(messaging, { vapidKey, serviceWorkerRegistration: await navigator.serviceWorker.ready })` og skriver `users/{uid}/devices/{id}` med `{ token, updatedAt: Date.now() }`.
  - `id` er de første 40 hex-tegn af SHA-256 af tokenet.
  - Med `ask: true` kaldes `Notification.requestPermission()` først. Med `ask: false` registreres kun, hvis tilladelsen allerede er givet.
- `window.nineSync` får `signedIn: boolean` og `enablePush()`, som kalder `registerPush({ ..., ask: true })`, når man er logget ind.
- `firebase-config.js` eksporterer `vapidKey` (offentlig, fra brugeren).

- [ ] **Step 1: Regler.** Tilføj `devices` til de tilladte `store` i `firestore.rules`, og skriv i kommentaren, at `sent` kun skrives af serveren. Klienten må ikke skrive i `sent`, så listen er `['notes', 'tasks', 'lists', 'sections', 'devices']`. Indholdet af `devices` synkroniseres ikke til IndexedDB, fordi `STORES` i `sync.js` er uændret.

- [ ] **Step 2: `push.js`, og kald fra `sync.js`.**
  - Ved login, efter `pushPending`, kaldes `registerPush({ ask: false })`.
  - Messaging-biblioteket hentes fra `https://www.gstatic.com/firebasejs/${V}/firebase-messaging.js`.
  - Hvis `isSupported()` er false, eller `vapidKey` mangler, gør den intet.

- [ ] **Step 3: Service worker.**
  - `sw.js` får `push`-handleren `e.waitUntil(self.registration.showNotification(data.title, { body: data.body, tag: data.taskId, icon: 'assets/9notes-192.png', data: { listId: data.listId } }))`. Data læses fra `e.data.json().data`, sådan som FCM leverer data-beskeder.
  - `notificationclick` lukker notifikationen, fokuserer et åbent vindue og navigerer det til `./?list={listId}`, eller åbner et nyt vindue på den adresse.
  - `app.js` læser ved start `new URLSearchParams(location.search).get('list')`. Hvis listen findes, kaldes `openTaskList`, og derefter `history.replaceState` til `./`.
  - Hæv `CACHE` og tilføj `push.js` til `SHELL`.

- [ ] **Step 4: Verificér i preview.**
  - `sw.js` og `push.js` indlæses uden fejl i konsollen.
  - Ved at kalde push-handlerens logik med et falsk event (eller `self.registration.showNotification` fra siden) vises en notifikation.
  - `?list=<id>` åbner listen og rydder adressen.
  - Uden `vapidKey` sker der intet, og der kommer ingen fejl.

- [ ] **Step 5: Commit.** Kør `git add push.js sync.js sw.js app.js firebase-config.js firestore.rules && git commit -m "Påmindelser: push-registrering og notifikationer i service worker"`.

### Task 4: Udrulning og The Nine Design

Dette kræver brugerens medvirken. Følgende må Claude ikke gøre: oprette nøgler, ændre regler i konsollen eller læse brugerens data i Firestore.

- [ ] **Step 1: Bed brugeren om tre ting.**
  - Brugeren laver Web Push-nøglen i konsollen og sender den offentlige del. Den sættes i `firebase-config.js` og committes.
  - Brugeren tjekker reglerne i konsollen mod repoet og indsætter den nye `firestore.rules`.
  - Brugeren godkender `firebase deploy --only functions`.

- [ ] **Step 2: Push og live-tjek.** Push til main. Vent til `sw.js` på GitHub Pages har den nye `CACHE`. Tjek i loggen fra `firebase functions:log --only paamindelser`, at funktionen kører uden fejl.

- [ ] **Step 3: End-to-end med brugeren.**
  - Brugeren sætter en påmindelse til i morgen på telefonen (9Notes på hjemmeskærmen, logget ind) og siger ja til notifikationer.
  - Claude kan ikke se brugerens data. Til en hurtig prøve kan brugeren selv sætte en testopgave med `remindAt` lidt frem via appens konsol på desktop. Ellers venter man til kl. 08:00.

- [ ] **Step 4: The Nine Design.** I artefaktet (slug `04ace075-529d-4345-883c-73210110ace8`, `project/Brugerflade.md`):
  - ⋯-menuens punkter bliver Tema, Påmindelser, Arkiv og Papirkurv.
  - Tilføj et kort mønster "Påmindelser": klokke-handling, datovælger med tidligste dato i morgen, visningen med dato og liste, og "Fjern påmindelse" som stille knap.
  - Opdatér `lastChange` i `project/design-system.json`.
