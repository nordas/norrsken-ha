"""Den äldre tjänsten, inventeringen och de extra reglagen."""
import asyncio, base64, json, time
import aiohttp, pytest
from aiohttp import web
import fake, store
import inventory, monitor, scheduler
from lynk import legacy
from test_minlynk import data, settle, with_app  # noqa: F401  (data är en autouse-fixture)

def rows(inv):
    return {r["name"]: r["value"] for g in inv["groups"] for r in g["rows"] if r["name"] != "Bilen rapporterade"}

def test_inventory():
    s = {**fake.payload(), "old": fake.old_payload(), "_at": "x"}
    inv = inventory.inventory(s); got = rows(inv)
    assert got["Laddnivå"] == "64 %" and got["Däck förarsidan fram"] == "2,5 bar" and got["12 V spänning"] == "12,62 V"
    assert got["Bränsle"] == "31,5 liter"  # nya tjänsten går före den äldre
    assert got["Temperaturen går att ställa härifrån"] == "nej" and got["Mätarställning"] == "61234 km"
    assert "Taklucka" in [m["name"] for m in inv["missing"]] and "Taklucka" not in got
    other = {r["name"]: r["value"] for r in inv["other"]}
    assert other["climate.nyttFalt.varde"] == "7"
    assert "HEMLIGT" not in json.dumps(inv) and not any("latitude" in k for k in other)
    assert inventory.inventory({})["groups"] == [] and inventory.inventory({})["unreachable"]

def test_all_and_entities_with_and_without_old():
    async def t(c, api, posts):
        await c.get("/api/status"); await settle()
        a = await (await c.get("/api/all")).json()
        assert a["old"] is True and rows(a)["Service om"] == "8200 km"
        got = {p.removeprefix("states/"): b["state"] for p, b in posts}
        assert got["sensor.min_lynk_dack_forare_fram"] == 247 and got["sensor.min_lynk_utetemperatur"] == -11.5
    with_app(t, old=True)
    store.save("last.json", {})
    async def u(c, api, posts):
        assert (await (await c.get("/api/all")).json())["groups"] == []
        await c.get("/api/status"); await settle()
        assert (await (await c.get("/api/all")).json())["old"] is False
        assert not [p for p, _ in posts if "dack" in p]
    with_app(u)

def test_extra_commands():
    async def t(c, api, posts):
        async def do(**b): return (await c.post("/api/cmd", json=b)).status
        assert await do(action="sunroof_close") == 200
        assert await do(action="heaters_on", zones=["defrost"]) == 200
        assert await do(action="heaters_on", zones=[]) == 400 and await do(action="heaters_on", zones=["x"]) == 400
        assert await do(action="engine_start", minutes=60) == 400 and await do(action="engine_start", minutes=5) == 200
        assert await do(action="climate_old", level="MAX") == 400 and await do(action="climate_old", level="LOW", minutes=20) == 200
        assert api.calls == [("close_sunroof",), ("start_heaters", ["DEFROST"]), ("old_engine_start", 5), ("old_climate_start", "LOW", 20)]
        api.data["vehicle"]["honkingPermitted"] = False
        await c.get("/api/status")
        assert await do(action="honk") == 400
        store.save("last.json", {**store.load("last.json", {}), "_at": "2026-01-01T00:00:00+00:00"})
        assert await do(action="honk") == 200  # gammal uppgift får inte spärra
    with_app(t, old=True)

def test_preheat_falls_back_to_old_service():
    async def t(c, api, posts):
        api.heats, api.heats_old = False, True
        assert await scheduler.preheat(c.app_car, 21) is True
        assert [x[0] for x in api.calls] == ["start_conditioning", "old_climate_start"]
        assert "äldre tjänsten" in store.load("log.json", [])[0]["text"]
        await c.post("/api/stop", json={})
        assert [x[0] for x in api.calls[2:]] == ["stop_conditioning", "old_climate_stop"]
    with_app(t, old=True)

# lynk/legacy.py mot en riktig server
def jwt(exp):
    return "a." + base64.urlsafe_b64encode(json.dumps({"exp": exp}).encode()).decode().rstrip("=") + ".c"

