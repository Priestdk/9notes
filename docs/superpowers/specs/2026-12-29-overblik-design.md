# Overblik: dagens briefing som startside

Godkendt 29.12.2026. Skitsen hedder "Kontrolrummet": kort i et gitter.

## Hvad

- Noten med titlen "Briefing" vises som en side med kort. Den skrives af en AI hver morgen, men er en
  almindelig note. Findes den ikke (eller ligger den i arkivet eller papirkurven), er der intet Overblik.
  Er der flere, bruges den nyeste.
- Hver overskrift bliver et kort. Det første er størst. Korte afsnit får et smalt kort, lange et bredt.
  Tomme afsnit udelades. "Virker ikke" står øverst med rødt.
- Øverst står det fremhævede i notens første afsnit (datoen) stort og resten ("opdateret kl. …") lille.
  Er datoen ikke dagens, står der "Ikke fra i dag".
- Linjer som "Ons 6/5 kl. 12: frokost" deles i tid og tekst.
- På mobil står kortene under hinanden. Siden følger temaet.

## Sådan virker det

- Punktet Overblik står øverst i menuen.
- Siden åbner af sig selv første gang, man kommer til 9Notes efter en ny briefing: ved start, eller når
  man har været væk i mindst 30 minutter. Kommer briefingen først med synkroniseringen, åbner siden
  inden for et minut, men kun hvis man ikke har rørt appen imens. Ellers starter appen, hvor man slap.
- Et `[[link]]` åbner noten. Et tryk andre steder på kortet åbner briefingen. Tilbage fører til Overblik.
- Siden læser kun: ingen noter, felter eller data ændres. Enheden husker et lille tal for den briefing,
  der sidst er vist (`overblikSet` i localStorage), aldrig indholdet.

## Valgt fra

- Et særligt felt eller format til briefingen: en almindelig note kan læses og rettes alle steder.
- Åbning ved hver start: det afbryder, når man er midt i en note.
