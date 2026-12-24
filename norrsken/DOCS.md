# Norrsken IPTV

## Adresser

- **Tv-appen:** http://192.168.85.51:8787/
- **Inställningar (mobilen):** http://192.168.85.51:8787/setup

Adresserna gäller så länge Home Assistant har IP-adressen 192.168.85.51. Ge den gärna en fast adress i routern.

## Kom igång

1. Öppna inställningarna i mobilen och fyll i uppgifterna från din IPTV-leverantör (Xtream Codes eller M3U-länk). Tryck *Testa anslutningen* och sedan *Spara och hämta utbudet*.
2. Bocka ur kategorier du inte vill se och lägg upp profiler. Profilbilden väljer du i appen, med pennan vid profilen på första sidan: 300 figurer, djur, hjältar och robotar, eller en egen emoji.
3. Lägg in tv-appens adress i Titan OS Partner Portal (DevView → Sandbox), para tv:n med koden i DevView-appen och starta Norrsken.

## Om något inte fungerar

- **Buffrar eller hackar:** välj *Uppspelning: Direkt från leverantören* i inställningarna. Byt format för live-tv till MPEG-TS om kanaler fortfarande hackar.
- **4K:** filmer i HEVC/H.264 spelas i full 4K utan konvertering. Bara format som tv:n inte kan visa konverteras, i 4K om inget annat väljs under *Bild som måste konverteras*.
- **Surroundljud:** Dolby Digital och Dolby Digital Plus spelas orört. DTS, DTS-HD MA och TrueHD packas om förlustfritt till FLAC med alla kanaler (upp till 7.1), som tv:n skickar som flerkanaligt PCM till soundbaren via eARC. Ändra under *Ljud i filmer och serier*.
- **Inget ljud i filmer:** välj *Alltid stereo (AAC)* under Avancerat.
- **Sidan öppnas inte:** kontrollera att tillägget kör och att du är på hemmanätverket.

Inställningar, listor och historik sparas i tilläggets data och följer med i Home Assistants säkerhetskopior.

## Lagring på nätverksdisk (t.ex. AirPort Extreme)

Pausbufferten för live-tv, matchinspelningar och nedladdade filmer sparas på en nätverksdisk eller en Time Capsule (se nedan), aldrig på Home Assistants egen disk.

1. Anslut disken i Home Assistant: **Inställningar → System → Lagring → Lägg till nätverkslagring**. Välj protokoll **SMB**, ange diskens adress (AirPort: routerns IP) och delningens namn, och välj användning **Media**. Ge den ett kort namn, t.ex. `airport`. Den dyker då upp som `/media/airport`.
2. Skriv samma namn under tilläggets **Konfiguration → storage_dir** (`airport`, eller hela sökvägen `/media/airport`) och starta om tillägget.
3. Under **Min sida → Nedladdningar** i Norrsken står det var filerna sparas och hur mycket som är ledigt. Går disken inte att skriva till (avstängd, inte monterad) används Time Capsule om den är inställd. Finns ingen av dem går det inte att ladda ner; inget sparas i Home Assistant i stället.

Obs: en gammal AirPort Extreme pratar äldre SMB-versioner. Om Home Assistant inte kan montera disken beror det oftast på det, inte på Norrsken.

## Nedladdningar

Tryck på **Ladda ner** på en film eller ett avsnitt (eller **Ladda ner säsongen**). Servern sparar filen som MP4 på lagringsdisken: bilden kopieras orörd, ljud som iPhone/tv:n inte kan spela (DTS, TrueHD) görs om till E-AC-3. Nedladdade titlar spelas från servern och använder inte leverantörens anslutning.

**Samma kanal på flera enheter:** öppnar du en kanal som redan visas på en annan enhet delar de på en ström, så det fungerar även när kontot bara tillåter en ström åt gången. Spelar tv:n kanalen direkt från leverantören byter den över till servern, vilket ger ett kort uppehåll i bilden. Stänger du på den ena enheten fortsätter den andra. Väljer någon en **annan** kanal eller en film tar den över, och de andra får veta det. En längre paus kan inte spelas in medan en annan enhet tittar på samma kanal – bilden står still, och **Spela** fortsätter live.

