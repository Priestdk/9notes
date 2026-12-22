# Opgavelister som md-filer (trin 1b) – implementeringsplan

**Goal:** Hver opgaveliste ligger som en md-fil i mappen `Opgaver`, og rettelser går begge veje.

**Architecture:** Et nyt, rent modul `opgaver.js` læser og retter opgavelinjer, sammenligner app, fil og sidste afstemning opgave for opgave og udfører planen mod mappe-grænsefladen fra `mappe.js`. `mappe-browser.js` kører det efter noterne i samme kørsel. `app.js` leverer listerne og opgaverne.

**Spec:** `docs/superpowers/specs/2026-12-21-md-filer-design.md`, afsnittet "Opgavelister som md".

## Global Constraints
- De samme som i `2026-12-21-md-filer-1a.md`. Datamodellen ændres ikke. Næste version er `9notes-v48`.
- Kun linjer, der er opgaver, rettes. Alt andet i filen bevares tegn for tegn, også BOM og CRLF.

## Afgørelser ud over designet
1. **Til og fra:** Et flueben "Opgavelister" styrer, om de kommer med (`settings.lists`). Er mappen forbundet før v48, er det slået fra, til brugeren slår det til. Findes der allerede md-filer i `Opgaver`, er det også slået fra fra start, og vinduet forklarer hvorfor. Slås det fra, bliver filerne liggende, for de kan have tekst, som kun findes dér.
2. **Genkendelse:** Samme tekst er samme opgave. Ellers parres opgaver med tekster, der ligner hinanden. Resten bliver til nye opgaver og papirkurv. Designet parrede resten i rækkefølge, men så ville en slettet opgave ikke kunne findes i papirkurven.
3. **Samme navn:** En ny fil med samme navn som en liste uden fil lægges sammen med listen. Intet fjernes.
4. **Felter flettes hver for sig:** Er teksten rettet i filen og fluebenet sat i appen, gælder begge dele. Er samme felt ændret begge steder, vinder den nyeste ændring.
5. **Gamle påmindelser:** Et `⏰` i fortiden bliver ikke til en påmindelse, så en gammel fil ikke udløser notifikationer. Linjen ændres ikke.
6. **Anden tekst i filen:** Kommer listen i papirkurven, huskes filens tekst på computeren og kommer med igen, hvis listen gendannes.
7. **En tom fil** venter ligesom en tom note. Den tømmer ikke listen.
8. **En kodeblok, der ikke er lukket,** regnes ikke som en kodeblok, så opgaverne under den ikke ser slettede ud.

## Review Focus
1. En fil, der er tom et øjeblik under en synkronisering, må ikke sende opgaver i papirkurven.
2. Uændrede filer må aldrig skrives om, heller ikke med CRLF, BOM eller anden tidszone.
3. Tekst, der ikke er opgaver, må aldrig gå tabt.
4. En kørsel, der stopper midtvejs, må ikke give dubletter.
5. Opgavelisternes poster i indekset må ikke forstyrre noternes afstemning.

## Opgaver
- [x] **1. Læs og ret filer.** `opgaver.js`: `parse(text)`, `render(list, tasks)`, `merge(...)`. Test: `test/opgaver.test.js`.
- [x] **2. Afstemning.** `plan(state)` og `sync({ folder, index, app, settings, allowRemovals, now, full })`. Test: `test/opgaver-sync.test.js` med `fake-mappe.js`, som får `listTasks()`.
- [x] **3. Browser og app.** `createFolder().listTasks()`, `setLists`, `listApp` i `app.js`, fluebenet og teksterne, `save`/`applyRemote`-kroge, `index.html`, `SHELL`, `CACHE` og `fingerprint()`.
- [ ] **4. Prøv i browseren** med en testmappe, gennemgå ændringerne, og commit lokalt. Push kræver brugerens ja.
