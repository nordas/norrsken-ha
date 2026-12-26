# Min Lynk (Home Assistant-tillägg)
1. Lägg till kodförrådet https://github.com/nordas/norrsken-ha i Home Assistant.
2. Sök efter uppdateringar i appbutiken och installera "Min Lynk".
3. Ange `app_key` (minst 10 tecken) under Konfiguration och starta.
4. Öppna http://homeassistant.local:8420 och logga in under "Inloggning".

- Inofficiell. Officiella appen kan loggas ut när denna används.
- Exponera inte porten mot internet. Inloggningsnycklar sparas i tilläggets /data (ingår i HA-backup).
- Sökfältet i kartan skickar det du skriver och bilens position, avrundad till cirka en kilometer, till Photon (Komoot). Hittas inget frågas även Overpass och Nominatim. Ruttplaneringen skickar start, stopp och mål till OSRM och punkter längs vägen till Overpass, med Photon i reserv. Laddarsökningen skickar positionen avrundad till cirka en kilometer.
- Kartan hämtas från OpenFreeMap, satellitbilder från Esri och terräng från OpenTopoMap. Tjänsterna ser vilket område kartan visar. Utforska skickar kartans mittpunkt, avrundad till cirka en kilometer, till Overpass.
- Knapparna för vägbeskrivning och laddare i Google Maps öppnar Google Maps med positionen.
- Rådata döljer position, VIN m.m. Felkoder finns inte i integrationens kod.
- `lynk/` kommer från b12e/ha_lynkco_2025 (MIT, se lynk/LICENSE).

## Home Assistant (från 0.6.0)
- Varje avläsning skapar `sensor.min_lynk_batteri`, `_elrackvidd`, `_laddstatus`, `_laddeffekt`, `_bensin`, `_bensinrackvidd`, `_matarstallning`, `_kupetemperatur`, `_klimat`, `_position` `_elforbrukning`, `_bensinforbrukning`, och när den äldre tjänsten svarar `_utetemperatur`, `_12v`, `_service_km`, `_service_dagar` och `_dack_…`, samt `binary_sensor.min_lynk_las` och `_oppet`. Attributet `avlast` visar när bilen lästes av.
- Notiser, avläsning i bakgrunden, laddpåminnelse och utetemperatur ställs in under Profil. Från början läses bilen av var 15:e minut utan att ta sessionen: Lynk & Co tillåter en inloggning per konto, så avläsningen pausas när den officiella appen används. Med ”Alltid” tas sessionen tillbaka, och då loggas den officiella appen ut.
- Automatisk förvärmning börjar 10 min före avresa vid minst 5 °C, 15 vid 0, 20 vid −10, 25 vid −18 och 30 min vid kallare.
- `charge.py`: laddstopp och laddgräns. Lyder bilen inte det vanliga stoppet läggs en engångstid långt fram i bilens laddschema, och utfallet kontrolleras mot bilen och husets elmätare. Spärren tas bort när kabeln dras ur eller med Starta laddning. Ej provat på en riktig bil.
- `diagnos.py`: sammanfattar filerna från Lynks dataportal (batterihälsa, livstidssiffror, felkoder, mjukvarubyten). Själva filerna sparas inte.
- `follow_heat` tittar på värmen var fjärde minut fram till avresan. Stänger bilen av i förtid startas värmen en gång till. 2026-12-24 slutade den inom 14 minuter efter en schemalagd start utan att appen märkte det.
- Klimat har två knappar: Värm nu och Välj tid. Välj tid lägger en vanlig tid i `jobs.json` med `lead: auto` och `std: true`. Det ovanliga ligger under Fler inställningar (`p_heat`).
- Valen på Klimat (säten, ratt, rutor) sparas i `standard.json`. Batterivärmen är borttagen ur appen från 0.10.0: en 01 från 2022 tar inte emot den.
- `live.py`: laddning och värme följs på låsskärmen genom Home Assistants app (`live_update`, iPhone med iOS 17.2 eller Android). Kräver Home Assistant 2026.7 och att en telefon är vald vid Notiser till. Rutan tas bort efter 45 min utan ny avläsning.
- Mobilen som nyckel: `script.min_lynk_las_upp` lyder bara det konto som slog på nyckeln inne i Home Assistant. `script.min_lynk_ga` låser när dörrarna är stängda.
- Resans kostnad (`monitor.cost`) räknas från läget strax före resan, med 16 kWh ur uttaget för en full laddning. Priserna sparas med resan.
- 12 V: bilen lämnar bara spänningen. Varje avläsning sparas i `volt.json` (`volt.py`), fylls en gång från HA-historiken och ger larm under 12,2 V.
- Medan bilen laddar hemma visas effekt, spänning och ström från husets elmätare (`battery.live`), för 01 från 2022 lämnar ingen effekt.
- Elmätaren anges som prefix: `sensor.apparat_bil` läser `_effekt`, `_energi_manad` och `_kostnad_manad`.
- Styr bilen från en automation:
```yaml
rest_command:
  lynk_varm:
    url: http://homeassistant.local:8420/api/start
    method: post
    headers: {X-App-Key: !secret minlynk_key}
    content_type: application/json
    payload: '{"temp": 21}'
```

