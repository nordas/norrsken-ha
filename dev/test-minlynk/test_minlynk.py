import asyncio, re
from datetime import datetime, timedelta
from pathlib import Path
import aiohttp, pytest
from aiohttp.test_utils import TestClient, TestServer
import fake
import app as minlynk, ha as hass, monitor, scheduler, store
from scheduler import TZ, UTC, due

@pytest.fixture(autouse=True)
def data(tmp_path, monkeypatch):
    monkeypatch.setattr(store, "DATA", tmp_path)
    monkeypatch.setattr(scheduler, "VERIFY_WAIT", 0)
    monkeypatch.setattr(scheduler, "READBACK", (0, 0))

def with_app(test, old=False):
    """Kör testet mot appen med simulerad bil och simulerat HA."""
    async def go():
        runner, base, posts = await fake.fake_ha()
        async with aiohttp.ClientSession() as s:
            car = fake.fake_car(old)
            app = minlynk.make_app(fake.KEY, car, hass.HA(s, "t", base)); app["pace"] = 0
            async with TestClient(TestServer(app), headers={"X-App-Key": fake.KEY}) as c:
                c.app_car = car
                await test(c, car.api, posts)
        await runner.cleanup()
    asyncio.run(go())

async def settle():
    await asyncio.sleep(.2)

def notices(posts):
    """Notiserna, utan rutorna på låsskärmen som prövas för sig."""
    return [b["message"] for p, b in posts if p.startswith("services/") and not (b.get("data") or {}).get("live_update") and b["message"] != "clear_notification"]

def local(y, mo, d, h, mi):
    return datetime(y, mo, d, h, mi, tzinfo=TZ).astimezone(UTC)

# schema
def test_fixed_lead():
    j = {"time": "07:30", "days": [1], "date": None, "lead": 20}  # tisdag
    assert due(j, local(2026, 12, 22, 7, 10)) == "2026-12-22"
    assert due(j, local(2026, 12, 22, 7, 9)) is None
    assert due(j, local(2026, 12, 22, 7, 16)) is None
    assert due({**j, "fired": "2026-12-22"}, local(2026, 12, 22, 7, 11)) is None

def test_auto_lead_follows_temperature():
    j = {"time": "07:30", "days": [1], "date": None, "lead": "auto"}
    assert due(j, local(2026, 12, 22, 7, 4), -30) == "2026-12-22"
    assert due(j, local(2026, 12, 22, 7, 4), 3) is None
    assert due(j, local(2026, 12, 22, 7, 16), 3) == "2026-12-22"
    assert due(j, local(2026, 12, 22, 7, 22), -30) == "2026-12-22"  # kylan slog till sent: starta ändå
    assert due(j, local(2026, 12, 22, 7, 28), -30) is None

def test_departure_after_midnight():
    j = {"time": "00:10", "days": [2], "date": None, "lead": 20}  # onsdag
    assert due(j, local(2026, 12, 22, 23, 51)) == "2026-12-23"
    assert due(j, local(2026, 12, 23, 23, 51)) is None

def test_dst():
    j = {"time": "03:30", "days": [6], "date": None, "lead": 60}  # klockan ställs fram 28 mars 2027
    assert due(j, datetime(2027, 3, 28, 0, 30, tzinfo=UTC)) == "2027-03-28"

# tolkning
def test_events():
    s = fake.payload()
    base = monitor.summary(s)
    s["vehicle"]["centralLock"]["status"] = "UNLOCKED"
    a = monitor.summary(s); assert monitor.events(base, a, 1000) == []
    b = monitor.summary(s); assert monitor.events(a, b, 1100) == []
    c = monitor.summary(s); assert "olåst" in monitor.events(b, c, 1700)[0]
    d = monitor.summary(s); assert monitor.events(c, d, 3000) == []
    s["vehicle"]["driveModeEnabled"] = True
    assert monitor.summary(s)["problem"] == []
    s = fake.payload(); s["charge"]["batteryState"].update(status="FULLY_CHARGED", stateOfCharge=1)
    assert monitor.events(base, monitor.summary(s), 0) == ["Laddningen är klar (100 %)."]
    s["fuel"]["fuelState"]["percentageOfRemainingFuel"] = .1
    assert any("bensin" in e for e in monitor.events({**base, "charge": None}, monitor.summary(s), 0))

def test_month():
    log = [{"date": "2026-12-20", "odo": 180, "liters": 38}, {"date": "2026-12-10", "odo": 150, "liters": 20},
           {"date": "2026-11-30", "odo": 100, "liters": 30}]
    assert monitor.month(log, "2026-12") == {"km": 80, "liters": 10, "since": None, "kr": None, "trips": 0}
    assert monitor.month(log[:2], "2026-12")["since"] == "2026-12-10"
    assert monitor.month([], "2026-12")["km"] == 0

def test_missing_data_is_not_published():
    names = [e[0] for e in monitor.entities({"_at": "x", "charge": None})]
    assert names == []

# appen
def test_auth_and_cached_status():
    async def t(c, api, posts):
        assert (await c.get("/api/status", headers={"X-App-Key": "fel"})).status == 401
        assert await (await c.get("/api/status?cached=1")).json() == {}
        s = await (await c.get("/api/status")).json()
        assert s["_missing"] == [] and s["_at"]
        api.down = True
        assert (await c.get("/api/status")).status == 502
        assert (await (await c.get("/api/status?cached=1")).json())["_at"] == s["_at"]
        assert (await c.get("/")).status == 200
        assert (await c.get("/manifest.webmanifest")).content_type == "application/manifest+json"
    with_app(t)