class Api:
    device_id, access_token = "d", "t"
    def _build_headers(self, url): return {"X-Auth-Token": "t"}

@pytest.fixture
def server(monkeypatch):
    state = {"token": jwt(time.time() + 999), "status": 200, "seen": []}
    async def handle(r):
        body = await r.json() if r.can_read_body else None
        state["seen"].append((r.path, dict(r.headers), body))
        if "validate" in r.path:
            return web.json_response({"valid": True, "cccToken": state["token"] if state["token"] and r.path.startswith("/" + state.get("iam", "new")) else None})
        if r.headers.get("Authorization") != f"Bearer {state['token']}": return web.Response(status=401)
        if r.path.endswith("drivers"): return web.json_response({"drivers": [{"userId": "u1"}]})
        if state["status"] != 200: return web.Response(status=state["status"])
        return web.json_response({"ok": r.path.rsplit("/", 1)[1]}) if r.method == "GET" else web.Response(text="")
    def go(test):
        async def main():
            app = web.Application(); app.router.add_route("*", "/{p:.*}", handle)
            runner = web.AppRunner(app); await runner.setup()
            site = web.TCPSite(runner, "127.0.0.1", 0); await site.start()
            base = f"http://127.0.0.1:{site._server.sockets[0].getsockname()[1]}"
            for name, path in (("IAM_BASE", "/new"), ("OLD_IAM", "/old/validate-session"), ("DATA", "/data"), ("CONTROL", "/ctl"), ("DRIVERS", "/drv")):
                monkeypatch.setattr(legacy, name, base + path)
            async with aiohttp.ClientSession() as s:
                await test(legacy.Legacy(s, Api()), state)
            await runner.cleanup()
        asyncio.run(main())
    return go

def test_legacy_read_and_command(server):
    async def t(old, state):
        assert await old.read("V") == {"record": {"ok": "record"}, "shadow": {"ok": "shadow"}}
        await old.read("V")
        assert sum("validate" in p for p, _, _ in state["seen"]) == 1  # nyckeln återanvänds
        await old.climate_start("V", "LOW", 20)
        path, headers, body = state["seen"][-1]
        assert path == "/ctl/V/remotecontrol/climate" and headers["userId"] == "u1"
        assert body["climateLevel"] == "LOW" and body["durationInSeconds"] == 1200 and body["command"] == "START"
        state["status"] = 410
        with pytest.raises(legacy.LegacyError, match="410"):
            await old.engine_start("V")
    server(t)

def test_legacy_other_iam_and_pause(server):
    async def t(old, state):
        state["iam"] = "old"
        assert await old.read("V")
        state["status"] = 500
        assert await old.read("V") is None and "500" in old.error
        n = len(state["seen"]); await old.read("V"); assert len(state["seen"]) == n  # pausad
        state["status"] = 200
        assert await old.read("V", force=True) and old.error is None
    server(t)

def test_legacy_without_key(server):
    async def t(old, state):
        state["token"] = None
        assert await old.read("V") is None and "nyckel" in old.error
    server(t)

def tls_server(tmp_path, n):
    """Egen server med ett certifikat som ingen utfärdare står bakom."""
    import ssl, subprocess
    key, crt = tmp_path / f"{n}.key", tmp_path / f"{n}.crt"
    subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", crt, "-days", "2", "-subj", "/CN=test"],
                   check=True, capture_output=True)
    ctx = ssl.create_default_context(ssl.Purpose.CLIENT_AUTH)
    ctx.load_cert_chain(crt, key)
    return ctx

