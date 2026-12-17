# 9Notes-broen (MCP)

Broen lader Claude oprette og læse opgaver og noter i 9Notes. Den er en Cloud Function i Firebase-projektet `notes-e5d57` og skriver direkte i Firestore, samme sted som appen. Selve appen er uændret. `sync.js` henter de nye opgaver og noter som alle andre, så de dukker op på alle enheder inden for få sekunder, når appen er åben.

## Værktøjer

- `opret_opgave(tekst, detaljer?, liste?)` opretter en opgave. Uden liste havner den i listen "Opgaver", hvis den findes, og ellers i den øverste liste i appen.
- `vis_opgaver(liste?)` viser åbne opgaver med id, grupperet efter liste.
- `marker_faerdig(id)` markerer en opgave som færdig.
- `opret_note(indhold, titel?)` opretter en note. Titlen bliver første linje som Overskrift 1; uden titel er første linje titlen. Hver linje bliver et afsnit, og linjer, der starter med "- ", bliver punkter.
- `vis_noter(antal?)` viser de senest ændrede noter (standard 10) med id, titel og et kort uddrag. Arkiverede noter og noter i papirkurven vises ikke.
- `laes_note(id)` viser id, titel og hele notens tekst. Hver linje er et afsnit, og punkter starter med "- ".
- `tilfoej_til_note(id, indhold, placering?)` tilføjer tekst til en note. `top` (standard) sætter den lige under titlen, `bund` sidst i noten. Teksten omsættes som i `opret_note`. Den gamle HTML bevares tegn for tegn, også formatering, tabeller og billeder: den skæres kun over ét sted. Det sker i en Firestore-transaktion, der kun skriver `html` og `updatedAt`, så `sync.js` henter ændringen på alle enheder. Bliver noten større end Firestores grænse på 1 MiB pr. dokument, afvises tilføjelsen, og noten er uændret.

Broen kan ikke slette noget. Det eneste, den ændrer i det, der findes i forvejen, er at markere opgaver som færdige og at tilføje tekst til en note. Den kan ikke rette eller fjerne tekst i en note, og den rører ikke arkiverede noter, noter i papirkurven eller sektioner. Broen kender ikke til påmindelser: den viser også opgaver, der venter på en påmindelse.

## Påmindelser

Funktionen `paamindelser` kører hvert kvarter. Den finder opgaver, hvis påmindelse (`remindAt`, kl. 8 på den valgte dato) er nået, og sender en notifikation til alle enheder i `users/{uid}/devices`. Hver afsendelse noteres i `users/{uid}/sent/{opgave-id}_{remindAt}`, så den kun sendes én gang. Opgaverne selv ændres ikke. Færdige opgaver, opgaver i papirkurven og opgaver i en liste i papirkurven springes over. Påmindelser, der er mere end et døgn gamle, noteres uden at blive sendt.

Opsætning ud over nedenstående:

- **Web Push-nøgle:** Firebase-konsollen → Project settings → Cloud Messaging → Web Push certificates → Generate key pair. Den offentlige nøgle sættes som `vapidKey` i `firebase-config.js`. Den er ikke hemmelig.
- **Regler:** Reglerne fra `firestore.rules` indsættes i konsollen (Firestore → Regler), så enhederne må gemme sig i `devices`.

## Opsætning (én gang)

1. **Blaze.** I Firebase-konsollen: projektet notes-e5d57 → Upgrade → Blaze. Sæt en budgetalarm i Google Cloud Billing, fx på 10 kr. Den stopper ikke forbruget, men du får besked.
2. **Dit bruger-id.** Firebase-konsollen → Authentication → Users → kolonnen "User UID" ud for din Google-konto.
3. **Værktøjer.** Kræver Node.js (fx `brew install node`).
   ```sh
   npm install -g firebase-tools
   firebase login
   cd functions && npm install && npm test
   ```
4. **Hemmeligheder.** De gemmes i Googles Secret Manager og aldrig i repoet, som er offentligt.
   ```sh
   openssl rand -hex 32                          # din nøgle: gem den et sikkert sted
   firebase functions:secrets:set NINE_MCP_KEY   # indsæt nøglen
   firebase functions:secrets:set NINE_UID       # indsæt dit bruger-id
   ```
5. **Deploy** fra repoets rod. Kun functions bliver deployet; Firestore-reglerne bliver ikke rørt.
   ```sh
   firebase deploy --only functions
   ```
   Sig ja, hvis Firebase spørger, om gamle images skal ryddes op automatisk. Til sidst står der en *Function URL*.
6. **Connector-adressen** er Function URL + `/<nøgle>/mcp`, fx `https://ninemcp-xxxx-ew.a.run.app/<nøgle>/mcp`.
7. **Claude.** Customize → Connectors → Add custom connector. Kald den 9Notes, og indsæt adressen fra trin 6. Vælg "No sign-in", hvis den spørger.
   Har dialogen feltet "Request headers", er det lidt sikrere at bruge adressen uden nøgle (`…/mcp`) og headeren `authorization` med værdien `Bearer <nøgle>`.
8. **Test.** Sig fx "Læg en opgave i 9Notes: ring til revisoren fredag".

Du kan også teste uden Claude med `npx @modelcontextprotocol/inspector`: vælg transporten Streamable HTTP, og indsæt adressen fra trin 6.

## Skift nøglen

Kør `firebase functions:secrets:set NINE_MCP_KEY` med en ny nøgle, og deploy igen. Fjern derefter connectoren i Claude, og tilføj den igen med den nye adresse.

## Pris

Ved nogle få opgaver om dagen ligger alt inden for Googles gratis forbrug:

- Cloud Functions (2nd gen): 2 mio. kald og 180.000 vCPU-sekunder om måneden.
- Firestore: 50.000 læsninger og 20.000 skrivninger om dagen.
- Secret Manager: 6 hemmeligheder og 10.000 opslag om måneden.

Det eneste, der kan koste lidt, er lagring af broens container-image ud over 500 MB, til 0,10 USD pr. GB om måneden. `maxInstances: 2` sætter et loft over forbruget, hvis nogen hamrer løs på adressen. Når der ikke bliver brugt nogen kald, kører der ingen instanser.

## Sikkerhed

- Nøglen er den eneste adgang. Står den i adressen, kommer den også med i Googles logs for dit eget projekt.
- En forkert nøgle giver 404, så broen afslører ikke, at den findes.
- Broen skriver kun under dit bruger-id og kun i `tasks` og `notes`. I en eksisterende note skriver den kun `html` og `updatedAt`.

## Udvikling

`npm test` i `functions/` kører alle tests uden net: logikken mod en falsk Firestore, en rigtig MCP-klient mod HTTP-delen og et tjek af `index.js`. Testene læser `newRecord` direkte fra `app.js`, så de fejler, hvis appens opgaveformat ændrer sig.
