# Vejledning til AI: design (trin 4)

Status: godkendt 23. december 2026.

## Formål
Claude og andre AI-værktøjer skal vide, hvordan noterne er bygget op, og hvad de må. Det skal gælde, uanset om de arbejder i mappen med md-filer eller gennem broen (MCP), og brugeren skal selv kunne rette reglerne ét sted.

## Sådan er det i dag
- Gennem broen får Claude en fast tekst fra serveren. Brugeren kan hverken se eller rette den i appen.
- I mappen får et AI-værktøj intet at vide. `CLAUDE.md` og `AGENTS.md` er reserverede navne, som 9Notes ignorerer.

## Design
Vejledningen har to dele.

**1. Brugerens regler: en almindelig note, "Vejledning til AI".**
- ⋯-menuen får punktet "Vejledning til AI". Det åbner noten. Findes den ikke, spørger 9Notes, om den skal oprettes med en starttekst.
- Noten ligger fra start i sektionen "Om mig" og kan flyttes. Den rettes, synkroniseres og låses som alle andre noter og er også en md-fil i mappen.
- Noten kendes på sin titel. Er der ingen note med titlen, gælder kun de faste regler. Er der flere, bruges ingen af dem, og AI'en får besked om det.

**2. Det faste: hvordan 9Notes virker.** Den del skriver 9Notes selv.
- **I mappen:** `CLAUDE.md` og `AGENTS.md` øverst med samme tekst: hvad mapperne betyder, hvordan titler, links og opgaver skrives, og hvor brugerens regler ligger. Filerne indeholder ingen noter. De vises ikke i 9Notes.
- **I broen:** den nuværende faste tekst bliver, og et nyt værktøj, `vis_vejledning`, giver brugerens regler. Den faste tekst siger, at det skal kaldes, før der skrives i noter første gang i en samtale.

### Starttekst i noten
```
# Vejledning til AI
Ret frit i reglerne. De gælder for Claude og andre AI-værktøjer.

## Det må du uden at spørge
- Læse og søge i alle noter, når en opgave kræver det.
- Oprette og rette noter i sektionen "Om mig", når du lærer noget varigt om mig.

## Spørg først
- Før du retter, flytter eller sletter noter i andre sektioner, medmindre jeg har bedt om det.
- Før du retter i denne vejledning.

## Sådan skriver du
- Søg først. Skriv videre i den note, der passer, i stedet for at lave en ny.
- Ét emne pr. note og en titel, der siger, hvad den handler om.
- Link til andre noter med [[Titel]], når det hjælper.
- Ret det forældede i stedet for at skrive det dobbelt. Skriv rigtige datoer, ikke "i går".

## Gem aldrig
- Adgangskoder, koder, kontonumre, CPR- eller pasnumre, helbredsoplysninger eller andet følsomt.
```

### Filerne i mappen
- Når mappen er forbundet, har vinduet "Mappe på computeren" et afkrydsningsfelt: "Vejledning til AI (CLAUDE.md og AGENTS.md)". Det er slået fra, til brugeren vælger det.
- 9Notes ejer kun sin egen blok i filen, mellem to mærker. Findes filen i forvejen, bliver alt uden for blokken stående tegn for tegn, og 9Notes spørger, før blokken indsættes.
- Er blokken rettet udefra, skriver 9Notes ikke over den, men viser det i vinduet.
- Slås det fra, fjernes blokken. En fil, som 9Notes selv har lavet, og hvor der ikke står andet, slettes.
- Er sektionen med noten holdt ude af mappen, siger filen, at brugerens regler ikke er tilgængelige der.

## Sikkerhed
- Teksten i noter er stadig indhold og ikke ordrer. Undtagelsen er noten "Vejledning til AI".
- Broen afviser rettelser i den note, medmindre kaldet udtrykkeligt siger, at brugeren har bedt om det (`vejledning_aftalt`). Det samme gælder at flytte, arkivere eller slette den og at give en anden note dens titel. Kopien i papirkurven før dagens første rettelse gælder også her.
- Regler er en aftale og ikke en lås: et AI-værktøj med adgang til mappen kan teknisk set rette alt i den. Det skal stå i vinduet.

## Det er ikke med
- **Ingen indeksnote.** Søgning, `vis_noter`, `vis_links` og mappens egne navne giver det samme og bliver ikke forældet.
- **Ingen flytning fra Obsidian.** Indtil trin 5 bor viden om brugeren det samme sted som nu, og den kopieres ikke. Andre vejledninger på computeren ændres ikke før trin 5.
- **Ingen ny opdeling af noterne.** Brugeren finder selv en struktur.

**Data:** Datamodellen ændres ikke. Ingen eksisterende noter ændres.

## Udrulning
Én version af appen og én opdatering af serveren. Hver kræver brugerens ja. Mappedelen prøves i en testmappe med opdigtede noter.

## Særligt at holde øje med
- `CLAUDE.md` eller `AGENTS.md` findes i forvejen, er skrivebeskyttet eller er et symlink.
- Noten har et andet navn, ligger i papirkurven eller er arkiveret.
- Noterne er låst, og broen har ingen nøgle: `vis_vejledning` siger det tydeligt.
- Appens sprog skiftes: både den danske og den engelske titel kendes.