def test_partial_failure():
    async def t(c, api, posts):
        api.data["fuel"] = None
        s = await (await c.get("/api/status")).json()
        assert s["fuel"] is None and s["_missing"] == ["fuel"] and s["charge"]
    with_app(t)

def test_published_to_home_assistant():
    async def t(c, api, posts):
        await c.get("/api/status"); await settle()
        got = {p.removeprefix("states/"): b for p, b in posts}
        assert got["sensor.min_lynk_batteri"]["state"] == 64
        assert got["binary_sensor.min_lynk_las"]["state"] == "off"
        assert got["sensor.min_lynk_position"]["attributes"]["latitude"] == 67.1342
    with_app(t)

def test_commands():
    async def t(c, api, posts):
        r = await (await c.post("/api/cmd", json={"action": "unlock"})).json()
        assert r["ok"] and r["pending"]
        await settle()
        assert await (await c.get("/api/lock")).json() == {"want": "UNLOCKED", "state": "confirmed"}
        await c.post("/api/cmd", json={"action": "find"})
        assert api.calls == [("unlock_door",), ("flash_lights",), ("honk_horn",)]
        assert (await c.post("/api/cmd", json={"action": "nej"})).status == 400
    with_app(t)

def test_preheat_failure_notifies_chosen_phone():
    async def t(c, api, posts):
        assert (await c.put("/api/settings", json={"notify": "mobile_app_iphone"})).status == 200
        api.heats = False
        await c.post("/api/start", json={"temp": 21}); await settle()
        assert [x[0] for x in api.calls] == ["start_conditioning"] * 3
        assert posts[-1][0] == "services/notify/mobile_app_iphone" and "startade inte" in posts[-1][1]["message"]
    with_app(t)

def test_stop_cancels_scheduled_retry(monkeypatch):
    monkeypatch.setattr(scheduler, "VERIFY_WAIT", .3)
    async def t(c, api, posts):
        api.heats = False
        scheduler.spawn(c.app["tasks"], scheduler.preheat(c.app["car"], 21))
        await asyncio.sleep(.1)
        await c.post("/api/stop", json={}); await asyncio.sleep(.5)
        assert [x[0] for x in api.calls] == ["start_conditioning", "stop_conditioning"]
    with_app(t)

def test_due_job_runs_once():
    async def t(c, api, posts):
        at = datetime.now(TZ) + timedelta(minutes=10)
        store.save("jobs.json", [{"id": "a", "time": at.strftime("%H:%M"), "days": list(range(7)), "date": None,
                                   "lead": "auto", "temp": 22, "heaters": [], "enabled": True}])
        for _ in range(2):
            await scheduler.run_jobs(c.app["car"], c.app["ha"], c.app["tasks"]); await settle()
        assert api.calls == [("start_conditioning", 22)]
    with_app(t)

def test_jobs_validation_and_edit():
    async def t(c, api, posts):
        job = {"time": "07:30", "days": [0], "temp": 21}
        for bad in ({"time": "25:00"}, {"days": []}, {"date": "2020-01-01"}, {"lead": 90}, {"temp": 40}, {"heaters": ["x"]}):
            assert (await c.post("/api/jobs", json={**job, **bad})).status == 400, bad
        await c.post("/api/jobs", json=job)
        j = (await (await c.get("/api/jobs")).json())["jobs"][0]
        assert j["lead"] == "auto"
        await c.put("/api/jobs/" + j["id"], json={**job, "time": "08:00", "lead": 15})
        k = (await (await c.get("/api/jobs")).json())["jobs"]
        assert len(k) == 1 and k[0]["id"] == j["id"] and k[0]["time"] == "08:00" and k[0]["lead"] == 15
    with_app(t)

def test_trips_stats_csv():
    async def t(c, api, posts):
        await c.get("/api/status"); await c.get("/api/status")
        api.data["meta"]["vehicle"]["odometer"] += 25
        api.data["location"]["vehicleLocation"]["longAddress"] = "=1+1"
        await c.get("/api/status")
        assert [x["odo"] for x in await (await c.get("/api/trips")).json()] == [61259, 61234]
        m = await (await c.get("/api/stats")).json()
        assert m["km"] == 25 and m["meter"] == {"w": 3150, "kwh": 234.4, "kr": 411.9}
        text = await (await c.get("/api/trips.csv")).text()
        assert ";25" in text and "'=1+1" in text
    with_app(t)

def test_old_trip_log_still_works():
    async def t(c, api, posts):
        store.save("trips.json", [{"date": "2026-12-20", "odo": 61000, "fuel": .5, "soc": .5}])
        assert (await c.get("/api/status")).status == 200
        assert (await c.get("/api/stats")).status == 200 and (await c.get("/api/trips.csv")).status == 200
    with_app(t)

def test_settings():
    async def t(c, api, posts):
        s = await (await c.get("/api/settings")).json()
        assert s["poll"] == 0 and s["outdoor_now"] == -12 and s["auto_lead"] == 25 and s["notifiers"] == ["mobile_app_iphone"]
        for bad in ({"poll": 1}, {"notify": "../x"}, {"outdoor": "x/y"}, {"plug_time": "24:00"}, {"alerts": 1}, {"meter": None}):
            assert (await c.put("/api/settings", json=bad)).status == 400, bad
        await c.put("/api/settings", json={"outdoor": "sensor.ute"})
        assert (await (await c.get("/api/settings")).json())["outdoor_now"] == -3.5
    with_app(t)

