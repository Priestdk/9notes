# Fold opgavelister og sektioner i menuen

Godkendt 2026-12-11. En lille ændring.

## Hvorfor
I menuen skal man kunne se og afkrydse en listes åbne opgaver uden at åbne listen. Menuen skal ikke flyde over, så der er kun én udfoldet ad gangen.

## Hvad
- **Opgavelister, mobil og desktop:** Hver liste i menuen får en pil foran navnet. Pilen folder listens åbne opgaver ud under navnet, rykket ind. Et tryk på navnet åbner listen som før. Kun én liste er foldet ud ad gangen, og de starter foldet sammen.
- **Udfoldet liste:** Hver opgave har et afkrydsningsfelt. Krydses den af, bliver den færdig og forsvinder. Færdige opgaver og opgaver, der venter på en påmindelse, vises ikke. Et tryk på teksten åbner listen (vores valg).
- **Klokken (tilføjet 27.12.2026):** Hver udfoldet opgave har klokken yderst til højre, også uden hover. Den åbner samme vælger som på opgavelisten, og man bliver på siden. Får opgaven en påmindelse, forsvinder den fra menuen, til tiden er inde.
- **Sektioner i menuen på mobil:** Kun én er åben ad gangen. Folder man en ud, folder de andre sammen. "Fastgjort" og "Uden sektion" tæller med.
- **Sektioner på desktop:** Uændret. Flere kan være åbne.
- En liste og en sektion kan være åbne samtidig.

## Ikke-mål
- Skærmen med alle noter og siden med en opgaveliste ændres ikke.
- Datamodellen ændres ikke. Hvad der er foldet ud, huskes kun på enheden (localStorage).

## Tilgange
Der var én oplagt vej: byg videre på sektionernes pil og fold-tilstand. Et separat panel eller en ny skærm ville gå imod ønsket om at se opgaverne under overskriften.

## Til den, der bygger
- Den åbne liste gemmes som én id i localStorage (`openTaskList`).
- Træk og slip af lister må ikke regne den udfoldede opgaveliste med som nabo.
