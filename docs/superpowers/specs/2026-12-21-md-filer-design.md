# Noter og opgavelister som md-filer (trin 1) – design

## Hvorfor
9Notes skal kunne bruges som "second brain" sammen med Claude og andre LLM'er og helt erstatte et program som Obsidian. Det kræver, at noterne findes som almindelige md-filer i en mappe, som brugeren selv vælger, så andre programmer kan læse og skrive dem. Brugerne er også mere trygge, når originalen ligger på deres egen computer.

Dette er trin 1 af fem:
1. Mappe og md-filer på computeren (dette design).
2. Krypteret synkronisering, så kun brugerens egne enheder kan læse noterne.
3. `[[links]]`, "Nævnt i", søgning og graf.
4. Vejledning til LLM'er i mappen.
5. Flytning fra Obsidian og orden i egne noter og viden.

## Mål
- I ⋯-menuen på computeren vælger brugeren en mappe. Derefter ligger alle noter og opgavelister som md-filer i mappen.
- Rettelser går begge veje. Det, man skriver i 9Notes, også på mobilen, havner i filerne. Det, andre skriver i filerne, havner i 9Notes og derfra på mobilen.
- Nye og ændrede filer dukker op i 9Notes inden for få sekunder, mens 9Notes er åben, og ellers næste gang den åbnes. Med "Start ved login" i Chrome er 9Notes åben, når computeren er tændt.
- Ingen eksisterende note ændres af, at mappen vælges. Der tages en sikkerhedskopi før første gang.
- md, som 9Notes ikke kan vise, bevares tegn for tegn.

## Ikke-mål
- Links, backlinks, søgning og graf. Det kommer i trin 3, og indtil da står `[[links]]` som tekst.
- Kryptering. Det kommer i trin 2, og indtil da ligger noterne i skyen som i dag.
- Vejledning til LLM'er (trin 4).
- En mappe på mobilen. Mobilen får alt gennem skyen som i dag.
- Billeder og andre bilag. Filer, der ikke er md, bliver ignoreret og aldrig rørt.
- En rigtig Mac-app, der kører i baggrunden. Brugeren har valgt "Start ved login".
- Flere computere, der arbejder med den samme mappe.
- At holde enkelte opgavelister uden for mappen. Det kan kun sektioner.
- Versionshistorik og fletning af tekst inde i en note.

## Anti-mål (dette ville være en fiasko, selv om det virker)
- Tekst går tabt eller ændres, uden at nogen har rettet i den.
- 9Notes skriver en fil om, som ingen har ændret, eller "rydder op" i md, som andre har skrevet.
- Mange noter havner i papirkurven, fordi mappen et øjeblik ikke kunne læses.
- En sektion, brugeren vil holde privat, ender i mappen, uden at brugeren har valgt det.
- Alle noter bliver til dubletter, fordi mappen vælges igen.

## Rammer
- Ingen byggetrin og ingen nye biblioteker i appen. Ren JavaScript som resten.
- Kun på computer i Chrome og Edge, både som installeret app og i en fane (`showDirectoryPicker`).
- `FileSystemObserver` (Chrome 133 og nyere) bruges, når den findes. Ellers kigger 9Notes efter ændringer med faste mellemrum.
- En installeret app beholder adgangen til mappen efter genstart. I en fane spørger Chrome igen.
- Alle tekster står i tekster.csv på dansk og engelsk. Brugerfladen følger The Nine Design.
- Test kører med `node --test test/`. Repoet er offentligt, så testdata skal være opdigtede. Brugerens rigtige noter må aldrig komme i repoet.
- Datamodellen udvides kun med det, der står under Data. Ingen eksisterende felter eller værdier ændres.
- Firestore tillader højst 1 MiB pr. note.

## Fremgangsmåde
Tre veje blev overvejet:
1. **Filerne spejler appens database (valgt).** IndexedDB er stadig appens database, og noter gemmes stadig som html. Et nyt modul på computeren omsætter mellem html og md og holder mappen og databasen ens. Mobilen, synkroniseringen og broen virker som før, og eksisterende noter bliver ikke rørt.
2. **md som appens format overalt.** Det giver ét format, men alle eksisterende noter skulle omskrives, og alle enheder skulle skifte på én gang. Den blev fravalgt, fordi eksisterende noter ikke må ændres.
3. **Et hjælpeprogram ved siden af 9Notes**, der kører i baggrunden. Den blev fravalgt, fordi brugeren ikke vil have ekstra programmer.