def test_background_error_is_noted_once():
    async def t(c, api, posts):
        api.down = True
        for _ in range(3): await scheduler.read(c.app["car"], c.app["ha"])
        api.down = False
        await scheduler.read(c.app["car"], c.app["ha"])
        texts = [x["text"] for x in store.load("log.json", [])]
        assert len([x for x in texts if "misslyckades" in x]) == 1 and "tillbaka" in texts[0]
    with_app(t)

def test_plug_reminder():
    async def t(c, api, posts):
        store.save("settings.json", {"plug_time": "20:00"})
        now = local(2026, 12, 22, 20, 1)
        api.data["charge"]["batteryState"]["status"] = "DISCONNECTED"
        for _ in range(2): await scheduler.plug_reminder(c.app["car"], c.app["ha"], now)
        assert notices(posts) == ["Bilen är inte inkopplad (64 % i batteriet)."]
    with_app(t)

def test_car_software_history():
    async def t(c, api, posts):
        async def seen(): return [x["version"] for x in (await (await c.get("/api/software")).json())["car"]]
        vehicle = api.data["meta"]["vehicle"]
        await c.get("/api/status"); await c.get("/api/status"); await settle()
        assert await seen() == ["1.2.3"] and notices(posts) == []
        vehicle["softwareVersion"] = "1.2.4"
        await c.get("/api/status"); await settle()
        assert await seen() == ["1.2.4", "1.2.3"] and "från 1.2.3 till 1.2.4" in notices(posts)[0]
        del vehicle["softwareVersion"]
        await c.get("/api/status")
        assert await seen() == ["1.2.4", "1.2.3"]
    with_app(t)

def test_app_update():
    async def t(c, api, posts):
        assert (await (await c.get("/api/software")).json())["update"]["latest"] == "0.6.1"
        assert (await c.post("/api/update", json={})).status == 200; await settle()
        assert ("services/update/install", {"entity_id": "update.min_lynk_uppdatering"}) in posts
    with_app(t)

def test_ha_connection():
    assert hass.connection({}) == ("", hass.BASE)
    assert hass.connection({"SUPERVISOR_TOKEN": "a", "HA_URL": "x", "HA_TOKEN": "b"}) == ("a", hass.BASE)
    assert hass.connection({"HA_URL": "http://ha:8123/", "HA_TOKEN": "b"}) == ("b", "http://ha:8123/api")

def test_standalone_without_home_assistant():
    async def go():
        async with aiohttp.ClientSession() as s:
            app = minlynk.make_app(fake.KEY, fake.fake_car(), hass.HA(s, ""))
            async with TestClient(TestServer(app), headers={"X-App-Key": fake.KEY}) as c:
                for path in ("status", "settings", "stats", "software", "jobs", "trips"):
                    assert (await c.get("/api/" + path)).status == 200, path
                assert (await (await c.get("/api/settings")).json())["ha"] is False
                assert (await c.post("/api/update", json={})).status == 400
                assert (await c.post("/api/notify", json={})).status == 400
    asyncio.run(go())

def test_addon_config():
    text = (Path(minlynk.__file__).parent / "config.yaml").read_text()
    assert re.search(r'^version: "\d+\.\d+\.\d+"$', text, re.M) and "homeassistant_api: true" in text

def test_no_code_for_admin_inside_home_assistant():
    async def t(c, api, posts):
        async def get(supervisor, groups):
            c.app["supervisor"] = supervisor
            return (await c.get("/api/jobs", headers={"X-App-Key": "", "X-Remote-User-Groups": groups})).status
        assert await get("127.0.0.1", "system-users,system-admin") == 200
        assert await get("127.0.0.1", "system-users") == 401  # väggskärm utan adminrätt
        assert await get("127.0.0.1", "") == 401
        assert await get("172.30.32.2", "system-admin") == 401  # direkt adress med påhittad rubrik
    with_app(t)

def test_login_accepts_address_and_console_line(monkeypatch):
    seen = []
    async def exchange(session, code, verifier):
        seen.append((code, verifier))
    monkeypatch.setattr(minlynk.LynkCoAPI, "exchange_code", staticmethod(exchange))
    async def t(c, api, posts):
        async def finish(text): return await c.post("/api/login/finish", json={"url": text})
        assert "gammal" in (await (await finish("msauth://a?code=x")).json())["error"]
        url = (await (await c.post("/api/login/start", json={})).json())["url"]
        state = url.rsplit("state=", 1)[1]
        first = store.load("login.json", [])[0]["verifier"]
        await c.post("/api/login/start", json={})  # en extra tryckning på Hämta länk
        latest = store.load("login.json", [])[0]["verifier"]
        address = f"msauth://a/b%3D?state={state}&code=abc.-_1"
        for text in (address, f"Failed to launch '{address}' because the scheme does not have a registered handler.", f"Location: {address}&client_info=x"):
            assert (await finish(text)).status == 400
        await finish("msauth://a?code=y")
        assert seen == [("abc.-_1", first)] * 3 + [("y", latest)]
        assert "gammal" in (await (await finish("msauth://a?state=abc123&code=x")).json())["error"]
        assert (await finish("https://login.lynkco.com/x")).status == 400
    with_app(t)

def test_vehicle_list_shape():
    async def t(c, api, posts):
        assert (await c.get("/api/status")).status == 200 and c.app_car.vin == "TEST"
    with_app(t)

def test_strange_values_do_not_stop_status():
    async def t(c, api, posts):
        api.data["charge"]["batteryState"]["stateOfCharge"] = "okänd"
        assert (await c.get("/api/status")).status == 200
        store.save("last.json", {})
        assert (await c.get("/api/status?cached=1")).status == 200
    with_app(t)

