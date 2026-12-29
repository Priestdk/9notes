# 9Notes-broen (MCP)

Broen lader Claude læse, oprette og rette noter og læse, oprette, flytte og slette opgaver i 9Notes. Den er en Cloud Function i Firebase-projektet `notes-e5d57` og skriver direkte i Firestore, samme sted som appen. `sync.js` henter de nye opgaver og noter som alle andre, så de dukker op på alle enheder inden for få sekunder, når appen er åben.

## Værktøjer

- `opret_opgave(tekst, detaljer?, liste?)` opretter en opgave. Uden liste havner den i listen "Opgaver", hvis den findes, og ellers i den øverste liste i appen.
- `vis_opgaver(liste?, faerdige?)` viser åbne opgaver med id, påmindelse og `aendret`, grupperet efter liste. `faerdige: true` viser de færdige i stedet.
- `flyt_opgave(id, liste)` flytter én opgave til en anden liste. Alt andet på opgaven er uændret.
- `slet_opgave(id)` lægger én opgave i papirkurven. Den gendannes i appen. Broen kan ikke rette eller afkrydse opgaver.
- `opret_note(indhold, titel?, sektion?)` opretter en note, eventuelt i en sektion. Titlen bliver første linje som Overskrift 1; uden titel er første linje titlen. Hver linje bliver et afsnit, og linjer, der starter med "- ", bliver punkter.
- `vis_noter(antal?)` viser de senest ændrede noter (standard 10) med id, titel og et kort uddrag. Arkiverede noter og noter i papirkurven vises ikke.
- `laes_note(id, format?)` viser id, titel og hele notens tekst. Hver linje er et afsnit, og punkter starter med "- ". Med `format: "md"` vises noten som den md-tekst, `ret_note` arbejder på. Arkiverede noter kan også læses.
- `tilfoej_til_note(id, indhold, placering?)` tilføjer tekst til en note. `top` (standard) sætter den lige under titlen, `bund` sidst i noten. Teksten omsættes som i `opret_note`. Den gamle HTML bevares tegn for tegn, også formatering, tabeller og billeder: den skæres kun over ét sted. Det sker i en Firestore-transaktion, der kun skriver `html` og `updatedAt`, så `sync.js` henter ændringen på alle enheder. Bliver noten større end Firestores grænse på 1 MiB pr. dokument, afvises tilføjelsen, og noten er uændret.

- `soeg_noter(ord, arkiverede?, antal?)` finder noter, hvor alle ordene findes i teksten.
- `ret_note(id, aendret, gammel, ny)` erstatter ét stykke af md-teksten. Stykket skal findes præcis én gang.
- `vis_links(id)` viser, hvilke noter en note linker til med `[[Titel]]`, og hvilke der linker til den. Får en note ny titel med `ret_note`, fortæller svaret, hvor mange noter der stadig linker til den gamle.
- `vis_vejledning()` viser brugerens egne regler fra noten "Vejledning til AI" (`vejledning.js` finder den på titlen). Alt, der ændrer den note eller giver en anden note dens titel, afvises uden `vejledning_aftalt: true`.
- `flyt_note(id, sektion?, arkiveret?)` skifter sektion, arkiverer eller henter tilbage.
- `vis_sektioner()`, `opret_liste(navn)`, `opret_sektion(navn)` og `omdoeb_sektion(navn, nyt_navn)`.
- `laeg_i_papirkurv(id)` og `gendan(id)` for noter, og `vis_papirkurv(antal?)` for noter, opgaver og lister.

Broen kan ikke slette noget permanent, tømme papirkurven eller ændre nøgler og adgang.

### Sådan beskyttes noterne, når de rettes

- **Samtidige rettelser:** `aendret` er tidspunktet fra den læsning, rettelsen bygger på. Er posten ændret siden, afvises rettelsen. Tjekket og skrivningen sker i samme transaktion.
- **Fortryd:** Før dagens første rettelse i en note lægges en kopi i papirkurven, "Titel (før Claudes rettelse 23. dec.)". Id'et er udledt af note og dansk dato, så der højst kommer én om dagen, og den overskrives aldrig. Opgaver får ingen kopi.
- **Formatering:** Kan noten ikke skrives som md og tilbage uden at ændre sig, fx fordi den har et billede, afviser `ret_note` den.

## Låste noter

Når en konto er skiftet til låste noter (se `docs/superpowers/specs/2026-12-22-kryptering-design.md`), kan broen kun læse og skrive, hvis brugeren har sat fluebenet "Claude må læse og ændre mine noter" under ⋯ → Fortrolighed. Så ligger kontoens nøgle i `users/{uid}/bridge/key`, låst til broens offentlige nøgle. Broen henter den ved hvert kald og gemmer hverken nøgle eller læsbar tekst bagefter. Fjernes fluebenet, svarer alle værktøjer, at adgangen skal slås til. Er kontoen ikke skiftet, virker broen som før.

- `src/lager.js` er det eneste sted, der læser og skriver poster, læsbart eller låst.
- `src/krypto.cjs`, `src/md.cjs`, `src/net.cjs` og `src/vejledning.cjs` er kopier af `krypto.js`, `md.js`, `net.js` og `vejledning.js` i roden, fordi kun mappen `functions` sendes op. En test fejler, hvis de ikke er ens. Ret originalen, og kør `cp ../krypto.js src/krypto.cjs`, `cp ../md.js src/md.cjs`, `cp ../net.js src/net.cjs` eller `cp ../vejledning.js src/vejledning.cjs`.

### Broens nøgle (én gang)

```sh
cd functions
node scripts/lav-bronoegle.mjs "$TMPDIR/bronoegle"
firebase functions:secrets:set NINE_BRIDGE_KEY --data-file "$TMPDIR/bronoegle"
rm "$TMPDIR/bronoegle"
```

Scriptet viser den offentlige nøgle, som sættes som `bridgeKey` i `firebase-config.js`. Den private må aldrig ind i repoet. Skiftes nøglen, skal fluebenet i appen sættes igen.

## Påmindelser

Funktionen `paamindelser` kører hvert minut. Den finder opgaver, hvis påmindelse (`remindAt`) er nået, og sender en notifikation til alle enheder i `users/{uid}/devices`. Hver afsendelse noteres i `users/{uid}/sent/{opgave-id}_{remindAt}`, så den kun sendes én gang. Opgaverne selv ændres ikke. Færdige opgaver, opgaver i papirkurven og opgaver i en liste i papirkurven springes over. Påmindelser, der er mere end en time gamle, sendes ikke. Er noterne låst, ligger påmindelserne i `users/{uid}/reminders`: tidspunktet er læsbart, og teksten sendes låst videre og låses op på enheden.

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
5. **Deploy** fra repoets rod. Kun functions bliver deployet; Firestore-reglerne bliver ikke rørt. Hemmeligheden `NINE_BRIDGE_KEY` skal findes først (se Låste noter).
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
- Broen skriver kun under dit bruger-id og kun i noter, opgaver, lister og sektioner (og påmindelserne, når noterne er låst). I en eksisterende post skriver den kun de felter, der ændres.

## Udvikling

`npm test` i `functions/` kører alle tests uden net: logikken mod en falsk Firestore, en rigtig MCP-klient mod HTTP-delen og et tjek af `index.js`. Testene læser `newRecord` direkte fra `app.js`, så de fejler, hvis appens opgaveformat ændrer sig.
