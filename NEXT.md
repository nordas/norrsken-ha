# Norrsken – överlämning (1.24.2, 26 dec 2026)

## Nytt i 1.24.2: jämnare matcher, snabbare filmstart, spelhastighet
- **Matchinspelningen hackade 22 gånger på en match (Chrome på Mac, logg 26 dec):** spelaren låg i inspelningens slut med 0,1 s buffert och fortsatte så fort en bit kommit. `keepMargin` i `player.js`: 4 % långsammare när det är under 10 s kvar, och efter ett stopp väntar den tills 9 s finns (högst 15 s). Loggen skriver nu "matchinspelningen" som källa (stod felaktigt "hls direkt").
- **Filmstart (9,4 s i loggen 25 dec, varav ca 4 s var att läsa filen):** `ffmpeg.js` sparar vad filer innehåller i `DATA_DIR/probes.json` i 14 dagar, nyckeln är en hash. Glöms när filen inte går att spela.
- **`playerplus.js`:** spelhastighet och bild i bild under Inställningar/Mer i spelaren, låsskärm och medietangenter (Media Session). Bild i bild och låsskärm är inte provade på riktig iPhone.
- **Inställningspanelen på iPhone** hamnade för högt med den andra panelen synlig under: `scrollIntoView` flyttade hela spelaren. Nu rullas bara listan (`paintTracks`).
- Kvar mot Netflix: förhandsbilder när man spolar, intron som hittas automatiskt (nu lärs de in när någon spolar förbi), nedladdning till telefonen, starttider under 2 s.
- 1.25.0 finns opushad på Oskars iMac (gren dev-hubb-lage) och ändrar också player.js och server.js.

## Nytt i 1.24.1: UHD-kanaler som inte startade, och trailern i strömsparläge
- **Live via servern:** ffmpeg fick bara läsa 3 MB (non-ring: 5 MB) innan den måste känna till bilden. UHD skickar det på under en sekund, ofta utan nyckelbild, och då gav den upp utan en enda bit, om och om igen. Nu styr tiden (2 s, efter ett misslyckat försök 6 s), inte storleken. Test i `recording.test.js`.
- **Live på iPhone gav aldrig bild (TV4 UHD, logg 25 dec):** servern hade första biten efter 1,9 s, men Safaris egen spelare visade inget på 16 s och gav inget fel. Orsaken i Safari är okänd. `relayWatch` i `player.js` knuffar efter 1,5 s, byter till hls.js på samma ström efter 3 s (ingen ny anslutning) och tar kanalen direkt om det inte heller hjälper. Kanalen minns valet (`iosMse`). `NS.diag` skriver spelarens läge.
- Kortare väntan mellan försöken (`RING_WAIT`), och kanaler vars ljud inte är AAC startar på första försöket från andra gången (`noAdts`).
- **Trailern:** iPhone i strömsparläge startar ingen video själv. Då visas YouTubes egen bild med startknapp på titelns sida (`refused/own` i `trailer.js`). Tv:n berörs inte. `NS.diag` loggar `trailer: …` när den nekas eller ger fel.

## Nytt i 1.24.0: spela på Nest Hub (Google Cast via Home Assistant)
- Knapp i spelaren (alla webbläsare) → `public/js/cast.js` → `/api/cast/play` → `lib/cast.js` → Home Assistants `media_player.play_media`. Kräver `homeassistant_api: true` (Supervisor-token).
- Skärmen hämtar `/hubb/<slumpnamn>/index.m3u8`: H.264 1024 × 576 (Nest Hub, skärmen är 1024 × 600) eller 1080p (Chromecast), AAC stereo, MPEG-TS-bitar (`ff.hubArgs`). HDR görs om till vanliga färger, sammanflätad bild rätas ut.
- Vanlig ström i övrigt: samma spärrar som `/api/stream`, `takeConnection`, och `ff.stopAll` avslutar den. `castTick` (5 s) sparar var man är, startar nästa avsnitt, startar om en tappad kanal (högst fem gånger) och släpper skärmen när något annat tar strömmen.
- Kanal vars match spelas in: hubben får inspelningen (ingen andra anslutning). Nedladdat spelas från disken.
- Går inte: undertexter och tidigare program på hubben.
- Otestat på riktig utrustning: hubben själv, och om Macens processor hinner göra om 1080p50 och 4K i realtid (loggraderna `[hubb]` och `[remux] hastighet`).

