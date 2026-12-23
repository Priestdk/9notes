# Krypteret synkronisering (trin 2) – design

## Hvorfor
Noter og opgaver ligger i dag læsbart i skyen (Firestore). Google og den, der ejer Firebase-projektet, kan teknisk set læse alles data. Det skal være slut: kun brugeren selv skal kunne læse sine data, og det skal stå tydeligt i appen.

Ejeren af 9Notes vil samtidig have, at Claude kan læse, tilføje og ændre alt i ejerens egne data, også fra chatten og mobilen. Derfor kan Claude få sin egen adgang, som brugeren selv slår til og fra.

Dette er trin 2 af de fem trin i `2026-12-21-md-filer-design.md`.

## Mål
- Alt indhold i noter, opgaver, lister og sektioner låses på enheden, før det sendes til skyen.
- Nøglen findes kun på brugerens godkendte enheder, i den gendannelseskode, brugeren gemmer, og hos Claude, hvis brugeren har sagt ja til det.
- Påmindelser kommer stadig på mobilen, når appen er lukket, og med opgavens tekst.
- Ingen eksisterende note, opgave, liste eller sektion ændres på enhederne. Hverken `updatedAt` eller andre felter røres af skiftet.
- Appen fortæller i klart sprog, hvem der kan læse hvad.
- Claude kan via broen læse, tilføje og ændre alt indhold, men ikke slette noget permanent.

## Ikke-mål
- At låse data på selve enheden. Den beskyttes af enhedens egen skærmlås. Md-filerne på computeren er heller ikke låst, for andre programmer skal kunne læse dem.
- Claude-adgang for andre brugere. Broen betjener kun ejerens konto, og andre ser ikke valget.
- Påmindelser som push til andre brugere end ejeren. Det findes heller ikke i dag.
- En liste over enheder og fjernelse af én bestemt enhed. "Skift nøgle" lukker alle andre enheder ude på én gang.
- Kodeord til 9Notes, passkeys og deling med andre.
- Versionshistorik i appen.

## Anti-mål (dette ville være en fiasko, selv om det virker)
- Noter går tabt, fordi den læsbare kopi slettes, før den låste er kontrolleret.
- En enhed med en gammel version sender læsbar tekst op, efter at krypteringen er slået til.
- En enhed uden nøglen viser tomme eller ødelagte noter eller overskriver gode data.
- Appen lover mere, end krypteringen holder.
- Nøglen, koden eller indhold havner i repoet, i en logfil, i en adresse eller i sikkerhedskopien.

## Hvem kan læse hvad bagefter

| | Brugerens enheder | Claude | Udvikleren og Google |
|---|---|---|---|
| Ejerens indhold, Claude slået til | ja | ja | teknisk muligt, fordi Claudes nøgle ligger på en server hos Google |
| Ejerens indhold, Claude slået fra | ja | nej | nej |
| Andre brugeres indhold | ja | nej | nej |

Det kan udvikleren og Google stadig se for alle brugere:
- mailadresse
- antal noter, opgaver, lister og sektioner og ca. hvor store de er
- hvornår noget sidst er ændret
- hvornår en påmindelse skal sendes