def test_untrusted_certificate_needs_consent_and_is_pinned(tmp_path):
    first, second = tls_server(tmp_path, 1), tls_server(tmp_path, 2)
    store.save("settings.json", {}); store.save("pins.json", {})
    async def main():
        seen = []
        async def handle(r):
            seen.append(r.headers.get("Authorization"))
            return web.json_response({"ok": 1})
        app = web.Application(); app.router.add_route("*", "/{p:.*}", handle)
        runner = web.AppRunner(app); await runner.setup()
        site = web.TCPSite(runner, "127.0.0.1", 0, ssl_context=first); await site.start()
        port = site._server.sockets[0].getsockname()[1]
        url, key = f"https://127.0.0.1:{port}/x", {"Authorization": "hemlig"}
        async with aiohttp.ClientSession(connector=aiohttp.TCPConnector(force_close=True)) as s:
            old = legacy.Legacy(s, Api())
            with pytest.raises(aiohttp.ClientConnectorCertificateError):
                await old._call("GET", url, key)
            assert seen == [] and store.load("pins.json", {}) == {}  # inget skickat utan ägarens val
            store.save("settings.json", {"old_trust": True})
            assert await old._call("GET", url, key) == {"ok": 1} and seen == ["hemlig"]
            await site.stop()
            site2 = web.TCPSite(runner, "127.0.0.1", port, ssl_context=second); await site2.start()
            with pytest.raises(aiohttp.ServerFingerprintMismatch) as e:
                await old._call("GET", url, key)
            assert seen == ["hemlig"] and "bytt certifikat" in legacy.explain(e.value)
        await runner.cleanup()
    try:
        asyncio.run(main())
    finally:
        store.save("settings.json", {}); store.save("pins.json", {})

def test_turning_off_forgets_the_certificate():
    async def t(c, api, posts):
        store.save("pins.json", {"x": "00"})
        assert (await c.put("/api/settings", json={"old_trust": True})).status == 200 and store.load("pins.json", {})
        await c.put("/api/settings", json={"old_trust": False})
        assert store.load("pins.json", {}) == {}
        assert (await c.put("/api/settings", json={"old_trust": "ja"})).status == 400
    with_app(t)

def test_warnings():
    import inventory
    s = {"old": {"record": {"maintenanceStatus": {"engineOilLevelStatus": "LOW", "washerFluidLevelStatus": "NORMAL"}},
                 "shadow": {"vms": {"bulbStatus": {"lowBeamLeft": "OK", "stopAny": "FAILURE"}}}},
         "vehicle": {"statusAndWarnings": {"brake": "WARNING", "ok": False, "updatedAt": "2026-12-22T10:00:00Z"}}}
    assert inventory.warnings(s) == ["Oljenivå: låg", "Bromsljus: failure", "brake: warning"]
    assert inventory.warnings({"vehicle": {"statusAndWarnings": None}}) == [] and inventory.warnings({}) == []

def test_values_as_the_2022_car_sends_them():
    import inventory, monitor
    raw = {"record": {"battery": {"voltage": 142}, "maintenanceStatus": {"serviceWarningStatus": "SERVICE_WARNING_STATUS_NORMAL", "engineOilLevelStatus": "ENGINE_OIL_LEVEL_STATUS_NORMAL"}},
           "shadow": {"vrs": {"airbagStatus": {"srsStatus": "SRS_STATUS_NOT_DEPLOYED"}, "vehicleTyresStatus": {"driverFrontTyre": {"pressure": "NO_WARNING"}}},
                      "vms": {"bulbStatus": {"stopAny": "BULB_STATUS_NO_FAULT", "lowBeamLeft": "BULB_STATUS_FAULT"}}}}
    old = {k: legacy.readable(legacy.clean(v)) for k, v in raw.items()}
    assert inventory.warnings({"old": old}) == ["Halvljus vänster: fel"]
    old["shadow"]["vrs"]["vehicleTyresStatus"]["driverFrontTyre"]["pressure"] = "LOW"
    assert "Däck förarsidan fram: låg" in inventory.warnings({"old": old})
    rows = {r["name"]: r["value"] for g in inventory.inventory({"old": old})["groups"] for r in g["rows"]}
    assert rows["12 V spänning"] == "14.2 V".replace(".", ",") and rows["Krockkuddar"] == "inte utlösta"
    assert legacy.readable({"battery": {"voltage": 142, "chargeLevel": 0}})["battery"] == {"voltage": 14.2, "chargeLevel": None}
    assert legacy.readable({"battery": {"voltage": 8.0, "chargeLevel": 0}})["battery"]["chargeLevel"] == 0
    assert legacy.readable({"battery": {"voltage": 12.6}})["battery"]["voltage"] == 12.6