## Nytt i 1.23.0: filmer som inte startade, alla kanalkategorier, trailers och profilbilder
- **"Det går inte att spela upp" på alla filmer:** vid start kördes `ffmpeg -version` med 5 s gräns. Gick starten segt sparades "saknas" tills nästa omstart. `ff.has()` letar nu efter programmen utan att köra dem och sparar aldrig ett nej. Spelarens fel loggas (`FEL: …`).
- Leverantören nekar: konverteringen försöker upp till fyra gånger till (0,7–5 s emellan).
- **Snabbare start:** medan en titels sida är öppen läser servern filmen och börjar konvertera den om skärmen kräver det (`NS.warm/cool`, `/api/prepare?warm=1`, `session.warm`). Det använder leverantörens enda anslutning, så det görs aldrig när något annat kan använda den (`providerBusy`) och allt annat avbryter det, även medan filen läses (`cancelPrep` i `dlYield`, `ff.stopWarmProbe`). Slutar när sidan stängs eller efter 60 s. Tester: test/warm.test.js, mot en låtsasleverantör som räknar anslutningar.
- **Kanalkategorier:** `.m-chips` doldes även i den klassiska mobilvyn och tv-guiden, och Kanaler visade bara de kategorier vars kanaler skickats med (de sex första). Nu hämtas resten när man väljer dem, och "Alla kategorier" visar hela listan.
- **Trailers** (`trailer.js`, `/api/trailer`): YouTubes spelare i filmens och seriens bild och på startsidan (inte på telefonens startsida). TMDB först (kräver TMDB-nyckel i /setup), sedan leverantörens egen. Ljud från start där webbläsaren tillåter det, annars ett tryck. Aldrig i barnprofil. Följer inställningen för förhandsvisningar.
- 300 profilbilder (`dev/avatars/build.mjs`, `public/avatars`, licenser i LICENSE.txt), väljs med pennan på första sidan.
- Inställningar går att lämna och får plats på telefonen. Rader går att dra i sidled med mus.

## Nytt i 1.22.0: emoji som profilbild, AirPlay och layout
- Varje profil kan ha en emoji (`NS.pickEmoji`, `POST /api/profile/:id/emoji`, även i /setup). När man väljer profil glider bilden upp till sin plats på startsidan (`NS.enterProfile`, `NS.flyFrom`).
- AirPlay: nästa avsnitt, nytt ljudspår och kanalbyte under AirPlay stannar i Safaris egen spelare och får spellistan som tv:n klarar (`Player.airState/airPick/airList/tvUrl`). Förut föll de tillbaka till hls.js, som bara ger ljud på tv:n.
- iMac: spelaren har en AirPlay-knapp. Live på Macen går genom servern så länge AirPlay är på.
- Livelistan anger varje bits egen klockslag (ffmpeg `program_date_time`), så tiden glider inte.
- Layout: inget krockar på en liggande iPhone eller i iMac-spelaren, och flikraden visar profilbilden.
- Prestanda (Chromium, 4 gånger strypt processor, 12 000 filmer och 4 000 serier): sidbyten under 0,2 s och jämn rullning.
- AirPlay är bara provat med simulerade Safari-funktioner.

## Nytt i 1.21.0: samma kanal på flera enheter genom en ström
- Servern läser kanalen en gång (relät i minnet) och varje enhet är en tittare på den: `tsbuf.join/leave/sharedOn/renew`, id `<session>.<tittare>`. Sista tittaren som går avslutar strömmen.
- En enhet som spelar direkt från leverantören flyttar över när en annan öppnar kanalen (`/api/watching` svarar `share`, frågas var 2,5 s på konton med en ström). Varje sida har ett slumpat namn, `NS.dev`; sidor utan namn delar aldrig.
- En annan kanal tar fortfarande över för alla. En lång paus spelas inte in medan någon annan tittar på samma kanal.
- Provat i webbläsare mot en låtsasleverantör som bara släpper in en anslutning, inte mot den riktiga.