Det beskytter krypteringen ikke mod:
- **Md-filerne:** Ligger mappen i fx Google Drev, kan den tjeneste læse filerne.
- **Appens egen kode:** Brugeren skal stole på, at en ny version ikke sender nøglen videre. Koden er offentlig, så det kan kontrolleres. Appen henter også Firebase-biblioteket fra Google.
- **Andre sider på samme adresse:** Browseren skelner ikke mellem projekter på det samme github.io-domæne. Der må derfor ikke lægges fremmed kode ud på det.
- **En åben enhed:** Den, der har en ulåst enhed, kan læse alt på den.
- **Gamle kopier:** Google kan have den læsbare udgave i sine sikkerhedskopier i op til 180 dage, efter den er slettet ([Google](https://cloud.google.com/security/deletion)).

## Fremgangsmåde
Tre veje til nøglen blev overvejet:
1. **En tilfældig nøgle, en gendannelseskode og godkendelse af nye enheder (valgt).** Nøglen kan ikke gættes, og der er ikke et kodeord at huske. Til gengæld skal koden gemmes.
2. **Et kodeord, brugeren selv finder på.** Lettere at huske, men et svagt kodeord kan gættes af den, der har den låste kopi.
3. **Passkey (fingeraftryk eller ansigt).** Lettest at bruge, men understøttelsen er forskellig fra browser til browser, så koden ville stadig være nødvendig.

Tre veje til Claude blev overvejet:
1. **Claude får en nøgle, når brugeren siger ja (valgt).** Det giver fuld adgang fra chatten og mobilen. Ulempen står i tabellen ovenfor.
2. **Claude kan kun aflevere nyt.** Fravalgt, fordi Claude skal kunne læse og ændre alt.
3. **Claude kun via filerne på computeren.** Fravalgt, fordi computeren så altid skal være tændt.

## Design 2a: Kryptering

### Nøglen og koden
- **Nøglen** er 256 tilfældige bit, laves på den første enhed og låser alt med AES-256-GCM. Den ligger i IndexedDB i det eksisterende lager `settings`, som ikke synkroniseres og ikke er med i sikkerhedskopien. Den gemmes pr. konto.
- Enheden skal kunne give nøglen videre, så den gemmes, så appen kan læse den. Det gør ikke beskyttelsen ringere, for noterne ligger læsbart ved siden af.
- **Gendannelseskoden** er 7 grupper af 4 tegn, fx `7KQM-…`, uden tegn, der ligner hinanden (Crockford Base32). Det sidste tegn er et kontroltegn, så tastefejl opdages med det samme. Store og små bogstaver er ens, og mellemrum og bindestreger er ligegyldige.
- I skyen ligger nøglen låst med koden. Koden er lang og tilfældig, så HKDF-SHA-256 er nok til at lave låsen.
- Koden ligger også i skyen låst med nøglen, så en godkendt enhed kan vise den igen.

### Ny enhed
Når man logger ind på en enhed uden nøglen, er synkroniseringen sat på pause, og intet sendes eller hentes. Appen virker lokalt imens. Der er to veje:
1. **Fra en anden enhed:** På en godkendt enhed vælger man ⋯ → Fortrolighed → "Tilføj enhed". Den viser en QR-kode og den samme kode som tekst (5 grupper af 4 tegn). Den nye enhed scanner den i appen, hvis browseren kan (`BarcodeDetector`), eller man skriver teksten.
2. **Med gendannelseskoden.**

Tilføj-koden er 100 tilfældige bit og gælder i 10 minutter og kun én gang. Nøglen lægges i skyen låst med den, og dokumentet slettes, når den nye enhed har hentet det, eller når vinduet lukkes. Serveren ser aldrig koden. QR-koden indeholder kun teksten og ikke en adresse.

**Koden er væk, og ingen anden enhed er godkendt:** Har enheden noter liggende, kan brugeren vælge "Start forfra i skyen". Den låste kopi slettes, og der laves en ny nøgle ud fra det, enheden har. Det kræver, at man skriver ordet SLET i en spørgeboks, som forklarer, at det, der kun lå i skyen, er tabt.

### Det, der ligger i skyen
Alt ligger stadig under `users/{uid}/`.

| Sti | Indhold |
|---|---|
| `e_notes`, `e_tasks`, `e_lists`, `e_sections` / `{id}` | `{ v, id, updatedAt, kid, iv, data, headIv?, head? }` |
| `reminders/{opgave-id}` | `{ v, remindAt, updatedAt, kid, iv, data }` |
| `keys/account` | `{ v, state, kid, recovery, code, previous? }` |
| `pairing/{id}` | `{ v, iv, data, expiresAt }` |
| `bridge/info`, `bridge/key` | om broen findes, og nøglen låst til Claude |
| `devices`, `sent` | som i dag, uden indhold |

- `data` er hele posten som JSON, låst, i Firestores type Bytes. Alle felter er med, også dem, en nyere version måtte tilføje.
- `head` findes kun på noter: titel, et kort uddrag, sektion og de felter, der viser, om noten er arkiveret, slettet eller fastgjort. Så kan broen vise en liste uden at hente alle noter i fuld længde.
- `id`, lagerets navn, `uid`, `updatedAt` og om det er `data` eller `head` indgår i låsens kontrol (AAD). Bytter nogen rundt på dokumenter eller retter tidspunktet, bliver posten afvist.
- `kid` siger, hvilken nøgle der er brugt.
- Hver låsning får et nyt tilfældigt `iv` på 96 bit.
- Kan en post ikke låses op, springes den over, og den lokale udgave bliver stående. Markøren for hentning går ikke forbi den, og statuslinjen siger, at noget ikke kunne læses.
- "Den nyeste `updatedAt` vinder" gælder uændret.
- **Aldrig tilbage til læsbar tekst:** Har en enhed en nøgle til kontoen, sender den kun låste poster, uanset hvad der står i skyen. Mangler `keys/account`, eller passer `kid` ikke, stopper synkroniseringen med en besked.

### Firestore-regler
- Kun ejeren af kontoen har adgang til `users/{uid}/…`, som i dag.
- De nye samlinger tager kun imod de felter, der står i tabellen, så læsbar tekst ikke kan komme med ved en fejl.
- Når `keys/account` findes, kan der ikke længere skrives i de gamle samlinger `notes`, `tasks`, `lists` og `sections`. De kan kun læses og slettes.

En enhed med en ældre version får derfor nej, når den sender. Den beholder sine rettelser og sender dem låst, når den er opdateret og godkendt. Den ældre version sletter ikke noget lokalt, når dokumenter forsvinder i skyen (`removed` ignoreres allerede i `sync.js`).

### Skiftet for en konto, der har data i forvejen
Vinduet "Lås dine noter i skyen" vises efter opdateringen. Man kan vælge "Senere". Så fortsætter synkroniseringen som før, og en linje i Fortrolighed siger, at noterne endnu ikke er låst.

1. Vinduet beder brugeren åbne 9Notes på de andre enheder først, så de er opdateret.
2. Enheden henter og sender alt, så den er helt ajour. Uden net stopper det her. Er en note for stor til at ligge låst i ét dokument, stopper det også, og vinduet siger hvilken.
3. En sikkerhedskopi hentes ned.
4. Nøglen og koden laves og gemmes på enheden. Brugeren ser koden, kan kopiere den og skal skrive den sidste gruppe for at komme videre.
5. `keys/account` oprettes med `state: "moving"`. Findes den allerede, er en anden enhed kommet først, og denne beder i stedet om godkendelse. Fra nu af er de gamle samlinger lukket for skrivning.
6. Alt i de gamle samlinger læses fra serveren og lægges låst i de nye. Lokale poster, der er nyere, sendes også.
7. **Kontrol:** Alt hentes igen fra serveren, låses op og sammenlignes felt for felt med det, der blev lagt op. Antallet skal passe for hvert lager.
8. Kun poster, der bestod kontrollen, slettes fra de gamle samlinger. Når de er tomme, sættes `state: "active"`.

Bliver det afbrudt, fortsætter det samme sted næste gang. Fejler kontrollen, slettes intet, og vinduet siger, hvad der er galt. De lokale data røres ikke i noget trin.

**En ny konto** får koden vist lige efter første login. Synkroniseringen starter først, når koden er bekræftet, så der aldrig ligger læsbar tekst i skyen.

### Skift nøgle
Bruges, hvis en enhed er mistet, eller koden kan være set af andre. 9Notes laver en ny nøgle og en ny kode og låser alt i skyen igen. Alle andre enheder og Claude skal godkendes på ny. Undervejs ligger den gamle nøgle i `previous`, låst med den nye, så et afbrudt skift kan gøres færdigt. Feltet slettes til sidst. Det, en mistet enhed allerede har hentet, kan den stadig vise. Det siger vinduet.

### Påmindelser
- Når en opgave sendes op, skrives eller slettes dens dokument i `reminders` i samme transaktion. Det findes kun, når opgaven har en påmindelse, der ikke er mere end en time gammel (så længe sender serveren den også i dag), ikke er færdig og hverken selv eller med sin liste er i papirkurven.
- Kommer en liste i papirkurven eller tilbage, opdateres påmindelserne for dens opgaver også.
- Det låste indhold er opgavens tekst, højst 500 tegn, og listens id. Så er beskeden under grænsen på 4 KB for push.
- Funktionen `paamindelser` finder de påmindelser, der er tid til, og sender den låste besked videre. `sent` virker som i dag.
- `sw.js` henter nøglen i IndexedDB og låser teksten op på enheden. Kan den ikke det, står der "Du har en påmindelse", og et tryk åbner 9Notes. Den må ikke holde databasen åben, så en ny version kan opgradere den.

### Claudes adgang
- Broen får sit eget nøglepar (ECDH P-256). Den private nøgle ligger i Googles Secret Manager. Den offentlige står i `firebase-config.js`, så appen ikke kan narres til at bruge en anden.
- Broen skriver `bridge/info` på ejerens konto. Kun når dokumentet findes, viser appen afkrydsningsfeltet "Claude må læse og ændre mine noter".
- Sætter brugeren fluebenet og siger ja, låses kontoens nøgle til Claude og lægges i `bridge/key`. Fjernes fluebenet, slettes dokumentet, og broen kan ikke læse noget fra næste kald. Er man i tvivl, om nøglen er kommet videre, bruger man Skift nøgle.
- Broen læser `bridge/key` ved hvert kald og gemmer hverken nøgle eller læsbar tekst mellem kald. Den logger aldrig indhold.
- Uden adgang svarer alle værktøjer: "Claude har ikke adgang til 9Notes. Slå det til i 9Notes under ⋯ → Fortrolighed."
- Mens en konto ikke er skiftet endnu, virker broen og påmindelserne som i dag. Derfor kan serveren opdateres før appen.
- Mens `state` er `moving`, svarer broen, at skiftet er i gang, og skriver intet. Påmindelser slås op både i den gamle samling `tasks` og i `reminders`. `sent` sørger for, at den samme påmindelse kun sendes én gang.

### Brugerflade
⋯-menuen får punktet **Fortrolighed** lige over synkroniseringen. Det vises på alle enheder.

```
Fortrolighed
Dine noter er låst. Kun dine godkendte enheder kan læse dem.
Hverken Google eller udvikleren af 9Notes kan.

[x] Claude må læse og ændre mine noter
    Claudes nøgle ligger på en server hos Google. Så længe det er
    slået til, er dine noter ikke helt låst for Google.

Det kan udvikleren og Google stadig se:
din mailadresse, hvor mange noter og opgaver du har, hvornår du
retter noget, og hvornår en påmindelse skal sendes.

Filerne i mappen på computeren er ikke låst.

[Tilføj enhed]  [Vis gendannelseskode]  [Skift nøgle]      [Luk]
```
- Når Claude er slået til, står der øverst: "Dine noter er låst. Kun dine godkendte enheder og Claude kan læse dem." Sætningen om Google og udvikleren vises ikke.
- Er noterne ikke låst endnu, står der: "Dine noter er endnu ikke låst i skyen" og knappen "Lås nu".

Når koden vises:
```
Din gendannelseskode
7KQM-P2XD-9HTN-4BWC-J6RV-E8ZA-3GYF

Gem den et sikkert sted, fx i en adgangskodeboks. Mister du alle
dine enheder og koden, kan ingen låse kopien i skyen op.

Skriv de sidste fire tegn: [    ]
                                   [Kopiér]  [Fortsæt]
```

På en ny enhed:
```
Denne enhed mangler nøglen
Vælg ⋯ → Fortrolighed → Tilføj enhed på en enhed, du allerede bruger.
[Scan kode]   eller skriv den: [                    ]
Har du ingen anden enhed? Skriv din gendannelseskode i samme felt.
                                           [Senere]  [Lås op]
```
- Statuslinjen for synkronisering får teksten "Mangler nøgle", og et tryk åbner vinduet.
- Alle tekster står i `tekster.csv` på dansk og engelsk. Vinduerne følger spørgeboksen i The Nine Design.

### Moduler
- `krypto.js` (ny): nøgler, koder, låse og låse op. Rene funktioner på WebCrypto, som findes i browseren, i `sw.js` og i Node, så de kan testes med `node --test`.
- `laas.js` (ny): nøglens gang: opret, godkend, gendan, skift konto og skift nøgle. Skrevet mod en lille grænseflade til skyen, så det kan testes med en sky, der kun findes i hukommelsen.
- `qr.js` (ny): tegner en QR-kode. Egen kode, ingen biblioteker.
- `sync.js`: låser ved afsendelse og låser op ved modtagelse. Vælger gamle eller nye samlinger ud fra `keys/account`.
- `app.js`, `index.html`, `style.css`, `tekster.csv`, `sw.js`: vinduer, menupunkt, statuslinje og push.
- `functions/`: broen og påmindelserne læser og skriver låste poster. `krypto.js` og `md.js` kopieres ind før deploy, fordi kun mappen `functions` sendes op. En test fejler, hvis kopien er forskellig fra originalen.
- `firestore.rules`: reglerne ovenfor.

## Design 2b: Claude kan ændre alt
Bygges, når 2a er i brug. De syv nuværende værktøjer bevarer navn og brug. Dertil kommer:

| Værktøj | Gør |
|---|---|
| `soeg_noter` | finder noter med bestemte ord, også arkiverede, hvis man beder om det |
| `vis_sektioner` | viser sektionerne |
| `ret_note` | erstatter et stykke tekst i en note med et nyt. Stykket skal findes præcis én gang |
| `flyt_note` | skifter sektion, arkiverer eller henter tilbage fra arkivet |
| `ret_opgave` | retter tekst, detaljer og påmindelse, flytter til en anden liste eller fjerner krydset |
| `opret_liste`, `opret_sektion`, `omdoeb` | opretter og omdøber lister og sektioner |
| `laeg_i_papirkurv`, `gendan` | for noter, opgaver og lister |
| `vis_papirkurv` | viser, hvad der ligger i papirkurven, så `gendan` kan finde id'et (tilføjet, da 2b blev bygget) |

- **Format:** `laes_note` får valget `format: "md"`, og `ret_note` arbejder på den samme md-tekst med `md.js`. Så bevares formateringen. Kan en note ikke gå til md og tilbage uden at ændre sig, afviser `ret_note` den og foreslår `tilfoej_til_note`.
- **Samtidige rettelser:** `ret_note` og `ret_opgave` kører i en transaktion og afviser, hvis posten er ændret, siden Claude læste den.
- **Fortryd:** Før Claudes første rettelse i en note hver dag lægges en kopi i papirkurven med titlen "Titel (før Claudes rettelse 22. dec.)". Kopien har et fast id ud fra note og dato, så der højst kommer én pr. note pr. dag. Den gendannes som en almindelig note. Kopien kræver ingen ændring af datamodellen.
- Opgaver får ingen kopi. Slettes en opgave, ligger den i papirkurven.
- Broen kan ikke slette permanent, tømme papirkurven eller ændre på nøgler og adgang.

## Data
- Lokale poster ændres ikke, og `DB_VERSION` forbliver 4. `settings` får en række pr. konto med nøglen.
- Markørerne for afsendelse og hentning i `localStorage` får nye navne til de nye samlinger, så alt hentes forfra efter skiftet.
- Firestore tillader højst 1 MiB pr. dokument. `data` og `head` skal kunne være der sammen. En note, der bliver for stor, sendes ikke, og brugeren får besked. Den bliver på enheden.

## Udrulning
1. **Test i Node** med opdigtede data. Skiftet afprøves med afbrydelse efter hvert trin, to enheder på én gang, en gammel version, der skriver undervejs, og en note, der fejler i kontrollen.
2. **Reglerne** afprøves i Firebases emulator på computeren. Den kræver Java og Firebases værktøj. Mangler de, spørges brugeren, før noget installeres.
3. **Browseren** afprøves mod emulatoren med to opdigtede enheder.
4. **Serveren** opdateres (bro og påmindelser). Den kan både det gamle og det nye.
5. **Reglerne** lægges i Firestore.
6. **Appen** lægges online.
7. Brugeren skifter på sin computer, godkender mobilen og prøver en påmindelse med låst skærm.
8. **2b** udkommer bagefter for sig selv.

Trin 4, 5 og 6 kræver hver især brugerens ja.

## Det, brugeren selv skal gøre
- Åbne 9Notes på alle enheder, så de er opdateret, før skiftet.
- Gemme gendannelseskoden i en adgangskodeboks. Ingen andre må få den, heller ikke Claude.
- Godkende mobilen og sætte fluebenet for Claude.
- Slette sikkerhedskopien i Overførsler, når alt virker. Den er ikke låst.

## The Nine Design
Brugerflade.md får et afsnit om Fortrolighed, visning af koden, ny enhed og statusteksten. Desuden opdateres `lastChange`.

## Overladt til den, der bygger
- Den præcise ordlyd, så længe den ikke lover mere end afsnittet "Hvem kan læse hvad bagefter".
- Hvor mange poster der sendes ad gangen under skiftet, og hvordan fremdriften vises.
- Om broen gemmer låste noter i hukommelsen mellem kald for at gøre søgning hurtigere.
- Navne på felter og funktioner.