def test_preheat_without_extra_heat(server):
    async def t(old, state):
        await old.climate_start("V", "HIGH", 30, False)
        assert state["seen"][-1][2]["heatItems"] == []
        await old.climate_start("V")
        assert state["seen"][-1][2]["heatItems"] == ["ALL"]
    server(t)

def test_more_fields_without_false_warnings():
    import inventory
    s = {"old": {"record": {"battery": {"charge": "LEVEL_3", "energyLevel": "HIGH"}},
                 "shadow": {"vls": {"doorLockStatusDriver": "LOCKED"}, "vrs": {"seatBeltStatus": {"driver": {"fastened": False}}},
                            "vms": {"bulbStatus": {"trailerStopAny": "NO_FAULT", "multiple": False}}}}}
    rows = {r["name"]: r["value"] for g in inventory.inventory(s)["groups"] for r in g["rows"]}
    assert rows["Lås förardörr"] == "låst" and rows["Bälte förare"] == "nej" and rows["Släpvagnens bromsljus"] == "inget fel"
    assert inventory.warnings(s) == []

def test_standard_without_rear_window_uses_old_service_everywhere():
    async def t(c, api, posts):
        assert await (await c.get("/api/standard")).json() == {"rear": True, "heaters": [], "battery": False}
        assert (await c.put("/api/standard", json={"rear": False, "heaters": ["x"]})).status == 400
        assert await (await c.put("/api/standard", json={"rear": False, "heaters": ["steering_wheel"]})).json() == {"rear": False, "heaters": ["steering_wheel"], "battery": False}
        api.heats, api.heats_old = False, True
        await c.post("/api/start", json={"temp": 21}); await settle()
        assert api.calls == [("old_climate_start", "MEDIUM", 30, False), ("start_heaters", ["STEERING_WHEEL"])]
        assert "utan bakruta" in (await (await c.get("/api/heat")).json())["text"]
        # svarar inte den vägen värms bilen ändå, och det sägs
        api.calls.clear(); api.heats, api.heats_old = True, False
        api.data["climate"]["status"] = "INACTIVE"
        await c.post("/api/start", json={"temp": 17}); await settle()
        assert [x[0] for x in api.calls][:2] == ["old_climate_start", "start_conditioning"]
        assert "Bakrutan gick inte att välja bort" in (await (await c.get("/api/heat")).json())["text"]
    with_app(t, old=True)

def test_scheduled_times_follow_the_standard_unless_they_have_their_own():
    store.save("standard.json", {"rear": False, "heaters": ["defrost"]})
    std, own = {"rear": False, "heaters": ["defrost"], "battery": False}, {"rear": True, "heaters": ["front_left_seat"], "battery": False}
    assert scheduler.extras({}) == std and scheduler.extras({"heaters": []}) == std
    assert scheduler.extras({"heaters": ["front_left_seat"]}) == own
    assert scheduler.extras({"std": True, **own}) == std and scheduler.extras({"std": False, **own}) == own

def test_trials_of_newer_models_features_keep_the_code_out_of_the_log():
    async def t(c, api, posts):
        async def do(**b): return (await c.post("/api/cmd", json=b)).status
        assert await do(action="glovebox_lock", pin="12a4") == 400 and await do(action="glovebox_lock") == 400
        assert await do(action="glovebox_lock", pin="4711") == 200 and await do(action="glovebox_unlock") == 200
        assert await do(action="heat_level", temp=21, level=4) == 400 and await do(action="heat_level", temp=21, level=3) == 200
        assert api.calls == [("lock_glovebox", "4711"), ("unlock_glovebox",), ("start_conditioning", 21, 3)]
        assert "4711" not in json.dumps(store.load("log.json", []))
        async def light(vin): return {"status": "ON", "vin": "HEMLIGT"}
        api.get_light_charge = light
        got = await (await c.get("/api/extra?what=light")).json()
        assert "status: på" in " ".join(got["rows"]) and "HEMLIGT" not in str(got)
        assert (await c.get("/api/extra?what=x")).status == 400
        put = lambda **b: c.put("/api/tests", json=b)
        assert (await put(id="../x", name="X", ok=True)).status == 400
        assert (await (await put(id="vent", name="Vädra", ok=False)).json())["vent"]["ok"] is False
        assert store.load("log.json", [])[0]["text"] == "Prov, Vädra: hände inget"
        assert await (await put(id="vent", name="Vädra", ok=None)).json() == {}
    with_app(t)

