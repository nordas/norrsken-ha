import asyncio, time
import aiohttp
import fake, ha as hass, scheduler, store, vakt
from lynk import legacy
from test_allt import Api, jwt
from test_minlynk import data, notices, settle, with_app  # noqa: F401  (data är en autouse-fixture)

def seen(**kw):
    return {"lock": "LOCKED", "open": [], "drive": False, "alarm": None, "pos": [67.13, 20.66], **kw}

def test_guard_starts_after_two_equal_readings_and_reports_each_kind_once():
    g = {**vakt.load(), "on": True}
    g, found = vakt.step(g, seen(lock="UNLOCKED")); assert g["state"] == "waiting" and not found
    g, _ = vakt.step(g, seen()); assert g["base"] is None
    g, _ = vakt.step(g, seen()); assert g["state"] == "guarding"
    calm = g
    for now, text in ((seen(lock="UNLOCKED"), "upplåst"), (seen(open=["baklucka"]), "baklucka är öppen"), (seen(drive=True), "körläge"),
                      (seen(pos=[67.14, 20.66]), "flyttats 1,1 km"), (seen(alarm="ALARM_TRIGGERED"), "larm")):
        g, found = vakt.step(calm, now)
        assert len(found) == 1 and text in found[0] and g["base"] is None
        assert vakt.step(g, now)[1] == []  # samma sak larmas inte igen
    for now in (seen(pos=[67.1305, 20.66]), seen(pos=None), seen(alarm="ARMED")):
        g, found = vakt.step(calm, now); assert not found and g["state"] == "guarding" and g["base"]["pos"]

def test_guard_notifies_phone_and_buttons_work_once():
    async def t(c, api, posts):
        assert (await c.put("/api/guard", json={"on": True})).status == 400  # ingen telefon vald
        store.save("settings.json", {"notify": "mobile_app_iphone"})
        assert (await (await c.put("/api/guard", json={"on": True})).json())["state"] == "waiting"
        await settle(); vakt.save({**vakt.load(), "base": None, "prev": None})
        ha, look = c.server.app["ha"], lambda: vakt.look(c.app_car, c.server.app["ha"], scheduler.note)
        api.data["vehicle"]["centralLock"]["status"] = "LOCKED"
        await look(); await look()
        assert (await (await c.get("/api/guard")).json())["state"] == "guarding"
        api.data["doors"]["trunkStatus"] = "OPEN"
        await look()
        sent = [b for p, b in posts if p == "services/notify/mobile_app_iphone"][-1]
        assert "baklucka är öppen" in sent["message"] and [a["title"] for a in sent["data"]["actions"]] == ["Blinka och tuta", "Lås"]
        code = sent["data"]["actions"][0]["action"]
        assert ha.answer("MINLYNK_fel") is None and ha.answer(code) == "find" and ha.answer(code) is None
        assert ha.answer(sent["data"]["actions"][1]["action"]) is None  # samma notis, redan besvarad
        # en upplåsning från appen är inget larm
        api.data["doors"]["trunkStatus"] = "CLOSED"
        await look(); await look(); n = len(notices(posts))
        await c.post("/api/cmd", json={"action": "unlock"}); await settle(); await look()
        assert not [x for x in notices(posts)[n:] if "Vaktläget" in x]
    with_app(t)

def test_guard_says_once_when_it_cannot_see_the_car():
    async def t(c, api, posts):
        vakt.save({**vakt.load(), "on": True})
        async def taken(): return None
        c.app_car.watch = taken
        for _ in range(6): await vakt.look(c.app_car, c.server.app["ha"], scheduler.note)
        assert len([x for x in notices(posts) if "ser inte bilen" in x]) == 1 and vakt.load()["state"] == "paused"
    with_app(t)

ME = {"X-App-Key": "", "X-Remote-User-Groups": "system-admin", "X-Remote-User-Id": "jag"}

