# Lås noter for AI

Godkendt 28.12.2026: "Ja, byg det. Men AI må aldrig rette i opgaver, kun oprette."

## Hvorfor

AI skal frit kunne oprette, rette og rydde op i sine egne noter, men aldrig røre dem, brugeren
selv skriver. Brugeren skal nemt kunne se, hvad der er skrevet af hvem.

## Reglerne

- En note er låst for AI, medmindre `aiEdit` er `true`. Mangler feltet, er den låst. Derfor bliver
  ældre noter ikke ændret af, at låsen kommer til.
- Noter, brugeren opretter i appen, er låste. Noter, AI opretter (gennem forbindelsen eller som en
  ny md-fil), er åbne.
- AI må læse en låst note, men ikke rette, flytte, arkivere, slette eller gendanne den. En sektion
  med låste noter må AI heller ikke omdøbe.
- Kun brugeren kan låse op, og kun i appen. Der er intet værktøj til det, og mærket i filen er kun
  et skilt.
- AI må lægge links med en kort forklaring i en låst note, i et felt for sig. Brugeren kan slette dem.
- Opgaver: AI må oprette opgaver (også med påmindelse) og lister, men aldrig rette, sætte kryds,
  flytte, omdøbe eller slette dem. Det gælder altid og kan ikke slås fra.

## Nye felter på en note

| Felt | Værdi |
|---|---|
| `by` | `'ai'` eller `'user'`: hvem der oprettede den. Mangler det, er den brugerens |
| `aiEdit` | `true`: AI må rette. Ellers låst |
| `aiLinks` | AI's links, en linje pr. link: `[[Titel]]: forklaring` |

De ligger i posten og bliver låst med kontoens nøgle som resten. Firestore-reglerne er uændrede.

## I appen

- Knappen "AI" ved siden af Arkivér. Med streg over: låst. Uden: åben. Ét tryk skifter.
- Noter, AI har oprettet, har et lille "AI" på listen. (Fanerne Alle, Mine og AI over noterne blev
  fjernet igen 29.12.2026: sektionerne deler allerede noterne op.)
- "Links fra AI" under teksten med et kryds ved hvert link. De tæller med i "Nævnt i" og i grafen.
- Første gang: "Hvem må redigere dine noter?" med sektionerne. Noterne i de valgte sektioner bliver
  AI's og åbne. De andre røres ikke og er låste. Efter "Senere" spørges der igen ved næste start, og
  mappen virker som før indtil da. Forbindelsen regner dem som låste med det samme.
  Noten "Vejledning til AI" åbnes ikke sammen med sin sektion: den er brugerens regler for AI.

## I mappen

- En låst note har linjen `9notes-ai: read-only (…)` i filens øverste blok. Den kommer ikke ind i noten.
- AI's links står sidst mellem `<!-- 9notes:links-fra-ai -->` og `<!-- /9notes:links-fra-ai -->`. Kun
  linjer med et link er gyldige. Er der andet i delen, regnes den som almindelig tekst.
- Er en låst notes fil rettet, lægges filens udgave i papirkurven, og filen skrives igen. Er kun
  links ændret, kommer de med. Er filen slettet, flyttet eller omdøbt, lægges den tilbage.
- Er alle filer væk på én gang, spørges brugeren som før.
- 9Notes kan ikke se, om det er brugeren eller AI, der retter i en fil. Låste noter rettes i appen.
- Opgavelister: kun nye linjer og nye filer kommer ind. Alt andet skrives tilbage, som det er i appen.
- Filerne lægges kun tilbage, mens 9Notes er åben på computeren.

## Fravalgt

- Skrivebeskyttede filer: et program kan fjerne beskyttelsen eller erstatte filen, og browseren kan
  ikke sætte den.
- Lås efter mærket i filen: så kunne AI låse op ved at slette en linje.