def test_chargers_fallback_cache_and_type2(monkeypatch):
    import route
    asked = []
    async def fake(s, method, url, **kw):
        asked.append((url, kw["data"]["data"]))
        if len(asked) == 1:
            raise LookupError("nere")
        return {"elements": [{"lat": 67.2, "lon": 20.7, "tags": {"socket:chademo": "1", "name": "Bara snabbladdning"}},
                             {"lat": 67.14, "lon": 20.66, "tags": {"socket:type2": "2", "socket:type2:output": "22 kW", "operator": "Kommunen"}},
                             {"lat": 67.3, "lon": 20.66, "tags": {}}]}
    monkeypatch.setattr(route, "_json", fake)
    async def t(c, api, posts):
        await c.get("/api/status")
        got = await (await c.get("/api/chargers")).json()
        assert [x["name"] for x in got] == ["Kommunen", "Laddstation"] and got[0]["kw"] == 22
        assert "67.13,20.66)" in asked[0][1] and "67.1342" not in asked[0][1] and asked[0][0] != asked[1][0]
        await c.get("/api/chargers")
        assert len(asked) == 2
    with_app(t)

def test_chargers_down_says_so(monkeypatch):
    import route
    async def fake(*a, **kw): raise LookupError("Karttjänsten svarar inte just nu.")
    monkeypatch.setattr(route, "_json", fake)
    async def t(c, api, posts):
        await c.get("/api/status")
        r = await c.get("/api/chargers")
        assert r.status == 502 and "Karttjänsten" in (await r.json())["error"]
    with_app(t)

def test_denied_command_is_explained_and_logged():
    import aiohttp
    from types import SimpleNamespace
    async def t(c, api, posts):
        async def no(*a): raise aiohttp.ClientResponseError(SimpleNamespace(real_url="x"), (), status=404)
        api.start_heaters = no
        r = await c.post("/api/cmd", json={"action": "heaters_on", "zones": ["steering_wheel"]})
        assert r.status == 502 and "kod 404" in (await r.json())["error"]
        assert "nekade (kod 404)" in store.load("log.json", [])[0]["text"]
    with_app(t)

def test_names_for_what_the_2022_car_sends():
    import inventory
    s = {"meta": {"vehicle": {"weight": 1879, "year": 2022}, "batteryInfo": {"chargerType": "TYPE2"}},
         "vehicle": {"fuelState": {"remainingRange": 130}, "routePlanner": {"permittedToRead": True}},
         "location": {"vehicleLocation": {"status": "NOT_TRUSTWORTHY"}, "isFlashingPermitted": True}}
    got = inventory.inventory(s)
    rows = {r["name"]: r["value"] for g in got["groups"] for r in g["rows"]}
    assert got["other"] == [] and rows["Vikt"] == "1879 kg" and rows["Laddkontakt"] == "Typ 2" and rows["Positionen är"] == "osäker"

def test_places_round_position_widen_and_cache(monkeypatch):
    import app, route
    asked = []
    async def fake(s, method, url, **kw):
        asked.append(kw["data"]["data"])
        if len(asked) == 1:
            return {"elements": []}
        return {"elements": [{"lat": 67.2, "lon": 20.7, "tags": {"name": "Långt bort", "website": "javascript:alert(1)"}},
                             {"lat": 67.14, "lon": 20.66, "tags": {"name": "Nära", "opening_hours": "24/7", "website": "https://exempel.se"}}]}
    monkeypatch.setattr(route, "_json", fake)
    app.PLACES.clear()
    async def t(c, api, posts):
        for bad in ("kind=x&lat=67&lon=20", "kind=fuel&lat=nan&lon=20", "kind=fuel&lat=95&lon=20", "kind=fuel"):
            assert (await c.get("/api/places?" + bad)).status == 400
        assert not asked
        url = "/api/places?kind=fuel&lat=67.1342&lon=20.6598"
        got = await (await c.get(url)).json()
        assert [p["name"] for p in got] == ["Nära", "Långt bort"]
        assert got[0]["hours"] == "24/7" and got[0]["web"] and got[1]["web"] is None
        assert "around:10000,67.13,20.66)" in asked[0] and "around:50000" in asked[1] and "67.1342" not in "".join(asked)
        await c.get(url)
        assert len(asked) == 2
    with_app(t)

def test_slow_old_service_does_not_block_status(monkeypatch):
    import asyncio, car
    monkeypatch.setattr(car, "OLD_WAIT", 0.05)
    async def t(c, api, posts):
        async def slow(vin, force=False): await asyncio.sleep(30)
        c.server.app["car"].old.read = slow
        s = await (await asyncio.wait_for(c.get("/api/status"), 5)).json()
        assert s["_old_pending"] and s["charge"]
        await settle()
        s = await (await c.get("/api/status?cached=1")).json()
        assert s["old"] is None and "i tid" in s["_old_error"] and "_old_pending" not in s
    with_app(t, old=True)

