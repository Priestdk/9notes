# Påmindelser på opgaver – design

Status: udkast til godkendelse, 2026-12-10.

## Hvorfor

En opgave, der først er aktuel om nogle dage, skal ikke fylde i opgavelisten i mellemtiden. Man parkerer den med en dato, glemmer den og får den tilbage, når den er aktuel, med en notifikation, så man ikke selv skal huske at kigge.

## Mål

- En åben opgave kan få en påmindelsesdato (kun dato, intet tidspunkt).
- Indtil datoen er opgaven væk fra sin liste og står i den faste liste "Påmindelser".
- På datoen kl. 08:00 (enhedens lokale tid, da påmindelsen blev sat) kommer opgaven tilbage i sin oprindelige liste, og der kommer en notifikation. Det gælder også, når appen er lukket.
- Fjernes påmindelsen, står opgaven straks i sin oprindelige liste igen.

## Ikke-mål

- Tidspunkt på dagen, gentagne påmindelser, udsættelse ("snooze") fra notifikationen.
- Påmindelser på noter.
- Ændringer i MCP-broen (`functions/src/opgaver.js`). Den viser fortsat alle åbne opgaver, også dem der venter på en påmindelse. Det kan tages op senere, men brugeren har bedt om at blive spurgt før ændringer i broens opførsel.

## Anti-mål (dette ville være en fiasko, selv om det virker)

- At en opgave mister sin oprindelige liste.
- At eksisterende opgaver eller andre poster ændres. Den eneste ændring i datamodellen er et nyt, valgfrit felt på opgaver.
- At samme påmindelse giver mange notifikationer på samme enhed.
- At nye konti eller tredjepartstjenester bliver nødvendige.

## Rammer

- Ingen byggetrin; appen er ren HTML/CSS/JS og serveres fra GitHub Pages.
- IndexedDB er appens database; Firestore (`users/{uid}/...`) er kun mødested for sync, og nyeste `updatedAt` vinder.
- Firebase-projektet `notes-e5d57` er på Blaze, og der findes allerede én Cloud Function (`ninemcp`, region europe-west1, Node 22).
- Hemmeligheder kommer aldrig i repoet. Det offentlige repo må ikke indeholde personlige oplysninger.
- Brugeren opretter selv nøgler og konti i Firebase-konsollen; Claude gør det ikke.
- The Nine Design gælder for udseendet (⋯-menuen, stille knapper, valgt-tilstand osv.).

## Fremgangsmåde

Overvejet:

1. **Kun når appen er åben** – appen viser selv en notifikation ved åbning på eller efter datoen. Enkelt, men en påmindelse kommer ikke, hvis appen ikke åbnes. Fravalgt af brugeren.
2. **Firebase Cloud Messaging + tidsstyret funktion** – appen registrerer enheden til push; en funktion i Firebase sender notifikationen. Virker med lukket app. **Valgt.**
3. **Tredjeparts push-tjeneste (fx OneSignal)** – kræver ny konto og sender data gennem endnu et firma. Fravalgt.

Browserens egne planlagte notifikationer findes ikke i Safari og Chrome, så de er ikke en mulighed.

## Design

### Data

- Opgaver får feltet `remindAt`: tidsstempel i ms for kl. 08:00 lokal tid på den valgte dato, eller `null`/fraværende.
- Opgaven beholder hele tiden sit `listId`. "Flytning" til Påmindelser er kun visning: en opgave med `remindAt > nu` vises ikke i sin liste, men i Påmindelser. Derfor kan den oprindelige liste ikke gå tabt.
- At sætte, ændre eller fjerne en påmindelse er en almindelig opdatering (`updatedAt` sættes), så den synkroniseres som alt andet.
- **Synlighedsreglen** (fælles for liste, Påmindelser, antal, timer og server): en opgave venter, når den er åben (`!done`), ikke er slettet eller i papirkurven, og `remindAt > nu`. Færdige opgaver venter aldrig. *(Claudes valg.)*
- Markeres en opgave færdig i appen, sættes `remindAt` til `null` samtidig, så den ikke forsvinder igen, hvis den gøres åben. Markeres en ventende opgave færdig via broen, står den bare under Færdige i sin liste, og serveren sender ingen påmindelse. "Slet alle færdige" behandler den som enhver anden færdig opgave. *(Claudes valg.)*
- Når datoen er nået, røres opgaven ikke: den vises igen i sin liste, fordi `remindAt <= nu`. `remindAt` bliver stående (harmløst) indtil næste ændring af påmindelsen.

Nye Firestore-steder (ikke synkroniseret til IndexedDB):

- `users/{uid}/devices/{id}`: `{ token, updatedAt }` – én pr. enhed, der har sagt ja til notifikationer. `id` er en stabil værdi pr. enhed, fx en hash af token.
- `users/{uid}/sent/{taskId}_{remindAt}`: `{ sentAt }` – skrives kun af funktionen og sikrer, at hver påmindelse kun sendes én gang. Opgaven selv ændres ikke af serveren, så der opstår ingen sync-konflikter.