def shows_schedule(api):
    """Låter bilen visa det schema som senast skickades."""
    async def travel(vin):
        got = [x[1] for x in api.calls if x[0] == "set_climate_schedule"]
        return {"schedules": got[-1:]}
    api.get_scheduled_travel = travel

def test_battery_is_heated_with_the_cabin_or_alone_but_never_over_an_own_schedule():
    async def t(c, api, posts):
        sent = lambda: [x for x in api.calls if x[0] == "set_climate_schedule"]
        shows_schedule(api)
        assert (await (await c.put("/api/standard", json={"battery": True})).json())["battery"] is True
        await c.post("/api/start", json={"temp": 21}); await settle()
        assert len(sent()) == 1 and sent()[0][1]["occurrence"] == "ONCE" and sent()[0][1]["batteryPreheating"] and not sent()[0][1]["preCondition"]
        assert "Lynk visar den i bilens schema" in (await (await c.get("/api/heat")).json())["text"]
        assert (await (await c.post("/api/heat/battery", json={})).json())["ok"] and len(sent()) == 2
        await c.post("/api/car/climate", json={"cabin": True, "battery": True, "time": "07:00", "occurrence": "DAILY"})
        r = await (await c.post("/api/heat/battery", json={})).json()
        assert not r["ok"] and "eget schema" in r["text"] and len(sent()) == 3
    with_app(t)

def test_battery_heating_that_the_car_does_not_show_is_told():
    async def t(c, api, posts):
        async def empty(vin): return {"schedules": []}
        async def down(vin): raise ConnectionError
        api.get_scheduled_travel = empty
        r = await (await c.post("/api/heat/battery", json={})).json()
        assert not r["ok"] and r["state"] == "no" and "syns inte" in r["text"]
        assert "EJ bekräftad" in store.load("log.json", [])[0]["text"] and "schedules" in store.load("log.json", [])[0]["text"]
        api.get_scheduled_travel = down
        r = await (await c.post("/api/heat/battery", json={})).json()
        assert not r["ok"] and r["state"] == "unknown"
        assert (await (await c.get("/api/heat/battery")).json())["state"] == "unknown"
    with_app(t)

def test_schedule_is_recognised_in_swedish_time_and_utc():
    from datetime import datetime
    local = datetime.now(scheduler.TZ).replace(hour=14, minute=5, second=0)
    assert scheduler.in_schedule("14:05", '{"startTime": "14:05"}') and not scheduler.in_schedule("14:05", None)
    assert scheduler.in_schedule("14:05", '{"at": "%s"}' % local.astimezone(scheduler.UTC).strftime("%Y-%m-%dT%H:%M:00Z"))

def test_battery_heating_is_followed_for_signs():
    class Car:
        soc = .9
        async def peek(self): store.save("last.json", {"charge": {"batteryState": {"stateOfCharge": self.soc}}})
    class Ha:
        def __init__(self, load): self.load, self.n, self.said = load, 0, []
        async def state(self, e):
            self.n += 1
            return {"state": str(200 if self.n <= 3 else self.load)}
        async def notify(self, text): self.said.append(text)
    async def go(load, soc):
        store.save("last.json", {"charge": {"batteryState": {"stateOfCharge": .9}}})
        ha, car = Ha(load), Car(); car.soc = soc
        await scheduler.follow_battery(car, ha, step=0)
        return ha.said[0]
    assert "1,8 kW mer" in asyncio.run(go(2000, .9))
    assert "från 90 till 87 %" in asyncio.run(go(210, .87))
    assert "inget tecken" in asyncio.run(go(210, .9))