def test_buttons_in_home_assistant(monkeypatch):
    import ha as hass_module
    monkeypatch.setattr(hass_module.HA, "retry", .02)
    async def t(c, api, posts):
        before = (await (await c.get("/api/settings")).json())["buttons"]
        assert before is False
        s = {k: v for k, v in hass_module.settings().items()}
        assert (await c.put("/api/settings", json={**s, "buttons": True})).status == 200
        made = {p: b for p, b in posts if p.startswith("config/script/config/min_lynk_")}
        assert len(made) == 5 and not any("upp" in p or "motor" in p for p in made)
        assert made["config/script/config/min_lynk_las"]["sequence"] == [{"event": "min_lynk_kommando", "event_data": {"kommando": "las"}}]
        await asyncio.sleep(.1)
        api.data["vehicle"]["centralLock"]["status"] = "UNLOCKED"
        for name in ("unlock", "las", "blinka", "las_av"):  # okända namn görs inget med
            fake.PRESS.put_nowait(name)
        await asyncio.sleep(.5)
        assert [x[0] for x in api.calls] == ["lock_door", "flash_lights"]
        assert ("states/binary_sensor.min_lynk_las" in [p for p, _ in posts]) and store.load("last.json", {})["vehicle"]["centralLock"]["status"] == "LOCKED"
        api.down = True
        store.save("last.json", {})
        fake.PRESS.put_nowait("las_av")
        await asyncio.sleep(.2)
        assert any("Läs av bilen: det gick inte" in n for n in notices(posts))
        assert (await c.put("/api/settings", json={**s, "buttons": False})).status == 200
        assert sum(p.startswith("DELETE config/script") for p, _ in posts) == 5
    with_app(t)

def test_button_heat_starts_and_stops(monkeypatch):
    import ha as hass_module
    monkeypatch.setattr(hass_module.HA, "retry", .02)
    async def t(c, api, posts):
        await c.put("/api/settings", json={**hass_module.settings(), "buttons": True})
        await asyncio.sleep(.1)
        fake.PRESS.put_nowait("varm"); await asyncio.sleep(.2)
        assert api.calls[0] == ("start_conditioning", 21)
        fake.PRESS.put_nowait({"kommando": "varm", "temperatur": 24}); await asyncio.sleep(.2)
        assert api.calls[-1] == ("start_conditioning", 24)
        n = len(api.calls)
        for bad in (99, "hej", None):
            fake.PRESS.put_nowait({"kommando": "varm", "temperatur": bad})
        await asyncio.sleep(.2)
        assert len(api.calls) == n and any("mellan 15 och 28" in x for x in notices(posts))
        made = {p: b for p, b in posts if p == "config/script/config/min_lynk_varm"}
        assert "temperatur" in made["config/script/config/min_lynk_varm"]["fields"]
        fake.PRESS.put_nowait("varm_stopp"); await asyncio.sleep(.2)
        assert "stop_conditioning" in [x[0] for x in api.calls] and not c.server.app["tasks"]
        await c.put("/api/settings", json={**hass_module.settings(), "buttons": False})
    with_app(t)

def test_log_says_when_car_ignores_temperature():
    async def t(c, api, posts):
        assert await scheduler.preheat(c.app_car, 25, wait=0)
        texts = [x["text"] for x in store.load("log.json", [])]
        assert any("tog inte emot 25" in x and "21 °C" in x for x in texts)
    with_app(t)

def test_lock_answers_at_once_and_does_not_wait_for_status(monkeypatch):
    async def t(c, api, posts):
        await c.get("/api/status")
        gate, asked = asyncio.Event(), []
        real = api.get_vehicle_data
        async def slow(vin):
            asked.append(1)
            before = {"centralLock": {"status": "LOCKED"}}
            if len(asked) == 1:  # avläsningen som redan pågår har det gamla läget
                await gate.wait()
                return before
            return await real(vin) if len(asked) > 4 else before
        api.get_vehicle_data = slow
        reading = asyncio.create_task(c.get("/api/status"))
        await asyncio.sleep(.05)
        r = await asyncio.wait_for(c.post("/api/cmd", json={"action": "unlock"}), 2)
        assert (await r.json())["pending"]
        await settle()
        assert (await (await c.get("/api/lock")).json())["state"] == "confirmed"
        gate.set()
        s = await (await reading).json()
        assert s["vehicle"]["centralLock"]["status"] == "UNLOCKED"  # den gamla avläsningen vinner inte
        assert [b for p, b in posts if p == "states/binary_sensor.min_lynk_las"][-1]["state"] == "on"
        assert any("bekräftad av bilen efter" in x["text"] for x in store.load("log.json", []))
    with_app(t)

def test_lock_not_confirmed_is_said():
    async def t(c, api, posts):
        api.unlock_door = lambda vin: asyncio.sleep(0)
        await c.post("/api/cmd", json={"action": "unlock"})
        await settle()
        assert (await (await c.get("/api/lock")).json())["state"] == "unconfirmed"
    with_app(t)

def test_command_takes_session_back_once():
    async def t(c, api, posts):
        tries, claims = [], []
        err = aiohttp.ClientResponseError(None, (), status=403)
        async def flash(vin):
            tries.append(1)
            if len(tries) == 1: raise err
        async def valid(): claims.append(1); return True
        api.flash_lights, api.validate_session = flash, valid
        assert (await c.post("/api/cmd", json={"action": "flash"})).status == 200
        assert len(tries) == 2 and len(claims) == 2
        await c.post("/api/cmd", json={"action": "flash"})
        assert len(tries) == 3 and len(claims) == 2  # sessionen är nyss kontrollerad
    with_app(t)

