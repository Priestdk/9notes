# 9Notes: sync mellem enheder

## Hvorfor
Brugeren vil have de samme noter, opgavelister og opgaver på Mac og Android, og sync skal være lige så glidende som i UpNote. Appen skal stadig virke offline og føles hurtig.

## Mål
- Noter, lister og opgaver (også papirkurv og permanent slettede) synkroniseres automatisk, når enheden er online.
- Appen kan bruges uden login. Sync går først i gang, når man logger ind.
- Ændringer fra en anden enhed dukker op uden genindlæsning (inden for få sekunder).

## Ikke-mål
- Deling med andre, samarbejde i realtid og versionshistorik.
- Fletning af tekst, når samme note er rettet to steder samtidig.
- Kryptering, så Google ikke kan læse indholdet. Det kan komme senere.

## Valgt løsning (brugeren valgte nr. 1)
Login med Google og Firebase (Firestore) som mødested. De to fravalgte løsninger var Google Drive, som er langsommere og kræver nyt login indimellem, og en sync-kode via Cloudflare, som betyder mere egen kode.

## Sådan virker det
- **IndexedDB er stadig appens database.** Firestore er kun et mødested. Alle gemninger går allerede gennem `save(store, obj)`, og derfra sendes posten også til Firestore.
- **Placering i skyen:** `users/{uid}/{notes|tasks|lists}/{id}`. Hver post er et dokument med de samme felter, som ligger lokalt.
- **Konflikter:** den post med højest `updatedAt` vinder. Sletning er en gravsten (`deleted: true`) og synkroniseres som alle andre ændringer.
- **Op til skyen:** ved login og hver gang appen starter, sendes alle lokale poster, der er ændret siden sidst (`updatedAt` > `lastPush` i localStorage). Derefter sendes hver ændring med det samme. Er man offline, sendes ændringerne næste gang. Ingen ændringer går tabt, heller ikke hvis appen lukkes, mens man er offline.
- **Ned fra skyen:** en live-lytter på poster med `updatedAt` > `lastPull`. Posten gemmes kun lokalt, hvis den er nyere end den lokale udgave. Derefter tegnes skærmen igen.
- **Den åbne note:** kommer der en nyere udgave af den note, man står i, opdateres editoren kun, hvis den ikke har fokus. Mens man skriver, vinder ens egen tekst.
- **Sikkerhed:** Firestore-regler tillader kun den indloggede bruger at læse og skrive under sit eget `uid`.
- **Indlæsning:** Firebase-biblioteket hentes fra Googles CDN med dynamisk `import()`. Kan det ikke hentes, fx offline, virker appen som nu, bare uden sync.

## Brugerflade (så lidt som muligt)
Nederst i sidepanelet, over Number9-logoet, står én linje:
- Ikke logget ind: knappen **"Log ind for at synkronisere"**, som åbner Google-login i et popup-vindue.
- Logget ind: **"Synkroniseret"**, når alt er sendt, og **"Venter på net"**, når man er offline. Klikker man på linjen, ser man e-mailadressen og knappen **"Log ud"**.

På mobil ligger linjen i menuskærmen.

## Første sync
Begge enheder sender deres data op, og alt flettes. Brugerens to enheder har hver deres standardliste "Opgaver" med forskelligt id. Ved første sync skal der derfor ryddes op: hvis der findes to aktive lister med navnet "Opgaver", og den ene er tom, flyttes den tomme til papirkurven.

## Det, brugeren selv skal gøre (jeg guider trin for trin)
1. Oprette et gratis Firebase-projekt med egen Google-konto.
2. Slå Google-login og Firestore til.
3. Tilføje `priestdk.github.io` som tilladt domæne.
4. Indsætte sikkerhedsreglerne, som jeg skriver.
5. Kopiere projektets config, som er offentlig og ikke hemmelig, til mig.

Jeg opretter intet på brugerens vegne.

## Overladt til den, der bygger
- Hvilken version af Firebase SDK der bruges. Den låses fast i URL'en.
- Hvordan statuslinjen præcist ser ud efter The Nine Design.
- Hvordan sync testes lokalt. Muligheden er Firebase-emulatoren eller et testprojekt. Ellers testes der mod det rigtige projekt med testdata, som ryddes op bagefter.
