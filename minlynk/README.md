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