def test_old_service_fills_in_later():
    async def t(c, api, posts):
        old, gate = c.app_car.old, asyncio.Event()
        await c.get("/api/status"); await settle()
        posts.clear()
        async def slow(vin, force=False): await gate.wait(); return {**fake.old_payload(), "ny": 1}
        old.read = slow
        s = await (await asyncio.wait_for(c.get("/api/status"), 2)).json()
        assert s["_old_pending"] and s["old"] and "ny" not in s["old"]  # senast kända så länge
        gate.set(); await settle()
        s = await (await c.get("/api/status?cached=1")).json()
        assert s["old"]["ny"] == 1 and "_old_pending" not in s
        assert any(p == "states/sensor.min_lynk_12v" for p, _ in posts)
    with_app(t, old=True)

def test_gentle_reading_leaves_the_official_app_alone():
    async def t(c, api, posts):
        car, ha = c.app["car"], c.app["ha"]
        await c.get("/api/status"); await settle()
        before = store.load("last.json", {})
        claims = []
        async def valid(): claims.append(1); return True
        api.validate_session = valid
        store.save("last.json", {**before, "_at": "2026-01-01T00:00:00+00:00", "_old_at": "2026-01-01T00:00:00+00:00"})
        api.data["charge"]["batteryState"]["stateOfCharge"] = .33
        await scheduler.read(car, ha, gentle=True); await settle()
        s = store.load("last.json", {})
        assert not claims and monitor.pct(s["charge"]["batteryState"]["stateOfCharge"]) == 33
        assert s["old"] == before["old"] and s["_old_at"].startswith("2026-01-01") and s["_at"] > s["_old_at"]
        sent = [b for p, b in posts if p == "states/sensor.min_lynk_12v"][-1]
        assert sent["attributes"]["avlast"] == s["_old_at"]
        # Lynks app tar sessionen: allt nekas, men ingenting tas tillbaka och ingen varnas
        async def denied(*a): raise aiohttp.ClientResponseError(None, (), status=403)
        store.save("last.json", {**s, "_at": "2026-01-01T00:00:00+00:00"})
        for n in ("charge_state", "climate_state", "fuel_state", "doors_windows", "vehicle_data", "vehicle_metadata", "location"):
            setattr(api, "get_" + n, denied)
        await scheduler.read(car, ha, gentle=True)
        assert not claims and store.load("last.json", {})["_at"].startswith("2026-01-01")
        assert not any("misslyckades" in x["text"] for x in store.load("log.json", []))
        assert (await (await c.get("/api/settings")).json())["paused"] is True
        for n in ("charge_state", "climate_state", "fuel_state", "doors_windows", "vehicle_data", "vehicle_metadata", "location"):
            delattr(api, "get_" + n)
        await c.get("/api/status")
        assert claims and (await (await c.get("/api/settings")).json())["paused"] is False
    with_app(t, old=True)

def test_api_does_not_reclaim_when_hands_off(monkeypatch):
    from aiohttp import web
    from lynk import api as lynk
    async def go():
        n = []
        async def handler(r): n.append(1); return web.json_response({"ok": 1}) if len(n) == 1 else web.Response(status=403)
        app = web.Application(); app.router.add_get("/x", handler)
        async with TestServer(app) as srv, aiohttp.ClientSession() as s:
            a = lynk.LynkCoAPI(s, "a.e30.b", "r", "d", None)
            claims = []
            async def valid(): claims.append(1); return True
            a.validate_session = valid
            url = str(srv.make_url("/x"))
            await a._request("GET", url)
            token = lynk.HANDS_OFF.set(True)
            with pytest.raises(aiohttp.ClientResponseError): await a._request("GET", url)
            assert not claims
            lynk.HANDS_OFF.reset(token)
            with pytest.raises(aiohttp.ClientResponseError): await a._request("GET", url)
            assert claims
    asyncio.run(go())

def test_send_to_car():
    async def t(c, api, posts):
        async def post(path, **b): return (await c.post("/api/car/" + path, json=b)).status
        assert await post("route", to=" ") == 400 and await post("route", to="Storgatan 1, Gällivare") == 200
        assert api.calls[-1] == ("set_navigation", "Storgatan 1, Gällivare")
        plan = {"time": "07:30", "occurrence": "WEEKDAYS", "cabin": False, "battery": True}
        for bad in ({"time": "24:00"}, {"occurrence": "X"}, {"battery": False}):
            assert await post("climate", **{**plan, **bad}) == 400
        assert await post("climate", **plan) == 200
        assert [x for x in api.calls if x[0] == "set_climate_schedule"][-1] == ("set_climate_schedule", {"preCondition": False, "batteryPreheating": True, "startTime": "07:30", "occurrence": "WEEKDAYS"}, "Europe/Stockholm")
        s = await (await c.get("/api/car/schedules")).json()
        assert s["climate"]["confirmed"] is False
        async def travel(vin): return {"schedules": [{"startTime": "07:30"}]}
        api.get_scheduled_travel = travel
        assert (await (await c.get("/api/car/schedules")).json())["climate"]["confirmed"] is True
        assert await post("charge", start="22:00", end="22:00", limit=True, cycle=True) == 400
        assert await post("charge", start="22:00", end="06:00", limit=True, cycle=False) == 200
        assert await post("charge", on=False) == 200 and api.calls[-1] == ("stop_charge_schedule", False)
        assert await post("climate", on=False) == 200 and api.calls[-1][0] == "stop_climate_schedule"
        assert await (await c.get("/api/car/schedules")).json() == {}
        async def no(vin, to): raise aiohttp.ClientResponseError(None, (), status=404)
        api.set_navigation = no
        assert await post("route", to="Hem") >= 400
        assert "kod 404" in store.load("log.json", [])[0]["text"]
    with_app(t)

