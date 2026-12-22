# Krypteret synkronisering (2a) – plan

**Mål:** Alt indhold låses på enheden, før det sendes til Firestore, og en eksisterende konto kan skifte uden at miste noget.

**Design:** `docs/superpowers/specs/2026-12-22-kryptering-design.md` (godkendt 22.12.2026). Udføres i samme session, tests først, på grenen `kryptering`.

## Faste rammer
- Lokale poster og `DB_VERSION` (4) ændres ikke. Ingen biblioteker. Kun opdigtede testdata.
- Nøgle, kode og indhold må ikke stå i logfiler, adresser, sikkerhedskopi eller repo.
- Deploy af server, regler og app kræver hver især brugerens ja.

## Valg, designet overlod til byggeren
- `kid` og krypteringsnøglen udledes af nøglen med HKDF, så en forkert nøgle opdages med det samme.
- Tilføj-koden er 20 tegn, og QR-koden er version 1-M, som har plads til præcis 20 tegn. `qr.js` kan kun den størrelse.
- Dokumentet i `pairing` hedder noget, der er udledt af koden, så den nye enhed kan finde det uden andet end koden.
- Reglerne kræver også, at `kid` passer med `keys/account`, og at `keys/account` ikke kan slettes af en enhed.
- "Start forfra" overskriver `keys/account` i stedet for at slette det, så de gamle samlinger ikke åbnes igen.
- Vinduerne ligger i en ny fil, `fortrolighed.js`, så `app.js` ikke vokser.
- Kopien i `functions/src` hedder `krypto.cjs`, fordi mappen bruger ES-moduler. `md.js` kopieres først ind i 2b, hvor den skal bruges.
- Broens skrivninger sker i en transaktion, der også læser `keys/account`, så et skift, der begynder imens, ikke får læsbar tekst bagefter.

## Opgaver
1. **krypto.js** – `test/krypto.test.js`. `newSecret`, `open(secret, uid)` → `{ kid, seal, unseal, lockRecord, unlockRecord, lockReminder, unlockReminder }`, `newCode('recovery'|'pairing')`, `parseCode`, `formatCode`, `sealWithCode`, `unsealWithCode`, `pairingId`, `newBridgePair`, `sealForBridge`, `unsealForBridge`, `noteHead`, `reminderText`, `docSize`, `MAX_DOC`.
2. **qr.js** – `test/qr.test.js`. `matrix(text)` → 21×21 booleans, `svg(text)`. Læses tilbage af en uafhængig læser.
3. **laas.js** – `test/laas.test.js` med `test/fake-sky.js` (sky i hukommelsen, der håndhæver reglerne). `status`, `begin`, `confirm`, `register`, `move`, `unlockWith`, `addDevice`, `showCode`, `beginChange`, `commitChange`, `finish`, `send`, `read`, bro til/fra. Afbrydelse efter hver skrivning, to enheder på én gang, gammel version undervejs, fejl i kontrollen.
4. **sync.js** – to tilstande (læsbar som før, låst), pause uden nøgle, markører pr. `kid`, for stor note, ulæselig post.
5. **fortrolighed.js, index.html, style.css, tekster.csv, sw.js, app.js** – vinduer, menupunkt, statuslinje, push med låst tekst.
6. **functions** – `lager.js` (læsbart eller låst), broen og påmindelserne, `bridge/info`, `krypto.cjs` med test for ens indhold, README.
7. **firestore.rules** – reglerne i designet. Afprøves i emulatoren.
8. **Samlet afprøvning** – to opdigtede enheder i en rigtig browser. Dernæst The Nine Design og version 49.

## Særligt at holde øje med
- Appen lukkes mellem to trin i skiftet: næste start fortsætter, og intet er væk.
- To vinduer på samme enhed skifter samtidig: resultatet er det samme.
- Der tastes `O` for `0` eller `I` for `1` i koden: det virker.
- Nettet forsvinder under skiftet: vinduet siger det, og "Prøv igen" virker.
- Nøglen er skiftet på en anden enhed: denne enhed sætter synkroniseringen på pause og sender intet.