## Nytt i 1.20.0
- Mobil och iPad: knapparna i detalj-, match- och kanalvyerna har fått tillbaka sin stil (en återställningsregel i mobile.css vann över den sedan 1.17.0; den läggs nu in av mobile.js före filen).
- Tv: den valda raden och dess rubrik hamnar aldrig under sidhuvudet, i både gamla och nya webbläsare (`Stream.reveal`: mät skalan, anta den inte).
- iMac: den nya designen skalas upp på stora skärmar (`applyScale`, högst 1,5×).
- En annan enhet tar strömmen: spelaren säger det och stannar (`Player.recLost`), i stället för tusentals anrop. Servern minns varför en ström slutade (`tsbuf.taken`).
- Ingen flyttas från en film till en match som är slut, redan är inspelad eller inte kan spelas in (`dueAny`, `dueMatch` i server.js).
- Inställningar, Favoritlag och Nedladdningar i profilmenyn. App-ikon för hemskärmen (app.webmanifest).
- Inställningar och historik överlever strömavbrott: skrivs klart till disk före bytet och har en kopia (`.bak`, lib/store.js).
- Testerna i features.test.js går att köra när som helst på dygnet.

## Otestat på riktig utrustning
Philips-tv:n (Titan OS), AirPlay, riktig leverantör med en ström, H.264 i riktig Safari, ikonen på en riktig hemskärm.

## Buffring – vad mätningarna visat (loggraderna [remux] och [spelare …])
- Servern packar om 20–50× realtid (h264), 4K HEVC ~1,5–3×. Första bild 1–6 s.
- iPhone (hls.js via ManagedMediaSource) får 27–65 Mbit/s och buffrar bara vid start/spolning.
- Väntan = omstart av konvertering vid spolning (1.8.5: hopp inom konverterat område utan omstart) + leverantören svarar trögt (0,07–0,2×) efter stora hopp.
- Safari med inbyggd HLS-spelare blev sämre (backat i 1.8.4).
- AirPlay-knappen syntes inte i 1.8.5 (iPhone saknar elementhelskärm; hls.js rensar <source>). Knappen syns i 1.8.6 men gav bara ljud (hls.js/MMS). 1.8.7 byter till Safaris egna HLS-spelare vid AirPlay och tillbaka efteråt – otestat.
- HA hängde vid uppdatering till 1.8.5 (Supervisor/DNS-timeouts ~18:17). 1.8.5 ändrade bara frontend; tillägget låg på 6 % RAM efteråt → troligen lokalt bygge + omstart, inte en läcka.
- Otestat:, tv:n (Titan OS) efter 1.8.x, 4K på iMac efter "HEVC orört först" (1.8.1).

## Användarens krav
- Felfritt på tv:n (Philips, Titan OS = bara HTML5-appar). 4K och flerkanalsljud ska fungera. Mobil och iMac (5K) också.
- Alternativ som diskuterats: Android/Google TV-dosa med egen privat app (inbyggd spelare, inget omkodningssteg), "Spela i IINA" på Mac.
- Pusha till main först när användaren sagt ja. Svara kort på svenska. Granskning: se Oskars skill norrsken-forbattringsloop.

## Kvar från en äldre granskning (okt 2026, kan vara åtgärdat)
1. ~~Catch-up vid arkivslut~~ – klart i 1.8.6 (player.js cuEnded).
2. ~~Player.deactivate~~ – klart i 1.8.6.
3. Versionsval: reserv till item.id om item.vid inte startar; sortera versioner efter kvalitet i NS.bestVersion.
4. Läsbarhet tv: fokuserat avsnitt vit titel, flytta "Håll OK"-ledtråden, mörkare toning bakom liveinfo.
5. Mobil: täckande sidhuvud i kanaltablån, centrera play-ikon på avsnitt, säsongsväljaren under sidhuvudet.
6. Påminnelser: slå ihop lokal lista med serverns vid synk (main.js).
7. Håll OK: tåla fjärrkontroller som skickar upprepade tryck/släpp.
8. Småsaker: gräns 36 h i guiden (move), position i catch-up, "I går", sökrutans text, PIN-etikett i inställningarna.

## Kod
- Källa: norrsken/app (server.js, lib/, public/). Tester och mock-leverantör: dev/test (kopiera till app-mappen som test/, skapa testmedia med make-media.sh, kör `node --test test/*.test.js`). Kör dem i norrsken/app.