Claude valgte vej 1, da brugeren havde overladt valget af løsning. Valget bygger på brugerens beslutninger om at bruge "Start ved login" og undgå ekstra programmer.

## Design

### Mappen
```
Den valgte mappe/
├── Gaveidéer.md          noter uden sektion
├── Arbejde/              én mappe pr. sektion
│   └── Møde om budget.md
├── Arkiv/                arkiverede noter
└── Opgaver/              én fil pr. opgaveliste
    └── Indkøb.md
```
- Sektioner er mapperne øverst i den valgte mappe. En sektions mappe oprettes, når den første note skrives i den.
- Dukker der en ny mappe op øverst, bliver den til en ny sektion.
- Filer i dybere undermapper hører til sektionen øverst og bliver liggende, hvor de er.
- `Arkiv` og `Opgaver` er reserverede navne. De følger appens sprog, når mappen vælges, og ændres ikke bagefter. Hedder en sektion det samme, får dens mappe " 2" bag navnet.
- 9Notes husker, hvilken mappe hver sektion har. Et sektionsnavn med tegn, som mappenavne ikke tåler, får et renset mappenavn.
- Arkiverede noter ligger i `Arkiv/`. En fil i en undermappe af `Arkiv/` regnes også som arkiveret.
- Filer i undermapper af `Opgaver/` bliver ignoreret.
- Noter i papirkurven ligger ikke i mappen.
- Sektioner, som brugeren har holdt ude, ligger ikke i mappen. Det gælder også deres arkiverede noter. Flytter man en note ind i en sådan sektion, fjernes dens fil. Flytter man den ud igen, skrives filen.
- Fastgørelse (hjertet) og den rækkefølge, man har trukket noterne i, findes kun i 9Notes.
- Følgende bliver ignoreret:
  - mapper og filer, hvis navn starter med punktum, fx `.obsidian` og `.git`
  - filer, der ikke er md
  - `CLAUDE.md` og `AGENTS.md` øverst i mappen, som er reserveret til trin 4

### Filnavne
- En note får filnavn efter sin første linje (titlen).
- Tegn, som filnavne og links ikke tåler, fjernes: `/ \ : * ? " < > | [ ] # ^`. Navnet forkortes til højst 100 tegn.
- Findes navnet allerede i mappen, får det " 2", " 3" og så videre bag navnet. Store og små bogstaver regnes som ens, som på macOS. Det samme gælder æ, ø, å og andre bogstaver, der kan gemmes i forskellige Unicode-former.
- Retter man titlen i 9Notes, får filen det nye navn, når man forlader noten.
- Omdøber nogen filen uden for 9Notes, beholder noten sin titel.
- En note uden tekst bliver ikke gemt som fil.

### Fra note til md og tilbage
Noter gemmes stadig som html i 9Notes. Omsætningen sker kun på computeren.

| I 9Notes | I filen |
|---|---|
| Overskrift 1–4 | `#` til `####` |
| Afsnit | afsnit med en tom linje imellem |
| Linjeskift inde i et afsnit | ny linje |
| Fed og kursiv | `**fed**` og `*kursiv*` |
| Understreget | `<u>understreget</u>` |
| Punkt- og nummerlister, også med indrykning | `- ` og `1. ` med indrykning |
| Tabel, hvor første række er fed | GFM-tabel med første række som overskrift |

Regler:
- **Det, 9Notes ikke kan vise,** står som almindelig tekst, præcis som i filen, og skrives tilbage tegn for tegn. Det gælder fx kodeblokke, citater, billeder, `[[links]]`, `[tekst](adresse)` og overskrift 5–6.
- **Det, 9Notes kan vise,** kan få et ensartet udseende, når noten gemmes fra 9Notes. Fx bliver `* punkt` til `- punkt`, og `__fed__` bliver til `**fed**`. Indholdet er det samme.
- **Frontmatter** (blokken mellem `---` øverst i filen) gemmes ordret i et felt på noten og skrives tilbage uændret. I trin 1 vises frontmatter ikke i 9Notes.
- **Alt, hvad editoren i 9Notes kan lave,** skal kunne gå fra html til md og tilbage uden at ændre sig. Det gælder også tegn som `*`, `_`, `#`, `-`, `>`, `|`, `<` og `\` midt i almindelig tekst og tomme linjer lavet med Shift+Enter.
- Filer gemmes i UTF-8 med linjeskift som LF og et linjeskift til sidst.

### Opgavelister som md
```
# Indkøb

