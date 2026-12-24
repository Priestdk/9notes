# Links, søgning og graf (trin 3) – design

Status: godkendt 23.12.2026 med tre rettelser: en linkknap i formateringslinjen, ⌘F bliver i den åbne note, og Claudes viden får sin egen sektion i stedet for et mærke.

## Hvorfor
9Notes skal erstatte Obsidian som second brain. Derfor skal noter kunne pege på hinanden, alt skal kunne findes med det samme, og sammenhængen skal kunne ses. Samtidig skal brugerens egne noter være lette at finde, selv om Claude gemmer meget viden.

Dette er trin 3 af de fem trin i `2026-12-21-md-filer-design.md`.

## Mål
- `[[Titel]]` i en note er et link til den note, både på computer og mobil og i md-filerne.
- Nederst i en note står, hvilke andre noter der linker til den.
- Ét søgefelt finder noter og opgaver, mens man skriver.
- En graf viser noterne og deres links og kan bruges til at gå på opdagelse i.
- Links skrevet i Obsidian eller af Claude virker uden at blive skrevet om.

## Ikke-mål
- Tags, indlejrede noter (`![[…]]`) og links til en bestemt overskrift. `[[Titel#Overskrift]]` åbner noten øverst.
- Links i opgaver.
- Forslag til noter, der nævner en titel uden at linke til den.
- Søgning efter betydning (AI) og søgning i papirkurven.
- Gemte grafer og indstillinger for kræfter og afstande.

## Anti-mål (dette ville være en fiasko, selv om det virker)
- En eksisterende note ændres, bare fordi den bliver vist, søgt i eller tegnet.
- Søgeord eller links sendes ud af enheden.
- Det bliver langsommere at skrive i en note.
- Claudes viden fylder så meget i søgning og graf, at egne noter forsvinder.

## Fremgangsmåde
1. **Links er almindelig tekst, og appen finder dem, når noten vises (valgt).** Det er sådan, webadresser virker i dag. Datamodel, md-filer, synkronisering og bro er uændrede, og `[[links]]`, der allerede står i noter, virker med det samme. Ulempe: får en note ny titel, skal linkene til den rettes (se nedenfor).
2. **Links gemmes med notens id.** Så gør en ny titel ingen skade, men filerne kan ikke læses af Obsidian og andre programmer, og notens format skulle ændres. Fravalgt.
3. **Et færdigt bibliotek til graf og søgning.** Mindre arbejde, men appen har ingen biblioteker i dag, og det ville være fremmed kode med adgang til låste noter. Fravalgt.

## Design 3a: Links og "Nævnt i"

### Skriv et link
Skriver man `[[`, åbner en lille liste ved markøren med de senest rettede noter. Den bliver kortere, mens man skriver.
```
Husk at pakke efter [[pak
                   ┌───────────────────────────┐
                   │ Pakkeliste          Ferie │
                   │ Pakkeleg              Jul │
                   │ + Opret "pak"             │
                   └───────────────────────────┘
```
Formateringslinjen får en linkknap ved siden af fed og kursiv. Den åbner den samme liste. Er der markeret tekst, søges der efter den, og linket erstatter markeringen: `[[Titel|den markerede tekst]]`, eller bare `[[Titel]]`, når de er ens.

Piletaster og Enter, klik eller tryk vælger. Esc lukker listen. "Opret" laver noten og bliver i den, man skriver i.

### Vis og følg et link
- Linket står i linkfarven, og de firkantede parenteser er svage. `[[Titel|anden tekst]]` virker også.
- Klik og tryk virker som på webadresser i dag. Tilbage-knappen fører tilbage til noten, man kom fra.
- Findes noten ikke, er linket dæmpet. Et klik spørger, om den skal oprettes.
- Store og små bogstaver er ens, og tegn, som filnavne ikke tåler, er ligegyldige. På computeren virker også filens navn, hvis det er anderledes end titlen.
- Har flere noter samme titel, viser et klik dem, så man kan vælge.
- Er noten arkiveret, åbnes den fra arkivet.

### Ny titel
Får en note ny titel, og er der links til den, spørger 9Notes, når man forlader den:
```
3 noter linker til "Pakkeliste".
Skal linkene rettes til "Pakkeliste til fjeldet"?
                              [Nej]  [Ret links]
```
Der bliver aldrig ændret i andre noter uden et ja. Kun selve linkene ændres.

### Nævnt i
Under notens tekst, og kun når der er noget at vise:
```
Nævnt i 2 noter
  Fjeldtur 2027      … efter [[Pakkeliste]] og kort …
  Jul                … se også [[Pakkeliste]] …
```
Den hører ikke til notens tekst og kommer ikke med i md-filen.

## Design 3b: Søgning
En lup i menuens bjælke, til venstre for ⋯, åbner søgevinduet. ⌘K og ⇧⌘F (Ctrl på Windows) åbner det alle steder fra. ⌘F er stadig browserens egen søgning i det, der er åbent. På mobil sidder luppen samme sted.
```
┌ Søg ─────────────────────────────┐
│ pas ferie                      × │
├──────────────────────────────────┤
│ NOTER                            │
│ Pakkeliste                 Ferie │
│   … pas, billetter og …          │
│ Rejser 2025       Ferie · Arkiv  │
│ OPGAVER                          │
│ ○ Forny pas            Opgaver   │
└──────────────────────────────────┘
```
- Alle ord skal findes. Dele af ord tæller med, og store og små bogstaver er ens.
- Titler kommer før tekst og derefter de senest rettede. Arkiverede noter kommer sidst og er mærket.
- Færdige opgaver kommer efter de åbne.
- Vælger man en note, åbner den ved det første sted, ordet står.
- Alt foregår på enheden og virker uden net. Søgeord gemmes ikke.