`firestore.rules` udvides, så brugeren selv kan læse og skrive i `devices`. `sent` skrives kun af funktionen (admin-adgang) og behøver ingen regel for klienten. Reglerne er hidtil sat ind i Firebase-konsollen af brugeren og bliver ikke deployet fra CLI (`firebase.json` har ingen `firestore`-sektion). Sådan forbliver det: Claude opdaterer `firestore.rules` i repoet, og brugeren indsætter den i konsollen efter at have tjekket, at de nuværende regler i konsollen svarer til repoets. *(Claudes valg.)*

### Brugerflade

- **Sæt påmindelse:** åbne opgaver får en ny handling "Påmindelse" (klokke-ikon) ved siden af ≡ og ×, med samme hover/touch-regler. Klik åbner en datovælger (`<input type="date">` med `showPicker()`). Tidligste dato er i morgen. Valg af dato sætter `remindAt`, og opgaven forsvinder fra listen.
- **Påmindelser i ⋯-menuen:** nyt punkt "Påmindelser" med antal, placeret mellem temaskiftet og Arkiv (rækkefølge: Tema, Påmindelser, Arkiv, Papirkurv, sync-status).
- **Visningen Påmindelser:** egen skærm med samme header-mønster som Arkiv/Papirkurv. Rækker sorteret efter dato (nærmeste først). Hver række: opgavens tekst og under den i `small`/`ink-muted` datoen og listens navn, fx "fre. 12. dec. · Opgaver". Handlinger: "Skift dato" (åbner datovælgeren) og "Fjern påmindelse" (stille knap). Fjern sætter `remindAt` til `null`, og opgaven står straks i sin liste. Tom visning: "Ingen påmindelser".
- Er listen, opgaven hører til, i papirkurven, vises opgaven ikke i Påmindelser (samme regel som i dag: opgaver følger deres liste).
- Mens appen er åben, sætter den en timer til næste `remindAt`, så opgaven dukker op i sin liste uden genindlæsning.

### Tilladelse og registrering

- Første gang man sætter en påmindelse på en enhed, og man er logget ind, spørger appen om lov til notifikationer (`Notification.requestPermission()` direkte i klikket, som iOS kræver).
- Ved ja henter appen et FCM-token med den offentlige Web Push-nøgle (VAPID) og appens egen service worker (`sw.js`) og gemmer det i `devices`. Tokenet fornys ved hver start, når man er logget ind og har givet tilladelse.
- Siger man nej, sættes påmindelsen alligevel; opgaven kommer tilbage på datoen, men uden notifikation.
- Uden login: ingen push. Er appen åben, når tiden kommer, viser den selv en notifikation (hvis tilladt).
- Firebase Messaging-biblioteket hentes fra gstatic i samme version som resten (`13.4.0`), ligesom i `sync.js`.

### Service worker

- `sw.js` får en `push`-handler, der viser notifikationen ud fra beskedens data (titel "Påmindelse", tekst = opgavens tekst), og en `notificationclick`-handler, der åbner/fokuserer appen på opgavens liste (fx `./?list={listId}`).
- Notifikationer har `tag` = opgavens id, så en eventuel dublet erstatter den første i stedet for at lægge sig ved siden af.

### Funktionen i Firebase

- Ny funktion `paamindelser` med `onSchedule` hvert 15. minut, region europe-west1, `maxInstances: 1`, samme `NINE_UID`-hemmelighed som broen.
- Den læser `users/{uid}/tasks` med `remindAt <= nu`, frasorterer slettede, opgaver i papirkurven, færdige opgaver og opgaver, hvis liste er i papirkurven, og springer dem over, der allerede har et `sent`-dokument.
- For hver: send til alle tokens i `devices` (FCM `sendEachForMulticast`, data-besked), skriv `sent`-dokumentet. Tokens, som FCM melder ugyldige, slettes fra `devices`.
- Påmindelser, der er mere end 24 timer gamle uden at være sendt (fx første kørsel), markeres som sendt uden notifikation, så man ikke får en byge.
- Testes med de eksisterende node-tests i `functions/test` (falsk Firestore og falsk messaging), samme stil som broens tests.

### Det, brugeren selv skal gøre

1. Firebase-konsollen → Project settings → Cloud Messaging → Web Push certificates → Generate key pair, og send den offentlige nøgle (den må ligge i repoet).
2. Indsætte de opdaterede regler fra `firestore.rules` i konsollen (Firestore → Regler) og godkende deploy af funktionen (`firebase deploy --only functions`).
3. På iPhone: have 9Notes på hjemmeskærmen og sige ja til notifikationer.

### The Nine Design

Efter implementering opdateres `project/Brugerflade.md` i artefaktet The Nine Design (slug 04ace075-529d-4345-883c-73210110ace8), som brugeren tidligere har givet lov til at redigere: ⋯-menuens punkter (Tema, Påmindelser, Arkiv, Papirkurv) og mønsteret for en påmindelse (klokke-handling, datovælger, visningen).

## Overladt til den, der bygger

- Ikonets præcise tegning (klokke i samme stil som de øvrige SVG-ikoner).
- Hvordan datovælgeren placeres på desktop, hvis `showPicker()` ikke findes (fx et lille felt i rækken).
- Opdeling af funktionskoden i filer og navngivning af hjælpefunktioner.
- Datoformatet i rækken, så længe det er dansk og kort.