- [ ] Mælk
- [ ] Ring til tandlægen ⏰ 2026-12-22 08:00
    Detaljer står indrykket under opgaven.
- [x] Æg
```
- Hver liste får sin egen fil i `Opgaver/`. Filnavnet og første linje er listens navn.
- Listens navn følger første linje, ligesom en notes titel. Omdøber man listen i 9Notes, får filen det nye navn. Omdøber nogen filen uden for 9Notes, beholder listen sit navn.
- Når 9Notes laver en ny fil til en liste, står de åbne opgaver først i samme rækkefølge som i appen. Derefter kommer opgaver med påmindelse og til sidst de færdige. Opgaver i papirkurven står ikke i filen.
- 9Notes retter kun de linjer i filen, der er opgaver: afkrydsning, tekst, påmindelse og detaljer. Overskrifter, afsnit og punkter uden tjekboks bliver stående, hvor de står. Det gælder også, når en opgave bliver færdig: den får `[x]`, men bliver på sin plads.
- Nye opgaver fra 9Notes kommer ind efter den sidste opgave i filen. Opgaver, der flyttes til papirkurven, fjernes fra filen.
- `⏰ ÅÅÅÅ-MM-DD TT:MM` sidst på linjen er en påmindelse. Skriver Claude den i filen, sætter 9Notes påmindelsen. Fjernes den, fjernes påmindelsen.
- Indrykkede linjer under en opgave er dens detaljer.
- Det, der ikke er opgaver, vises ikke i appen i trin 1.
- Når 9Notes læser filen, findes opgaverne sådan:
  - En opgave med samme tekst er den samme opgave.
  - Af resten parres de opgaver, hvis tekster ligner hinanden. Så er det stadig den samme opgave, når kun teksten er rettet.
  - Resten bliver til nye opgaver eller ryger i papirkurven.
- En ny fil i `Opgaver/` bliver til en ny liste.
- Opgavelisterne kan slås til og fra samlet i vinduet "Mappe på computeren". De øvrige afgørelser fra bygningen står i planen `2026-12-22-opgavefiler-1b.md`.
- Flyttes en liste til papirkurven, fjernes dens fil. Gendannes listen, skrives filen igen. Forsvinder filen, flyttes listen til papirkurven.

### Begge veje
For hver fil husker 9Notes, hvordan filen så ud, da fil og note sidst var ens: tidspunkt, størrelse og en kontrolsum. 9Notes husker også notens `updatedAt` fra dengang.

| Sket siden sidst | Det gør 9Notes |
|---|---|
| Kun filen er ændret | Noten får filens indhold. |
| Kun noten er ændret, også fra mobilen eller broen | Filen skrives. |
| Både fil og note er ændret | Den nyeste ændring vinder. Filens tidspunkt sammenlignes med notens `updatedAt`. Den anden udgave gemmes som en ny note, "Titel (konflikt)", med sin egen fil ved siden af. |
| En ny fil | 9Notes laver en ny note. |
| En ny note | 9Notes skriver en ny fil. |
| Filen er væk | Noten flyttes til papirkurven. |
| Noten er flyttet til papirkurven | Filen fjernes fra mappen. |
| Noten er gendannet | Filen skrives igen. |
| Noten er arkiveret eller hentet tilbage | Filen flyttes til eller fra `Arkiv/`. |
| Filen er flyttet til eller fra `Arkiv/` eller til en anden sektion | Noten arkiveres, hentes tilbage eller skifter sektion. |
| Noten skifter sektion, eller sektionen bliver omdøbt eller slettet | Filerne flyttes med. |
| En sektions mappe har fået nyt navn uden for 9Notes | Sektionen får det nye navn. Det genkendes ved, at mappens filer dukker op i den nye mappe. |
| En sektions mappe er væk | Dens noter flyttes til papirkurven. Sektionen bliver i 9Notes. |

- **Opgavelister** flettes opgave for opgave. Er den samme opgave ændret begge steder, vinder den nyeste ændring. Der laves ingen konfliktkopier af opgaver.
- **Flyttede filer:** Forsvinder en fil, og dukker en fil med samme indhold op et andet sted, er det en flytning og ikke en ny note.
- **Det, 9Notes selv skriver,** genkendes på kontrolsummen og bliver ikke læst ind igen.
- **Den åbne note:** Står noten bare åben, opdateres den med det samme. Mens man skriver i den, venter 9Notes, til man forlader den. Er filen ændret i mellemtiden, gælder reglen for "Både fil og note er ændret".
- **Nye noter fra filer:**
  - Oprettelsesdatoen og placeringen i listen (`createdAt` og `order`) sættes efter filens dato.
  - `updatedAt` sættes til tidspunktet for indlæsningen, så noten altid bliver sendt op i skyen.
- **Store filer** over ca. 400 KB bliver ikke læst ind, så noten kan ligge i skyen. Mappevinduet viser, hvilke filer det drejer sig om.
- **Ét vindue ad gangen:** Er 9Notes åben i flere vinduer på samme computer, er det kun ét af dem, der arbejder med mappen (Web Locks).
- **Kopier og ændringer kommer også til mobilen:** Konfliktkopier og noter fra filer synkroniseres til mobilen som alle andre noter. Ændringer, der kommer fra skyen, skrives også i filerne.

### Hvornår 9Notes kigger efter ændringer
- **Ved start og når vinduet får fokus:** 9Notes gennemgår hele mappen, men læser kun filer, hvor tidspunkt eller størrelse er ændret.
- **Mens 9Notes er åben:** `FileSystemObserver` giver besked om ændringer, hvis browseren har den.
- **Hvert 5. minut:** 9Notes gennemgår mappen for en sikkerheds skyld. Det sker også, når observeren findes, for det er ikke sikkert, at den fanger alle ændringer, fx i mapper, som andre programmer synkroniserer. Det sker også, når vinduet er minimeret.
- **Når man skriver i 9Notes:** Ændringen skrives til filen ca. 2 sekunder efter, man er holdt op med at skrive.

### Sikkerhed
- **Første gang:**
  - 9Notes laver først en sikkerhedskopi af alle noter, lister, opgaver og sektioner, også arkiv og papirkurv. Kopien hentes ned som en JSON-fil til computerens mappe med overførsler. Den lægges ikke i den valgte mappe, så sektioner, der er holdt ude, ikke havner der.
  - Derefter skrives noterne som filer, og de filer, der allerede ligger i mappen, læses ind.
  - En fil med samme indhold som en note forbindes med noten i stedet for at blive til en dublet.
  - Ingen eksisterende note ændres, og ingen eksisterende fil overskrives.
- **Mappen vælges igen:**
  - Er det den samme mappe som før, fortsætter 9Notes, hvor den slap.
  - Er det en anden mappe, forbindes filer og noter med samme indhold, så der ikke opstår dubletter.
- **Ændrede filer:** 9Notes overskriver eller fjerner aldrig en fil, der er ændret, siden 9Notes sidst læste den. Den læses ind først.
- **Mange filer forsvinder på én gang:** Forsvinder mere end 10 filer eller en fjerdedel af dem, spørger 9Notes, før noget flyttes til papirkurven.
- **Mappen kan ikke læses**, fx fordi adgangen er mistet eller mappen er flyttet: 9Notes holder pause og viser en besked. Intet flyttes til papirkurven.
- **Andre filer:** Filer, der ikke er md, bliver aldrig rørt. En sektions mappe bliver kun slettet, hvis den er tom.
- **Afbryd forbindelsen:** Filerne bliver liggende, og noterne bliver i 9Notes. 9Notes husker mappen, så den kan fortsætte, hvis den vælges igen.

### Brugerflade
⋯-menuen får et nyt punkt: **Mappe på computeren**. Det vises kun på computer, hvor browseren kan vælge en mappe. Punktet åbner et vindue.

Når der ikke er valgt en mappe:
```
Mappe på computeren
9Notes kan gemme alle noter og opgavelister som md-filer i en
mappe på din computer. Så kan fx Claude læse og skrive dem, og det,
der bliver skrevet i filerne, kommer ind i 9Notes. Filerne er originalen.
                                                   [Vælg mappe…]