## Fristående, utan Home Assistant
Appen är en vanlig webbsida på port 8420 och kan köras på valfri dator hemma:
```sh
cd minlynk
APP_KEY=din-egen-kod docker compose up -d --build     # med Docker
# eller utan Docker (Python 3.11+):
pip install -r requirements.txt && APP_KEY=din-egen-kod DATA_DIR=./data python app.py
```
Öppna http://datorns-adress:8420. Uppdatera med `git pull` och samma kommando igen. Vill du ha notiser och entiteter i Home Assistant även då: sätt `HA_URL` (t.ex. `http://homeassistant.local:8123`) och `HA_TOKEN` (långlivad åtkomsttoken).
Kör inte tillägget och den fristående appen samtidigt med samma Lynk-konto, de loggar ut varandra.

## Knappar i Home Assistant (från 0.7.3)
Slå på "Visa knapparna" under Profil. Då skapas `script.min_lynk_las_av`, `_las`, `_varm`, `_varm_stopp` och `_blinka`. Alla konton i Home Assistant kan köra dem. Lås upp och motorstart ingår därför inte. `script.min_lynk_varm` tar fältet `temperatur` (15 till 28, annars 21). Fel blir en notis.

## Öppna inne i Home Assistant (från 0.6.1)
Slå på "Visa i sidofältet" på appens sida i Home Assistant. En knapp på en instrumentpanel kan öppna appen med `navigation_path: /app/0bca20ea_minlynk`. En inloggad administratör slipper appkoden där. Andra konton, till exempel för en väggskärm, och den direkta adressen kräver den, eftersom appen kan låsa upp bilen.

## Lynks två tjänster
- Den nya tjänsten (`lynk/api.py`) ger batteri, bränsle, klimat, dörrar, lås och position.
- Den äldre (`lynk/legacy.py`) byggdes för 01 före 2025 och ger däcktryck, 12 V, service, vätskor, lampor och utetemperatur, samt motorstart. Samma inloggning används. Svarar den inte visas orsaken under Bil, Allt bilen lämnar, och den provas igen efter en timme. Resten av appen påverkas inte.
- Startar inte värmen på första försöket görs det andra via den äldre tjänsten.
- "Allt bilen lämnar" visar även fält som saknar beskrivning i `inventory.py`.
- Resmål till bilen, schema med batterivärme och laddschema använder kommandon ur https://github.com/b12e/ha_lynkco_2025/issues/16. De är obekräftade på 01 före 2025. En ägare av en 01 uppger att resmålet inte kom fram.
- Bekräftat av ägare på 01 före 2025: lås, blinka, tuta och förvärmning. Övriga reglage är obekräftade.

## Mjukvara
Bilens version visas under Bil när bilen rapporterar den, och varje byte sparas med datum. Lynks tjänst har inget kommando för att starta en uppdatering av bilen. Själva appen kan uppdateras under Profil när den körs som tillägg.

## Utveckling
`pip install aiohttp pkce tzdata pytest`, kör `pytest` i `dev/test-minlynk`. `python dev/test-minlynk/fake.py` startar appen med en simulerad bil på port 8420 (appkod `testkod1234`).

## Priser och batterihälsa
- Bensinpriset är en uppskattning. Appen hämtar listpriset för företagskort hos Circle K och Preem högst var tredje timme (`prices.py`) och justerar för hur kedjan brukar ligga (Konkurrensverket, rapport 2024:6). Ingen öppen källa har det verkliga priset på varje mack i Sverige.
- Elpriset hemma läses ur `sensor.elpris_totalt`. Välj en annan sensor under Profil, Avläsning.
- Gratis och pris på laddare kommer från fälten `fee` och `charge` i OpenStreetMap och saknas på många ställen.
- Laddare utan pris i kartan får operatörens vanliga pris när det är känt (`CHARGERS` i `prices.py`, Recharge, E.ON och Allego). Du kan skriva in priset själv på laddarens kort, och det går alltid före. Ingen öppen källa har pris per laddare i Sverige; NOBIL saknar prisfält.
- Batterihälsan räknas ur hemmaladdningar på minst 40 procentenheter (`battery.py`): effekten på den fas som bilen laddar på jämförs med `sensor.min_lynk_batteri`. Antar 14,1 kWh som ny och 88 % verkningsgrad, så värdet är osäkert med ungefär 7 procentenheter.