## Design 3c: Graf
En knap i menuens bjælke, mellem luppen og ⋯, åbner grafen i hele vinduet. En lille knap ved "Nævnt i" åbner den fra noten, også på mobil.
- Hver note er en prik. Flere links til noten giver en større prik. Farven følger sektionen.
- Klik eller tryk fremhæver noten og dens naboer og viser titlen. Endnu et klik åbner den.
- Man kan zoome, trække i billedet og trække i en prik.
- **Hele nettet** eller **Kun om denne note** (naboer i ét eller to led). Åbnes grafen fra en note, vises kun dens egne naboer først.
- Sektioner kan slås til og fra. Noter uden links kan skjules og er skjult fra start. Arkiverede noter er ikke med.
- Titler vises, når der er plads. Har enheden slået "reducer bevægelse" til, tegnes grafen uden animation.
- Grafen er til at se på. Listen under "Nævnt i" giver den samme viden til den, der bruger skærmlæser.

### Grafen ved siden af noten (godkendt 24.12.2026)
- På computeren åbner grafknappen grafen til højre for noten. Et klik mere eller krydset lukker den. Knappen ved "Nævnt i" åbner den samme.
- Grafen følger den åbne note, også når der kommer nye links, mens man skriver. Ét klik på en prik åbner noten, og grafen bliver stående.
- Under "Alle noter" har den åbne note en ring, og billedet står stille, når man skifter note.
- Bredden ændres ved at trække i stregen eller med piletasterne. Grafen er mindst 360 px og noten mindst 480 px bred.
- En knap skifter mellem hele vinduet og ved siden af noten.
- Om grafen er åben, og hvor bred den er, huskes på enheden. Noterne ændres ikke.
- Uden plads, på mobil og i andre visninger end noter er den skjult. Så åbner knappen grafen i hele vinduet.

### Visning (godkendt 24.12.2026)
- Knappen "Visning" åbner en lille menu og erstatter "To led" og "Uden links". Menuen bliver åben, mens man prøver sig frem, og lukker på Escape eller ved klik udenfor.
- **Dybde** er en skyder fra 1 til 5 og starter på 1. Den tæller links i begge retninger og vises kun under "Om denne note".
- **Pile** er slået til fra start. Pilen peger på den note, linket fører til. Linker to noter til hinanden, er der pil i begge ender. Langt ude skjules pilene.
- **Noter, der mangler** er slået fra. Links til noter, der ikke findes, vises som en stiplet grå prik, én pr. titel. Åbner man den, spørger appen, om noten skal oprettes. Arkiverede noter mangler ikke.
- **Noter uden links** er slået fra og vises kun under "Alle noter".
- Valgene huskes på enheden. Noterne ændres ikke.
- Fravalgt: ind- og udgående links hver for sig, links mellem naboer, nulstil, tags, vedhæftninger, grupper, søgefelt, kræfter og størrelser.

## Egne noter og Claudes viden
Det, Claude lærer om brugeren, ligger i sin egen sektion, "Om mig". Navnet er det samme som mappen i Obsidian, så de passer sammen, når noterne flyttes i trin 5. Brugeren finder selv en endelig struktur senere.
- Søgningen viser sektionen ud for hver note, og grafen kan slå sektionen fra.
- `opret_note` i broen får et valgfrit felt, `sektion`, og vejledningen siger, at viden om brugeren hører til i "Om mig".
- Indtil trin 5 er Obsidian-mappen stadig det sted, den viden bor. Den kopieres ikke, så der ikke er to udgaver.

**Data:** Datamodellen ændres ikke.

## Claude
Broen får værktøjet `vis_links(id)`, som viser, hvilke noter en note linker til, og hvilke der linker til den. Retter Claude en titel med `ret_note`, fortæller svaret, hvor mange noter der linker til den gamle, så Claude kan spørge, om de skal rettes.

## Teknik
- `net.js` (ny): finder `[[links]]`, slår titler op og holder styr på, hvem der peger på hvem. Rene funktioner med test. Kopieres til `functions` som `md.js`.
- `soeg.js` (ny): søgning og rækkefølge. Rene funktioner med test.
- `graf.js` (ny): placering og tegning på canvas. Placeringen er en ren funktion med test.
- Oversigten over links laves i hukommelsen ved start og opdateres for den note, der bliver ændret. Den gemmes ikke.
- Krav til fart med 2.000 opdigtede noter: søgeresultater inden for 50 ms på computeren og 150 ms på mobilen, og grafen skal kunne trækkes uden at hakke.
- Alle tekster på dansk og engelsk. Brugerfladen følger The Nine Design, som opdateres med hver del.

## Udrulning
Tre versioner, som hver kan bruges for sig: **3a** links og "Nævnt i", **3b** søgning, **3c** graf. Broen opdateres sammen med 3a. Hver version og serveropdatering kræver brugerens ja. Alt prøves med opdigtede noter i browseren på computer- og mobilstørrelse først.

## Særligt at holde øje med
- Markøren må ikke hoppe, når et link får farve, mens man skriver.
- `[[` uden slutning, tomt `[[]]` og links inde i fed tekst, tabeller og lister.
- En titel, der ændres frem og tilbage, må kun give ét spørgsmål og kun, når den endelige titel er en anden.
- Titlen rettes på en anden enhed eller af Claude: 9Notes spørger ikke, og linket vises som dæmpet, til det rettes.
- En note, der linker til sig selv, tæller ikke som "Nævnt i".

## Overladt til den, der bygger
- Præcis ordlyd, ikoner og afstande inden for The Nine Design.
- Hvordan prikkerne fordeles i grafen, og hvor mange resultater søgningen viser ad gangen.