def test_temperature_is_also_set_on_the_account():
    async def t(c, api, posts):
        api.data["climate"]["targetTemperature"] = 22
        await c.get("/api/status")
        await c.app_car.start(22)
        assert [x[0] for x in api.calls] == ["start_conditioning"]
        await c.app_car.start(18)
        assert api.calls[1:] == [("set_target_temperature", 18), ("start_conditioning", 18)]
        async def no(vin, t): raise aiohttp.ClientResponseError(None, (), status=403)
        api.set_target_temperature = no
        await c.app_car.start(19)
        assert api.calls[-1] == ("start_conditioning", 19)  # nekad inställning stoppar inte värmen
    with_app(t)

def test_schedule_paths_and_headers(monkeypatch):
    from aiohttp import web
    from lynk import api as lynk
    async def go():
        seen = []
        async def handler(r):
            seen.append((r.path, r.headers.get("X-Time-Zone"), r.query_string, await r.json() if r.can_read_body else None))
            return web.Response(status=404) if "/command/" in r.path and "climate" in r.path else web.json_response({})
        app = web.Application(); app.router.add_route("*", "/{x:.*}", handler)
        async with TestServer(app) as srv, aiohttp.ClientSession() as s:
            root = str(srv.make_url("/")).rstrip("/")
            monkeypatch.setattr(lynk, "COMMAND_BASE", root + "/kom"); monkeypatch.setattr(lynk, "LOVE_BASE", root + "/love")
            a = lynk.LynkCoAPI(s, "a.e30.b", "r", "d", None)
            await a.set_climate_schedule("V", {"a": 1}, "Europe/Stockholm")
            await a.stop_charge_schedule("V", True)
            await a.set_navigation("V", "Hem")
        assert seen == [("/kom/vehicle/V/command/set_climate_schedule", "Europe/Stockholm", "", {"a": 1}),
                        ("/love/vehicle/V/set_climate_schedule", "Europe/Stockholm", "", {"a": 1}),
                        ("/kom/vehicle/V/command/stop_charge_schedule", None, "cycle=true", None),
                        ("/kom/vehicle/V/command/set_navigation", None, "", {"destination": "Hem"})]
    asyncio.run(go())

def test_map_search_survives_dead_servers(monkeypatch):
    import route
    async def go():
        asked = []
        async def fake(s, method, url, **kw):
            asked.append(url)
            if url == route.PHOTON:
                assert kw["params"]["lat"] == "67.13" and kw["params"]["radius"] == "10"
                f = {"properties": {"osm_type": "N", "osm_id": 1, "name": "Kiosken"}, "geometry": {"coordinates": [20.6, 67.1]}}
                return {"features": [f, f, {"properties": {"osm_type": "N", "osm_id": 2, "street": "Storgatan"}, "geometry": {"coordinates": [20.7, 67.2]}}]}
            if url == route.OVERPASS[0]:
                return {"elements": [], "remark": "runtime error: Query timed out"}
            raise LookupError("nere")
        monkeypatch.setattr(route, "_json", fake)
        got = await route.pois(None, "food", [(67.1342, 20.6598)], 10000, digits=2)
        assert [(p["name"], p["lat"]) for p in got] == [("Kiosken", 67.1), ("Storgatan", 67.2)]
        assert asked[:3] == list(route.OVERPASS) and asked[3:] == [route.PHOTON] * 2
        # en server som hänger får inte hålla upp de andra
        monkeypatch.setattr(route, "HEDGE", .05)
        async def slow(s, method, url, **kw):
            if url == route.OVERPASS[0]: await asyncio.sleep(30)
            return {"elements": [{"lat": 1, "lon": 2, "tags": {"name": "Snabb"}}]}
        monkeypatch.setattr(route, "_json", slow)
        assert (await asyncio.wait_for(route.pois(None, "fuel", [(67, 20)], 10000), 2))[0]["name"] == "Snabb"
    asyncio.run(go())

def test_old_chargers_are_shown_when_the_map_service_is_down(monkeypatch):
    import route
    async def fake(*a, **kw): raise LookupError("nere")
    monkeypatch.setattr(route, "_json", fake)
    async def t(c, api, posts):
        await c.get("/api/status")
        store.save("chargers.json", {"spot": [67.13, 20.66], "at": 0, "found": [{"name": "Gammal", "lat": 67.14, "lon": 20.66, "kw": 22}]})
        assert (await (await c.get("/api/chargers")).json())[0]["name"] == "Gammal"
        assert store.load("chargers.json", {})["at"] == 0
    with_app(t)

def test_unlocked_car_does_not_heat_and_says_why():
    async def t(c, api, posts):
        api.heats, api.data["climate"]["status"] = False, "DISABLED_UNLOCKED_CAR"
        assert await scheduler.preheat(c.app_car, 15, wait=0) is False
        assert [x[0] for x in api.calls].count("start_conditioning") == 1  # inget omförsök hjälper
        assert "bilen är olåst" in store.load("log.json", [])[0]["text"]
    with_app(t)

def test_target_temperature_and_last_event_reach_home_assistant():
    async def t(c, api, posts):
        api.data["climate"]["targetTemperature"] = 15.0
        assert await scheduler.preheat(c.app_car, 15, wait=0)
        assert store.load("log.json", [])[0]["text"] == "Värmen är igång på 15 °C"
        await c.get("/api/status"); await settle()
        got = {p: b for p, b in posts}
        assert got["states/sensor.min_lynk_maltemperatur"]["state"] == 15.0
        assert "15 °C" in got["states/sensor.min_lynk_handelse"]["state"]
    with_app(t)

