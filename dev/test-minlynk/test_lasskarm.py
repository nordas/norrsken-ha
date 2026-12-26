import time
import fake
import app as minlynk, ha as hass, live, monitor, store
from test_minlynk import data, notices, settle, with_app  # noqa: F401  (data är en autouse-fixture)

PHONE = "services/notify/mobile_app_iphone"

def cards(posts, tag):
    return [b for p, b in posts if p == PHONE and (b.get("data") or {}).get("tag") == tag]

def test_charging_follows_on_the_lock_screen_and_goes_away():
    async def t(c, api, posts):
        store.save("settings.json", {"notify": "mobile_app_iphone"})
        battery = api.data["charge"]["batteryState"]
        await c.get("/api/status"); await settle()
        first = cards(posts, "min_lynk_laddning")
        assert len(first) == 1 and first[0]["title"] == "Bilen laddar, 64 %"
        d = first[0]["data"]
        assert d["live_update"] is True and d["progress"] == 64 and d["progress_max"] == 100 and d["critical_text"] == "64 %" and d["silent"] is False
        assert "Klar omkring" in first[0]["message"] and "3,2 kW" in first[0]["message"] and "38 km på el" in first[0]["message"]
        await c.get("/api/status"); await settle()
        assert len(cards(posts, "min_lynk_laddning")) == 1  # samma siffra skickas inte igen
        battery["stateOfCharge"] = .7
        await c.get("/api/status"); await settle()
        assert [x["data"]["critical_text"] for x in cards(posts, "min_lynk_laddning")] == ["64 %", "70 %"]
        assert cards(posts, "min_lynk_laddning")[-1]["data"]["silent"] is True
        battery["status"] = "FULLY_CHARGED"
        await c.get("/api/status"); await settle(); await c.get("/api/status"); await settle()
        assert [x["message"] for x in cards(posts, "min_lynk_laddning")][2:] == ["clear_notification"]
        assert store.load("live.json", None) == {}
    with_app(t)

def test_heat_shows_progress_and_stop_removes_it():
    async def t(c, api, posts):
        store.save("settings.json", {"notify": "mobile_app_iphone"})
        await c.post("/api/start", json={"temp": 21}); await settle()
        shown = cards(posts, "min_lynk_varme")
        assert shown[0]["title"] == "Bilen värms" and shown[0]["data"]["progress"] == 0
        api.data["climate"]["interiorTemperature"] = 8.3
        await c.get("/api/status"); await settle()
        assert cards(posts, "min_lynk_varme")[-1]["data"]["progress"] == 50
        await c.post("/api/stop"); await settle()
        assert cards(posts, "min_lynk_varme")[-1]["message"] == "clear_notification" and "heat" not in store.load("live.json", {})
    with_app(t)

def test_lock_screen_needs_a_phone_and_can_be_turned_off():
    async def t(c, api, posts):
        await c.get("/api/status"); await settle()
        assert not [b for p, b in posts if (b or {}).get("data")]
        store.save("settings.json", {"notify": "mobile_app_iphone"})
        await c.get("/api/status"); await settle()
        assert store.load("live.json", {})["charge"]
        s = await (await c.get("/api/settings")).json()
        assert s["live"] is True
        assert (await c.put("/api/settings", json={"live": "ja"})).status == 400
        await c.put("/api/settings", json={"live": False})
        await c.get("/api/status"); await settle()
        assert cards(posts, "min_lynk_laddning")[-1]["message"] == "clear_notification" and store.load("live.json", None) == {}
    with_app(t)

def test_old_values_do_not_stay_on_the_lock_screen():
    async def t(c, api, posts):
        store.save("settings.json", {"notify": "mobile_app_iphone"})
        now = time.time()
        store.save("live.json", {"charge": {"at": now - 60}, "heat": {"at": now - live.LOST - 1}})
        await live.expire(c.server.app["ha"])
        assert list(store.load("live.json", {})) == ["charge"] and len(cards(posts, "min_lynk_varme")) == 1
    with_app(t)

def test_card_stays_in_memory_until_home_assistant_answers():
    class Gone:
        async def live(self, *a, **k): return False
    async def t(c, api, posts):
        store.save("live.json", {"heat": {"at": 0}})
        await live.expire(Gone())
        assert "heat" in store.load("live.json", {})
    with_app(t)

def test_notice_opens_the_app():
    assert hass.page({"HOSTNAME": "0bca20ea-minlynk"}) == "/app/0bca20ea_minlynk"
    assert hass.page({"HOSTNAME": "dator"}) == "" and hass.page({}) == ""

def test_cost_of_a_trip():
    row = {"start": {"soc": 80, "liters": 30.0}, "soc": .3, "liters": 28.0, "power": 1.5, "petrol": 16.0}
    assert monitor.cost(row) == {"el": 12.0, "fuel": 32.0, "kr": 44.0}
    assert monitor.cost({**row, "liters": 38}) is None and monitor.cost({**row, "power": None}) is None
    assert monitor.cost({**row, "liters": 30.0, "petrol": None})["kr"] == 12 and monitor.cost({"soc": .3, "liters": 28}) is None
    assert monitor.cost({**row, "soc": .8, "liters": 30.0}) is None

def test_trip_is_priced_from_just_before_it_started(monkeypatch):
    async def petrol(s): return {"price": 16.07, "date": "2026-12-26", "from": ["Preem"]}
    monkeypatch.setattr(minlynk.prices, "petrol", petrol)
    async def t(c, api, posts):
        monkeypatch.setitem(fake.STATES, "sensor.elpris_totalt", ("2.0", {}))
        b, fuel, car = api.data["charge"]["batteryState"], api.data["fuel"]["fuelState"], api.data["vehicle"]
        b["stateOfCharge"] = .2
        await c.get("/api/status")
        b["stateOfCharge"] = .9  # laddad hemma sedan förra resan
        await c.get("/api/status")
        car["driveModeEnabled"] = True; b["stateOfCharge"] = .6; api.data["meta"]["vehicle"]["odometer"] += 10
        await c.get("/api/status")
        car["driveModeEnabled"] = False; b["stateOfCharge"] = .4; fuel["percentageOfRemainingFuel"] = .7; api.data["meta"]["vehicle"]["odometer"] += 10
        await c.get("/api/status"); await settle()
        rows = await (await c.get("/api/trips")).json()
        assert rows[0]["start"]["soc"] == 90 and rows[0]["cost"] == {"el": 16.0, "fuel": 33.6, "kr": 49.6}
        assert rows[1]["cost"] is None
        m = await (await c.get("/api/stats")).json()
        assert m["kr"] == 50 and m["trips"] == 1
        assert ";49,6" in await (await c.get("/api/trips.csv")).text()
    with_app(t)

def test_service_is_reminded_once():
    s = lambda km, days: {"old": {"record": {"maintenanceStatus": {"distanceToService": km, "daysToService": days}}}}
    assert monitor.service(s(11897, 272)) == (False, "Dags att boka service, om 11897 km eller 272 dagar.")
    assert monitor.service(s(900, 272))[0] and monitor.service(s(5000, 20))[0] and monitor.service({}) == (None, "")
    assert "passerat" in monitor.service(s(-10, 100))[1]
    async def t(c, api, posts):
        c.app_car.old.data["record"]["maintenanceStatus"]["distanceToService"] = 900
        for _ in range(3):
            await c.get("/api/status"); await settle()
        assert len([x for x in notices(posts) if "boka service" in x]) == 1
    with_app(t, old=True)