def follow(c, monkeypatch, temp=21, minutes=20):
    """Följer värmen utan att vänta på riktigt. Svaren från bilen läses av fyra minuter åt gången."""
    clock, said = [0.0], []
    real = asyncio.sleep
    async def quickly(s): clock[0] += s; await real(0)
    monkeypatch.setattr(scheduler, "asyncio", type("A", (), {**{k: getattr(asyncio, k) for k in dir(asyncio) if not k.startswith("__")}, "sleep": staticmethod(quickly)}))
    monkeypatch.setattr(scheduler, "time", type("T", (), {"time": staticmethod(lambda: clock[0]), "monotonic": staticmethod(lambda: clock[0])}))
    async def notify(text): said.append(text)
    return clock, said, scheduler.warm(c.app_car, temp, notify, minutes)

def test_heat_that_dies_early_is_started_again(monkeypatch):
    async def t(c, api, posts):
        clock, said, job = follow(c, monkeypatch)
        peek, seen = c.app_car.peek, []
        async def look():
            seen.append(clock[0])
            if len(seen) == 2: api.data["climate"]["status"] = "INACTIVE"
            return await peek()
        c.app_car.peek = look
        await job
        assert [x[0] for x in api.calls].count("start_conditioning") == 2
        assert any("i förtid" in x and "igång igen" in x for x in said)
        assert "stängdes av i förtid" in str(store.load("log.json", []))
        assert clock[0] <= 20 * 60 + 200  # schemaläggaren i bakgrunden flyttar också klockan
    with_app(t)

def test_heat_is_left_alone_when_done_unlocked_or_taken_over(monkeypatch):
    def case(change, taken=False):
        async def t(c, api, posts):
            _, said, job = follow(c, monkeypatch)
            peek = c.app_car.peek
            async def look():
                api.data["climate"].update(change)
                return None if taken else await peek()
            c.app_car.peek = look
            await job
            assert [x[0] for x in api.calls].count("start_conditioning") == 1
            assert not any("i förtid" in x for x in said)
        with_app(t)
    case({"status": "INACTIVE", "interiorTemperature": 19.4})
    case({"status": "DISABLED_UNLOCKED_CAR"})
    case({"status": "INACTIVE", "updatedAt": "1969-12-22T20:00:00+00:00"})  # gammalt värde
    case({}, taken=True)

def test_stop_ends_the_following():
    async def t(c, api, posts):
        await c.post("/api/start", json={"temp": 21})
        await c.post("/api/stop", json={})
        await asyncio.sleep(.05)
        assert not c.app["tasks"]
    with_app(t)

def test_schedule_takes_the_other_path_when_it_is_not_shown():
    async def t(c, api, posts):
        async def travel(vin):
            return {"schedules": [x[1] for x in api.calls if x[0] == "set_climate_schedule_direct"]}
        api.get_scheduled_travel = travel
        r = await (await c.post("/api/heat/battery", json={})).json()
        assert r["ok"] and [x[0] for x in api.calls] == ["set_climate_schedule", "set_climate_schedule_direct"]
        assert "andra vägen" in str(store.load("log.json", []))
        await c.post("/api/car/climate", json={"cabin": True, "battery": True, "time": "07:00", "occurrence": "DAILY"})
        assert "Lynk visar tiden" in store.load("log.json", [])[0]["text"]
    with_app(t)

def test_chosen_seats_use_the_old_service_when_it_answers():
    async def t(c, api, posts):
        api.heats_old = True
        assert await scheduler.preheat(c.app_car, 21, wait=0, heaters=["front_left_seat"])
        assert api.calls[0] == ("old_climate_start", "MEDIUM", 30, True)
        assert ("start_heaters", ["FRONT_LEFT_SEAT"]) in api.calls
        assert "all extra värme" in str(store.load("log.json", []))
    with_app(t, old=True)

def test_battery_heating_without_cable_says_so():
    async def t(c, api, posts):
        async def empty(vin): return {"schedules": []}
        api.get_scheduled_travel = empty
        store.save("last.json", {"charge": {"batteryState": {"status": "DISCONNECTED"}}})
        assert "Laddkabeln sitter inte i" in (await (await c.post("/api/heat/battery", json={})).json())["text"]
    with_app(t)