**Film och serier på iPhone/iPad** spelas i Norrskens egen spelare, som buffrar långt framåt. Vill du se på tv:n: tryck **Spela på tv** (AirPlay-knappen uppe till höger) – då byter filmen till Safaris spelare innan du väljer tv, så tv:n får bilden. Live-tv spelas i Safaris spelare från början och går via serverns minne (ungefär den senaste minuten) – **kanalen spelas inte in** och inget skrivs på Time Capsule. Trycker du **AirPlay** på live får tv:n samma live-ström. Pausar du längre än några sekunder börjar en pausinspelning, precis som på tv:n. En matchinspelning (Luleå) skickas till tv:n med hela inspelningen, så tv:ns egen fjärrkontroll kan pausa och spola ända till början. Vilken form tv:n klarar syns på testsidan `/airtest`, där det som spelas in just nu finns i tre former. Under **Min sida → Nedladdningar** kan du spela, spara filen på telefonen eller datorn, eller ta bort den.

**AirPlay på iMac**: i Safari finns samma AirPlay-knapp uppe till höger i spelaren. Nästa avsnitt och byte av kanal följer med till tv:n.

Leverantören ger bara en eller ett par anslutningar. Därför väntar en nedladdning tills ingen tittar, och den pausas (och börjar om från början) när du startar något annat eller en matchinspelning ska börja.

## Spela på Nest Hub eller Chromecast

Starta en film, ett avsnitt eller en kanal och tryck på cast-knappen uppe till höger i spelaren. Norrsken fortsätter på hubben från samma ställe, och en rad längst ner styr den (paus, 30 s bakåt/framåt, volym, stopp). Nästa avsnitt startar av sig självt.

Skärmen måste finnas i Home Assistant (integrationen Google Cast). Bilden görs om till 1024 × 576 för Nest Hub (skärmen är 1024 × 600); övriga enheter påverkas inte. Undertexter och tidigare program följer inte med. Hubben använder leverantörens anslutning som vilken enhet som helst: startar du något annat slutar den.

## PIN-kod för inställningarna

Sidan `/setup` innehåller ditt konto hos leverantören och kräver därför alltid en PIN-kod.

- Vid första starten skapas en sexsiffrig PIN-kod. Den står i tilläggets **Logg** (raden `PIN för /setup`).
- Vill du välja en egen: skriv den under tilläggets **Konfiguration → setup_pin** och starta om tillägget.
- Fem fel i rad ger en väntetid som fördubblas för varje nytt fel (upp till 15 minuter).

## Kryptering av leverantörens uppgifter

Lägg raden som visas under Leverantör på `/setup` (`norrsken_nyckel: …`) i Home Assistants `secrets.yaml` och starta om tillägget. Då sparas användarnamn och lösenord krypterade.

## Tv-guiden går fel i tid

Visar en match eller ett program fel klockslag (t.ex. en timme sent) är det oftast leverantörens guide som anger tiden fel, inte Norrsken. Sätt tilläggets `epg_offset` i minuter: `-60` flyttar alla guidetider en timme tidigare, `60` en timme senare. Efter omstart skriver loggen en rad `[tvguide] exempel: starttid "…" blir hh:mm svensk tid` som visar vad guiden faktiskt skickar. Gäller både XMLTV-guide och leverantörens egen guide. Ändras tiden vid nästa sommar-/vintertid, justera värdet då.

## Time Capsule / AirPort Extreme som lagring (paus, matchinspelningar och nedladdningar)

En Time Capsule pratar bara det gamla SMB1-protokollet. Home Assistants "Lägg till nätverkslagring" kan inte montera den, så använd i stället tilläggets egen anslutning:

