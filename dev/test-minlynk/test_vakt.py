import asyncio, time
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

def test_key_script_asks_the_phone_and_never_unlocks_by_itself(monkeypatch):
    monkeypatch.setattr(hass.HA, "retry", .05)
    async def t(c, api, posts):
        store.save("settings.json", {"notify": "mobile_app_iphone"})
        api.data["vehicle"]["centralLock"]["status"] = "LOCKED"
        assert (await (await c.put("/api/key", json={"on": True})).json())["key"] is True
        assert any(p == "config/script/config/min_lynk_nyckel" for p, _ in posts)
        await settle(); fake.PRESS.put_nowait("nyckel"); await settle()
        assert not api.calls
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

def test_log_says_whether_the_car_obeyed_the_charge_command():
    async def t(c, api, posts):
        for status, action, text in (("CHARGING", "charge_stop", "Stoppa laddning: bilen laddar fortfarande, så den lydde inte"),
                                     ("CONNECTED", "charge_stop", "Stoppa laddning: bekräftad, bilen laddar inte"),
                                     ("CHARGING", "charge_start", "Starta laddning: bekräftad, bilen laddar")):
            async def state(vin): return {"batteryState": {"status": status}}
            api.get_charge_state = state
            assert (await c.post("/api/cmd", json={"action": action})).status == 200
            await settle()
            assert text in str(store.load("log.json", []))
    with_app(t)
