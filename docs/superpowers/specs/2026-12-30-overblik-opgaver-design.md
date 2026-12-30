# Opgaver på Overblik

Godkendt 30.12.2026. Bygger videre på 2026-12-29-overblik-design.md.

## Hvad

- En linje i briefingen kan pege på en opgave: `[[opgave:<id>|tekst]]`. Den får et felt til at krydse af.
- Krydses den af på Overblik, er opgaven færdig i sin liste, og linjen forsvinder. "Fortryd" kan trykkes i
  nogle sekunder og giver også en påmindelse tilbage.
- Er opgaven færdig, slettet eller ligger dens liste i papirkurven, vises linjen ikke.
- Er opgaven udsat, efter at briefingen blev skrevet, vises linjen først, når påmindelsen går i gang. En
  opgave, der allerede ventede, bliver stående, fx under "På vej".
- Punkter under "Husk" uden en opgave får også et felt. Krydses et af, fjernes linjen fra briefingen.
- Et tryk på opgavens tekst åbner den i sin liste. Et kort uden flere linjer forsvinder.

## Sådan virker det

- Id'et kommer fra forbindelsens `vis_opgaver`. Der gættes aldrig ud fra teksten: findes opgaven ikke på
  enheden (endnu), vises linjen uden felt.
- Hvornår briefingen er skrevet, står i dens første linje ("opdateret kl. …"). Ellers bruges notens ændring.
- Fjernede Husk-linjer tæller ikke som en ny briefing, så siden åbner ikke af sig selv på andre enheder.
- I en note ligner linket andre links og åbner opgaven. Grafen viser det ikke.
- Ingen nye felter i data.

## Valgt fra

- At finde opgaven på dens tekst: briefingen skriver med egne ord, og så kan den forkerte blive krydset af.
- Almindelige markdown-links: de gemmes som ren tekst i 9Notes.

## Kendt grænse

- Rettes eller flyttes en ventende opgave efter briefingen, regnes den også som udsat og skjules, til
  påmindelsen går i gang.