1. Sätt `smb_share` till disken, t.ex. `//192.168.1.5/Data` (IP eller namn på Time Capsule, och diskens delningsnamn). Sätt `smb_user` och `smb_password` (lämna tomma om disken saknar lösenord). `smb_dir` är mappen på disken, standard `Norrsken`; Norrsken skapar den själv.
2. Starta om tillägget. Loggen skriver `[time capsule] ansluten`, eller varför det inte gick (fel lösenord, fel delningsnamn, disken svarar inte).

Så fungerar det: **ingenting av pausen eller matchinspelningen sparas någonsin på Home Assistants egen disk.** ffmpeg skriver i en liten buffert i minnet (`/dev/shm`), varje färdig del (4 sekunder) kopieras direkt till Time Capsule och lämnar bufferten; de senaste minuterna (upp till 150 MB) ligger kvar i minnet, så live, AirPlay och en kort paus aldrig väntar på Time Capsule. Spolar du längre tillbaka hämtas delarna därifrån en halv minut i taget. Allt tas bort efter 24 timmar, hårt, även på Time Capsule (varje timme städas det som ingen inspelning äger). En matchinspelning klarar en omstart eller uppdatering mitt i matchen: dess spellista ligger också på Time Capsule och hämtas tillbaka när tillägget startar, och inget raderas vid start. På startsidan (och på telefonen) finns **Avbryt inspelning** medan matchen spelas in.

- Svarar Time Capsule inte blir det ingen paus och ingen matchinspelning (ingenting sparas lokalt i stället). Sover disken väntar Norrsken en stund på att den vaknar (den svarar "delningen finns inte" första minuten) och frågar igen varje minut.
- Försvinner den mitt i en inspelning får den 2 minuter, sedan stannar inspelningen. En matchinspelning startar om i en ny del när den är tillbaka.
- Live på iPhone (som går via samma inspelning) väntar aldrig på Time Capsule och startar nära live. Svarar den inte fungerar live ändå: bara de senaste delarna i minnet, ingen paus bakåt.
- Är `storage_dir` (monterad disk) satt och fungerar, används den i stället.

Nedladdningar sparas också där, i mappen `Norrsken/downloads`: varje film i en egen mapp, i delar om 8 MB. Filmen passerar bara genom en liten buffert i minnet (runt 200 MB). Är Time Capsule långsammare än leverantören får leverantören vänta. Spelar eller sparar du en nedladdad film hämtas delarna tillbaka allt eftersom. Svarar Time Capsule inte spelas filmen från leverantören som vanligt.

## Inget på Home Assistants disk

Home Assistants disk är ofta en virtuell disk som växer när något skrivs men inte krymper när det tas bort. Därför går allt stort genom minnet:

- **Film som servern anpassar:** några minuter framåt och lite bakåt (högst omkring 300 MB, mindre om datorn har lite minne). Hoppar du längre än så börjar servern om där, vilket tar någon sekund.
- **Paus, matchinspelning och nedladdning:** genom minnet till Time Capsule eller nätverksdisken.
- Det enda som sparas i Home Assistant är inställningar, listor, historik och små lagmärken.

## Luleås matcher spelas alltid in

- Inspelningen startar när sändningen börjar (fem minuter innan), på kanalen med bäst bild: FHD före HD.
- Tittar någon på något annat när matchen börjar får inspelningen leverantörens anslutning först; spelaren byter då till matchen.
- Tittar du på matchkanalen tittar du via inspelningen: live och "från start" med samma enda anslutning.
- Avbryts inspelningen (leverantören tappar den) startar den om, och "från start" spelar alla delar i ordning.
- En omstart av tillägget (t.ex. en uppdatering mitt i matchen) tar inte bort inspelningen.
- Inspelningen sparas bara på Time Capsule (se ovan) och tas bort efter 24 timmar. Svarar Time Capsule inte blir det ingen inspelning, men du kan fortfarande titta live.

## Klubbmärken på matchkortet