def test_only_the_owner_unlocks_with_one_tap(monkeypatch):
    monkeypatch.setattr(hass.HA, "retry", .05)
    async def t(c, api, posts):
        store.save("settings.json", {"notify": "mobile_app_iphone"})
        c.app["supervisor"] = "127.0.0.1"
        api.data["vehicle"]["centralLock"]["status"] = "LOCKED"
        assert (await c.put("/api/key", json={"on": True}, headers={**ME, "X-Remote-User-Id": ""})).status == 400
        assert (await c.put("/api/key", json={"on": True})).status == 400  # utanför Home Assistant går det inte att veta vem det är
        assert (await (await c.put("/api/key", json={"on": True}, headers=ME)).json())["direct"] is True
        assert "jag" not in await (await c.get("/api/settings")).text()
        await c.put("/api/settings", json={"key_user": "tjuv", "notify": "mobile_app_iphone"})
        await settle()
        for user in ("tjuv", None, ""):
            fake.PRESS.put_nowait({"kommando": "las_upp", "user": user}); await settle()
            assert not api.calls and "Bara den som" in notices(posts)[-1]
        fake.PRESS.put_nowait({"kommando": "las_upp", "user": "jag"}); await settle()
        assert api.calls == [("unlock_door",)] and "upplåst" in notices(posts)[-1]
        # en äldre installation har nyckeln på men ingen ägare: då låser ingen upp
        store.save("settings.json", {**hass.settings(), "key_user": ""})
        for user in (None, "", "jag"):
            fake.PRESS.put_nowait({"kommando": "las_upp", "user": user}); await settle()
        assert len(api.calls) == 1
    with_app(t)

def test_locks_by_itself_once_when_everything_is_closed():
    async def t(c, api, posts):
        store.save("settings.json", {"notify": "mobile_app_iphone"})
        api.data["vehicle"]["centralLock"]["status"] = "UNLOCKED"
        async def read(minutes):
            seen = store.load("seen.json", {})
            if seen.get("since"): store.save("seen.json", {**seen, "since": time.time() - minutes * 60})
            await c.app_car.status(); await settle()
        await read(0); await read(5); assert not api.calls  # avstängt från början
        assert (await c.put("/api/settings", json={"autolock": True, "notify": "mobile_app_iphone"})).status == 200
        api.data["doors"]["trunkStatus"] = "OPEN"; await read(5); assert not api.calls
        api.data["doors"]["trunkStatus"] = "CLOSED"; api.data["vehicle"]["driveModeEnabled"] = True; await read(5); assert not api.calls
        api.data["vehicle"]["driveModeEnabled"] = False; await read(0); assert not api.calls
        await read(5); assert api.calls == [("lock_door",)] and "Den är låst nu" in notices(posts)[-1]
        api.data["vehicle"]["centralLock"]["status"] = "UNLOCKED"; store.save("seen.json", {**store.load("seen.json", {}), "problem": ["olåst"], "autolock": True, "since": time.time()})
        await read(9); assert len(api.calls) == 1  # upplåst igen vid samma tillfälle: inga fler försök
    with_app(t)

def test_locks_when_walking_away_but_not_while_a_door_is_open(monkeypatch):
    monkeypatch.setattr(hass.HA, "retry", .05)
    async def t(c, api, posts):
        store.save("settings.json", {"notify": "mobile_app_iphone"}); c.app["supervisor"] = "127.0.0.1"
        await c.put("/api/key", json={"on": True}, headers=ME); await settle()
        api.data["vehicle"]["centralLock"]["status"] = "UNLOCKED"
        api.data["doors"]["trunkStatus"] = "OPEN"
        fake.PRESS.put_nowait("ga"); await settle(); await settle()
        assert not api.calls and "inte låst" in notices(posts)[-1]
        api.data["doors"]["trunkStatus"] = "CLOSED"
        fake.PRESS.put_nowait("ga"); await settle()
        assert api.calls == [("lock_door",)] and "Du gick från bilen" in notices(posts)[-1]
        fake.PRESS.put_nowait("ga"); await settle(); assert len(api.calls) == 1  # redan låst
    with_app(t)

def test_the_car_is_woken_but_not_too_often():
    async def t(c, api, posts):
        n = []
        async def locate(): n.append(1)
        c.app_car.locate = locate
        assert [(await (await c.post("/api/wake", json={})).json())["ok"] for _ in range(3)] == [True, False, False]
        await settle(); assert len(n) == 1
        await c.post("/api/cmd", json={"action": "lock"}); await settle()
        assert "väckt" in store.load("log.json", [])[0]["text"]
        c.app["woken"] = float("-inf"); store.save("last.json", {"vehicle": {"driveModeEnabled": True}})
        assert (await (await c.post("/api/wake", json={})).json())["ok"] is False
    with_app(t)