def test_denied_heat_explains_why_and_can_lock_first(monkeypatch):
    async def t(c, api, posts):
        async def heat(): return await (await c.get("/api/heat")).json()
        async def no(vin, temp): raise aiohttp.ClientResponseError(None, (), status=409, message="VEHICLE_UNLOCKED")
        api.start_conditioning = no
        api.data["vehicle"]["centralLock"]["status"], api.data["climate"]["status"] = "UNLOCKED", "DISABLED_UNLOCKED_CAR"
        await c.post("/api/start", json={"temp": 15}); await settle()
        assert await heat() == {"state": "failed", "text": "Bilen är olåst, lås den och försök igen."}
        assert any("kod 409, VEHICLE_UNLOCKED" in x["text"] for x in store.load("log.json", []))
        assert "olåst" in notices(posts)[-1]
        del api.start_conditioning
        api.data["climate"]["targetTemperature"] = 15
        await c.post("/api/start", json={"temp": 15, "lock": True}); await settle()
        names = [x[0] for x in api.calls]
        assert names.index("lock_door") < names.index("start_conditioning")
        assert await heat() == {"state": "ok", "text": "Värmen är igång på 15 °C."} and "igång" in notices(posts)[-1]
    with_app(t)

def test_lynks_own_reason_is_kept_without_identifiers():
    from aiohttp import web
    from lynk import api as lynk
    async def go():
        async def handler(r):
            return web.json_response({"errors": [{"code": "VEHICLE_UNLOCKED", "message": "Vehicle LYNKTEST000000001 is unlocked", "traceId": "hemligt"}]}, status=409)
        app = web.Application(); app.router.add_get("/x", handler)
        async with TestServer(app) as srv, aiohttp.ClientSession() as s:
            with pytest.raises(aiohttp.ClientResponseError) as e:
                await lynk.LynkCoAPI(s, "a.e30.b", "r", "d", None)._request("GET", str(srv.make_url("/x")))
        assert e.value.status == 409 and e.value.message == "VEHICLE_UNLOCKED, Vehicle *** is unlocked"
    asyncio.run(go())

def test_search_ranks_nearest_and_route_takes_stops(monkeypatch):
    import route
    asked = []
    def hit(name, lat, lon, **p): return {"geometry": {"coordinates": [lon, lat]}, "properties": {"name": name, "countrycode": "SE", **p}}
    async def fake(s, method, url, **kw):
        asked.append((url, kw.get("params"), kw.get("data")))
        if url == route.SEARCH:
            if kw["params"]["q"] == "nere": raise LookupError(route.DOWN)
            if kw["params"]["q"] == "saknas här": return {"features": []}
            return {"features": [hit("Dollarstore", 65.6, 22.1, city="Luleå"), hit("Annat", 67.13, 20.66), hit("Dollarstore", 67.2, 20.7, city="Gällivare", street="Storgatan", housenumber="1"),
                                 hit("Dollarbyn", 60, 15, osm_key="place", osm_value="town")]}
        if url.startswith(route.OSRM):
            pts = [[float(x) for x in p.split(",")] for p in url[len(route.OSRM):].split(";")]
            legs = [{"distance": 50000, "duration": 1800}] * (len(pts) - 1)
            return {"routes": [{"distance": 50000 * len(legs), "duration": 1800 * len(legs), "legs": legs, "geometry": {"coordinates": pts}}]}
        if url == route.GEO: return []
        return {"elements": [{"lat": 67.5, "lon": 20.66, "tags": {"name": "Macken"}}, {"lat": 67.5, "lon": 25, "tags": {"name": "Fel väg"}}]}
    monkeypatch.setattr(route, "_json", fake)
    async def t(c, api, posts):
        async def get(url): r = await c.get("/api/" + url); return r.status, await r.json()
        await c.get("/api/status")
        status, got = await get("search?q=dollar&lat=67.1342&lon=20.6598")
        assert [p["where"] for p in got] == ["", "Storgatan 1, Gällivare", "Luleå", ""] and got[0]["name"] == "Dollarbyn"
        assert asked[0][1]["lat"] == "67.13" and len(asked) == 1  # avrundat, och reservtjänsten rörs inte medan man skriver
        _, got = await get("search?q=dollarstore&lat=67.1342&lon=20.6598")
        assert got[0]["where"] == "Storgatan 1, Gällivare"
        assert (await get("search?q=nere&lat=67&lon=20"))[0] == 502 and await get("search?q=x&lat=67&lon=20") == (200, [])
        assert (await get("search?q=abc&lat=nan&lon=20"))[0] == 400
        _, got = await get("search?q=saknas här&lat=67.1&lon=20.6&final=1")
        assert got[0]["name"] == "Macken"
        assert (await get("route/fuel"))[0] == 400 and (await c.post("/api/route", json={"points": []})).status == 400
        r = await (await c.post("/api/route", json={"points": [{"lat": 67.5, "lon": 20.66}, {"lat": 68, "lon": 20.66}]})).json()
        assert r["km"] == 100 and len(r["legs"]) == 2 and r["legs"][0] == {"km": 50.0, "min": 30} and len(r["line"]) == 3
        _, got = await get("route/along?kind=fuel")
        assert [p["name"] for p in got] == ["Macken"] and 35 < got[0]["at"] < 50
        assert (await get("route/fuel"))[0] == 200 and (await get("route/along?kind=x"))[0] == 400
        _, got = await get("search?q=dollarstore&lat=67&lon=20&along=1")
        assert "at" in got[0] and got[0]["where"] == "Storgatan 1, Gällivare"
    with_app(t)