Matchkortet visar lagens förkortningar (LHF, FBK …) i lagens färger. Vill du ha klubbmärken: lägg egna bildfiler i Home Assistants config-mapp under `norrsken/crests/`, döpta efter laget: `lulea.png`, `farjestad.png`, `hv71.png`, `skelleftea.png`, `frolunda.png`, `brynas.png`, `djurgarden.png`, `linkoping.png`, `malmo.png`, `rogle.png`, `timra.png`, `vaxjo.png`, `orebro.png`, `leksand.png`, `modo.png`, `aik.png`, `bjorkloven.png`, `tre-kronor.png` (även .svg, .webp, .jpg). Inga märken följer med Norrsken.


## Vad som spelas in

Bara det här spelas in av sig självt: **Luleå Hockeys matcher** (alltid) och, om du slår på det under *Inställningar → Paus*, **världscupen i längdskidor och skidskytte**. Skidorna bryter aldrig det någon tittar på; de spelas in när anslutningen är ledig. Att titta på en kanal spelar inte in den. En paus spelar in från att du pausar tills du går till live, och tas sedan bort.

## Favoritlag

Under **Favoritlag** väljer du ett eller flera lag: SHL-lagen, alla 20 lag i Premier League 2026/27 och Sveriges landslag var för sig – ishockey (Tre Kronor, Damkronorna, Juniorkronorna), fotboll (herr, dam, U21), handboll, bandy, innebandy, basket och curling (herr och dam). Lagens matcher de närmaste dagarna visas i raden **Dina lags matcher** på startsidan och under Live-tv – alla matcher tv-guiden har, oavsett liga eller cup (Premier League, FA-cupen, Ligacupen, Champions League …). Matcher utan tv-guide hos leverantören syns inte. När en match med ett favoritlag börjar säger Norrsken till av sig självt (**Titta** byter dit); mitt i en film blir det bara en kort rad.

## AirPlay-loggen

`/airlog` (samma PIN som inställningarna) visar vilka enheter som hämtar bild från Norrsken just nu. En tv som spelar via AirPlay hämtar bilden själv och syns då som en egen rad med ”Spelar nu”, antal hämtade bitar och eventuella fel. Samma sak skrivs i tilläggets logg (rader som börjar med `[airplay]`), så ett misslyckat försök går att läsa i efterhand.

## Matchsidan

Tryck på en match (kortet på startsidan, raden *Dina lags matcher* eller *Om matchen* på tv:n) så öppnas matchsidan: lagens färger möts snett över toppen med märkena och en klocka som räknar ner till start (eller visar LIVE och hur länge matchen pågått). Under den: kanal och tid, knapparna (*Från start*, *Live*, *Påminn mig*), om matchen spelas in automatiskt, tv-guidens text, vilka kanaler den sänds på (bäst bild först), *Följ ditt lag* (ett tryck gör laget till favorit eller tar bort det) och dina lags övriga matcher.

Matcher visas och spelas in på svensk kanal. Finns matchen bara hos en utländsk kanal än står det *Svensk kanal kommer*; TV4 Play lägger oftast ut sina matcher några timmar innan, och Norrsken läser in kanallistan varje timme.

## Klubbmärken

Under **Inställningar → Klubbmärken** (`/setup`, samma PIN) väljer du **Välj mapp** (hela mappen med märken, undermappar följer med) eller **Välj bilder** – laget känns igen på filnamnet (`lulea.png`, `Luleå Hockey.png`, `LHF.svg`, `Manchester United.png`). Ett enskilt lag: tryck på laget och välj en bild – från Bilder på iPhonen eller en fil på datorn. PNG, JPG, WebP eller SVG, högst 1 MB; bäst blir en kvadratisk PNG med genomskinlig bakgrund. Märket visas direkt på matchkorten och matchsidan. Tryck på laget igen för att byta eller ta bort bilden. Utan bild visas lagets förkortning i klubbfärgerna. Norrsken har inga märken med sig – de är klubbarnas egna.