def test_key_script_asks_the_phone_and_never_unlocks_by_itself(monkeypatch):
    monkeypatch.setattr(hass.HA, "retry", .05)
    async def t(c, api, posts):
        store.save("settings.json", {"notify": "mobile_app_iphone"}); c.app["supervisor"] = "127.0.0.1"
        api.data["vehicle"]["centralLock"]["status"] = "LOCKED"
        assert (await (await c.put("/api/key", json={"on": True}, headers=ME)).json())["key"] is True
        assert any(p == "config/script/config/min_lynk_nyckel" for p, _ in posts)
        await settle(); fake.PRESS.put_nowait("nyckel"); await settle()
        assert api.calls == [("request_location",)]; api.calls.clear()  # bilen väcks medan frågan läses
        a = [b for p, b in posts if p == "services/notify/mobile_app_iphone"][-1]["data"]["actions"][0]
        assert a["title"] == "Lås upp" and a["authenticationRequired"] is True
        fake.PRESS.put_nowait({"action": "MINLYNK_gissning"}); await settle(); assert not api.calls
        fake.PRESS.put_nowait({"action": a["action"]}); await settle()
        assert api.calls == [("unlock_door",)] and "upplåst" in notices(posts)[-1]
        fake.PRESS.put_nowait({"action": a["action"]}); await settle(); assert len(api.calls) == 1
        assert a["action"] not in str(store.load("log.json", []))
        await c.put("/api/key", json={"on": False})
        assert ("DELETE config/script/config/min_lynk_nyckel", None) in posts
    with_app(t)

def test_alarm_is_read_only_with_a_key_that_is_still_valid():
    async def go():
        old, asked = legacy.Legacy(None, Api()), []
        async def call(method, url, headers, body=None): asked.append(url); return {"vls": {"alarmStatusData": "ARMED"}}
        old._call = call
        assert await old.alarm("V") is None and not asked
        old.token = jwt(time.time() + 3600)
        assert await old.alarm("V") == "ARMED" and len(asked) == 1
    asyncio.run(go())

def test_charge_start_is_retried_and_the_outcome_is_notified():
    async def t(c, api, posts):
        async def run(statuses, action):
            left = list(statuses)
            async def state(vin): return {"batteryState": {"status": left.pop(0) if len(left) > 1 else left[0]}}
            api.get_charge_state = state; api.calls.clear(); n = len(notices(posts))
            assert (await (await c.post("/api/cmd", json={"action": action})).json())["pending"]
            await settle()
            got = await (await c.get("/api/charging")).json()
            assert got["text"] in notices(posts)[-1] and len(notices(posts)) == n + 1
            return got["state"], got["text"], [x[0] for x in api.calls].count("start_charging")
        assert await run(["CONNECTED"], "charge_start") == ("failed", "Bilen laddar inte efter 3 försök.", 3)
        assert await run(["CONNECTED"] * 6 + ["CHARGING"], "charge_start") == ("ok", "Bilen laddar.", 2)
        assert await run(["DISCONNECTED"], "charge_start") == ("failed", "Laddkabeln är inte ansluten.", 1)
        assert await run(["CHARGING"], "charge_stop") == ("failed", "Bilen laddar fortfarande. Den lydde varken stoppet eller laddschemat.", 0)
        assert await run(["CHARGING", "CONNECTED"], "charge_stop") == ("ok", "Bilen laddar inte.", 0)
    with_app(t)

def test_every_command_notifies_once_unless_switched_off():
    async def t(c, api, posts):
        async def send(action):
            n = len(notices(posts)); await c.post("/api/cmd", json={"action": action}); await settle(); return notices(posts)[n:]
        assert await send("lock") == ["Bilen är låst."]
        assert "Lynk tog emot" in (await send("windows_close"))[0]
        assert await send("flash") == []
        async def no(vin): raise aiohttp.ClientResponseError(None, (), status=409, message="NEJ")
        api.flash_lights = no
        assert (await send("flash"))[0].startswith("Det gick inte. Blinka")
        store.save("settings.json", {"results": False})
        assert await send("lock") == [] and await send("flash") == []
    with_app(t)

def test_refused_heat_is_tried_three_times():
    async def t(c, api, posts):
        n = []
        async def no(vin, temp): n.append(1); raise aiohttp.ClientResponseError(None, (), status=500, message="X")
        api.start_conditioning = no; api.data["climate"]["status"] = "INACTIVE"
        assert await scheduler.preheat(c.app_car, 21, wait=0, notify=c.server.app["ha"].notify) is False
        assert len(n) == 3 and len(notices(posts)) == 1
    with_app(t)
