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
        assert api.calls == [("close_sunroof",), ("start_heaters", ["defrost"]), ("old_engine_start", 5), ("old_climate_start", "LOW", 20)]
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