```

Når mappen er valgt, men før der sker noget:
```
Mappen "Noter" har 12 md-filer. 9Notes vil
 • hente en sikkerhedskopi af alt i 9Notes ned
 • gemme 84 noter og 5 opgavelister som filer
 • hente de 12 filer ind som noter
Sektioner, der skal med:
 [x] Arbejde   [x] Rejser   [ ] Privat
                                         [Annuller]  [Start]
```

Når mappen er forbundet:
```
Mappe på computeren
"Noter" · opdateret kl. 22.14 · 96 filer
2 filer er for store til at komme med. [Vis]
Sektioner, der skal med:
 [x] Arbejde   [x] Rejser   [ ] Privat
Vil du have, at filer fra fx Claude når frem til mobilen, selvom du ikke
har åbnet 9Notes? Så lad 9Notes starte, når du logger ind på computeren:
skriv chrome://apps i Chrome, højreklik på 9Notes, og vælg, at den skal
starte ved login.
                              [Skift mappe…]  [Afbryd forbindelsen]
```
- Fjerner man fluebenet ved en sektion, fjernes dens filer fra mappen, når man har sagt ja. Noterne bliver i 9Notes.
- Har 9Notes mistet adgangen, vises et banner øverst: "9Notes har ikke adgang til mappen "Noter". [Giv adgang]".
- Mens den første gemning står på, viser vinduet, hvor langt den er nået.

### Data
Det nye er følgende. Eksisterende felter og værdier ændres ikke.
- **To nye lagre i IndexedDB.** De findes kun på computeren og bliver ikke synkroniseret. `DB_VERSION` går fra 3 til 4.
  - `files`: filens sti, note- eller liste-id, tidspunkt, størrelse, kontrolsum og notens `updatedAt` ved sidste afstemning.
  - `settings`: mappens handle, hvilken mappe hver sektion har, de sektioner, der er holdt ude, og de reserverede mappenavne.
- **Noter** kan få feltet `frontmatter` med tekst. Det får kun noter fra filer med frontmatter. Feltet synkroniseres, så det ikke går tabt, når noten rettes på mobilen.
- **Notens html** kan indeholde md, som 9Notes ikke kan vise. Det står som almindelig tekst, så der kommer ingen nye html-elementer.
- **Firestore-reglerne og broen** ændres ikke.

### Moduler
- `md.js`: omsætter mellem html og md. Rene funktioner, der kan testes i Node.
- `mappe.js`: afstemmer mappen og databasen. Modulet er skrevet mod en lille mappe-grænseflade (list, læs, skriv, flyt, fjern), så det kan testes i Node med en mappe, der kun findes i hukommelsen.
- `app.js`: menupunktet, vinduerne og banneret. Desuden kald fra `save()` og `applyRemote()`, så ændringer fra både appen og skyen når frem til mappen.
- De nye filer kommer med i `index.html`, i `sw.js` (`SHELL` og `CACHE`) og i appens liste over filer til automatisk opdatering.

### Udrulning
- **1a:** noter, sektioner og arkiv.
- **1b:** opgavelister.

Hver del udkommer som sin egen version. Inden brugerens egne noter bruges, prøves alt i denne rækkefølge:
1. **Test i Node:** alle regler ovenfor afprøves med opdigtede data.
2. **En tom testmappe i Chrome.**
3. **En lokal kopi af brugerens nuværende md-filer:** Testen viser, hvad der ville ændre sig, hvis hver note blev rettet i 9Notes. Kun de tilladte ensretninger må forekomme. Kopien kommer aldrig i repoet.

### Det, brugeren selv skal gøre
- Vælge mappen. Til trin 1 anbefales en ny, tom mappe. Den eksisterende Obsidian-mappe flyttes ind i trin 5, når krypteringen er på plads.
- Slå "Start ved login" til for 9Notes i Chrome.

### The Nine Design
Brugerflade.md opdateres med menupunktet, vinduerne og banneret. Desuden opdateres `lastChange` i design-system.json.

## Overladt til den, der bygger
- Den præcise md-dialekt: hvilke varianter 9Notes læser, hvordan tegn escapes, og hvordan tomme linjer fra Shift+Enter skrives. Det er op til den, der bygger, så længe reglerne ovenfor holder og er dækket af test.
- De konkrete ventetider og grænser kan justeres: 2 sekunder, 5 minutter, 400 KB og 10 filer.
- Om filer flyttes med `move()` eller kopieres og slettes.
- Hvilken slags kontrolsum der bruges.
- Hvordan md, som 9Notes ikke kan vise, ser ud, fx med fast tegnbredde. Det skal følge The Nine Design.
- Den præcise opbygning af vinduerne og Chromes nøjagtige ordlyd for "start ved login".
- Rækkefølgen af nye opgaver fra en fil (fx `createdAt` i filens rækkefølge).
