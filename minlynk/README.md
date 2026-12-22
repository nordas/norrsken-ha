# Min Lynk (Home Assistant-tillägg)
1. Lägg till kodförrådet https://github.com/nordas/norrsken-ha i Home Assistant.
2. Sök efter uppdateringar i appbutiken och installera "Min Lynk".
3. Ange `app_key` (minst 10 tecken) under Konfiguration och starta.
4. Öppna http://homeassistant.local:8420 och logga in under "Inloggning".

- Inofficiell. Officiella appen kan loggas ut när denna används.
- Exponera inte porten mot internet. Inloggningsnycklar sparas i tilläggets /data (ingår i HA-backup).
- Ruttplaneringen skickar position och mål till Nominatim, OSRM och Overpass (OpenStreetMap).
- Rådata döljer position, VIN m.m. Felkoder finns inte i integrationens kod.
- `lynk/` kommer från b12e/ha_lynkco_2025 (MIT, se lynk/LICENSE).

## Home Assistant (från 0.6.0)
- Varje avläsning skapar `sensor.min_lynk_batteri`, `_elrackvidd`, `_laddstatus`, `_laddeffekt`, `_bensin`, `_bensinrackvidd`, `_matarstallning`, `_kupetemperatur`, `_klimat`, `_position` samt `binary_sensor.min_lynk_las` och `_oppet`. Attributet `avlast` visar när bilen lästes av.
- Notiser, avläsning i bakgrunden, laddpåminnelse och utetemperatur ställs in under Profil. Avläsning i bakgrunden är av från början: Lynk & Co tillåter en inloggning per konto, så den officiella appen loggas ut. Bjud in ett andra konto (Extra förare) för att använda båda.
- Automatisk förvärmning börjar 10 min före avresa vid minst 5 °C, 15 vid 0, 20 vid −10, 25 vid −18 och 30 min vid kallare.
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

## Utveckling
`pip install aiohttp pkce tzdata pytest`, kör `pytest` i `dev/test-minlynk`. `python dev/test-minlynk/fake.py` startar appen med en simulerad bil på port 8420 (appkod `testkod1234`).
