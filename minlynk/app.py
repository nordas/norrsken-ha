import asyncio, hmac, logging, os, re, uuid
from datetime import date
from pathlib import Path
import aiohttp
from aiohttp import web
from car import Car, NotLoggedIn
from lynk.api import LynkCoAPI, redact
import route
import scheduler, store

STATIC = Path(__file__).parent / "static"

@web.middleware
async def auth(request, handler):
    if request.path.startswith("/api/"):
        given = request.headers.get("X-App-Key", "")
        if not hmac.compare_digest(given.encode(), request.app["key"].encode()):
            await asyncio.sleep(1)
            return web.json_response({"error": "fel appkod"}, status=401)
    try:
        return await handler(request)
    except web.HTTPException:
        raise
    except NotLoggedIn:
        return web.json_response({"error": "Inte inloggad hos Lynk. Tryck på kugghjulet."}, status=409)
    except (ValueError, KeyError, TypeError):
        return web.json_response({"error": "ogiltig förfrågan"}, status=400)
    except Exception as e:
        logging.exception("fel")
        return web.json_response({"error": f"Lynk & Co svarar inte ({type(e).__name__})"}, status=502)

def temp_of(body):
    t = int(body.get("temp", 21))
    if not 15 <= t <= 28:
        raise ValueError
    return t

HEATERS = {"steering_wheel", "front_left_seat", "front_right_seat"}

def heaters_of(body):
    h = body.get("heaters", [])
    if not isinstance(h, list) or not set(h) <= HEATERS:
        raise ValueError
    return h

def record_trip(s):
    """Sparar en avläsning när mätarställningen ändrats. Ingen bakgrundspollning."""
    odo = (((s.get("meta") or {}).get("vehicle")) or {}).get("odometer")
    if odo is None:
        return
    log = store.load("trips.json", [])
    if log and log[0]["odo"] == odo:
        return
    log.insert(0, {"date": date.today().isoformat(), "odo": odo,
                   "fuel": (((s.get("fuel") or {}).get("fuelState")) or {}).get("percentageOfRemainingFuel"),
                   "soc": (((s.get("charge") or {}).get("batteryState")) or {}).get("stateOfCharge")})
    store.save("trips.json", log[:100])

async def status(r):
    s = await r.app["car"].status()
    record_trip(s)
    return web.json_response(s)

async def trips(r):
    return web.json_response(store.load("trips.json", []))

COMMANDS = {"lock": "lock_door", "unlock": "unlock_door", "flash": "flash_lights",
            "charge_start": "start_charging", "charge_stop": "stop_charging"}

async def cmd(r):
    action = (await r.json())["action"]
    car = r.app["car"]
    await car.command(COMMANDS[action])
    result = {"ok": True, "confirmed": False}
    if action in ("lock", "unlock"):
        want = "LOCKED" if action == "lock" else "UNLOCKED"
        for _ in range(4):
            await asyncio.sleep(r.app["verify"])
            got = ((await car.vehicle_data()).get("centralLock") or {}).get("status")
            if got == want:
                result["confirmed"] = True
                break
    scheduler.note(f"{action}: " + ("bekräftad" if result["confirmed"] else "skickad, inte bekräftad"))
    return web.json_response(result)

async def chargers(r):
    s = await r.app["car"].status()
    p = (((s.get("location") or {}).get("vehicleLocation")) or {}).get("coordinates") or {}
    if p.get("latitude") is None:
        return web.json_response([])
    here = (p["latitude"], p["longitude"])
    found = await route.pois(r.app["http"], "charging_station", [here], 15000)
    for c in found:
        c["km"] = round(route.km(here, (c["lat"], c["lon"])), 1)
    return web.json_response(sorted(found, key=lambda c: c["km"])[:15])

async def start(r):
    temp = temp_of(await r.json())
    heaters = heaters_of(await r.json())
    task = asyncio.create_task(scheduler.preheat(r.app["car"], temp, heaters=heaters))
    r.app["tasks"].add(task); task.add_done_callback(r.app["tasks"].discard)
    return web.json_response({"ok": True})

async def stop(r):
    await r.app["car"].stop()
    for t in list(r.app["tasks"]):
        t.cancel()
    return web.json_response({"ok": True})

async def locate(r):
    await r.app["car"].locate()
    return web.json_response({"ok": True})

async def raw(r):
    return web.json_response(redact(await r.app["car"].status()))

async def plan(r):
    b = await r.json()
    s = await r.app["car"].status()
    fuel = (s.get("fuel") or {}).get("fuelState") or {}
    batt = (s.get("charge") or {}).get("batteryState") or {}
    pos = ((s.get("location") or {}).get("vehicleLocation") or {}).get("coordinates") or {}
    pct, rng = fuel.get("percentageOfRemainingFuel"), fuel.get("remainingRange")
    factor = min(max(float(b.get("factor", 80)), 50), 110) / 100
    if not pos.get("latitude") or not pct or not rng:
        return web.json_response({"error": "bilen lämnar inte position och bränsleräckvidd"}, status=409)
    now_km = (float(rng) + float(batt.get("remainingRange") or 0)) * factor
    full_km = float(rng) / float(pct) * factor
    try:
        result = await route.plan(r.app["http"], (pos["latitude"], pos["longitude"]), str(b["to"]), now_km, full_km)
    except LookupError as e:
        return web.json_response({"error": str(e)}, status=404)
    return web.json_response({**result, "range_km": round(now_km)})

async def limit(r):
    percent = int((await r.json())["percent"])
    if not 50 <= percent <= 100:
        raise ValueError
    got = await r.app["car"].set_limit(percent)
    ok = got == percent
    scheduler.note(f"Laddgräns {percent} %: " + ("bekräftad av bilen" if ok else f"EJ bekräftad (bilen visar {got})"))
    return web.json_response({"ok": ok, "value": got})

async def login_start(r):
    url, verifier, _ = LynkCoAPI.generate_auth_url()
    r.app["login"]["verifier"] = verifier
    return web.json_response({"url": url})

async def login_finish(r):
    code = LynkCoAPI.extract_code_from_url(str((await r.json())["url"]).strip())
    verifier = r.app["login"].get("verifier")
    if not code or not verifier:
        return web.json_response({"error": "Hämta länken först och klistra in hela msauth-adressen."}, status=400)
    t = await LynkCoAPI.exchange_code(r.app["http"], code, verifier)
    if not t:
        return web.json_response({"error": "Inloggningen misslyckades, börja om."}, status=400)
    device = str(uuid.uuid4())
    api = LynkCoAPI(r.app["http"], t["access_token"], t["refresh_token"], device)
    if not await api.validate_session():
        return web.json_response({"error": "Sessionen godkändes inte."}, status=400)
    store.save("tokens.json", {"access": api.access_token, "refresh": api.refresh_token, "device": device})
    r.app["car"].load()
    return web.json_response({"ok": True})

async def get_photo(r):
    p = store.DATA / "bil.jpg"
    return web.FileResponse(p, headers={"Cache-Control": "no-store"}) if p.exists() else web.Response(status=204)

async def put_photo(r):
    data = await r.read()
    if not data.startswith(b"\xff\xd8"):
        raise ValueError
    store.DATA.mkdir(parents=True, exist_ok=True)
    (store.DATA / "bil.jpg").write_bytes(data)
    return web.json_response({"ok": True})

async def jobs(r):
    return web.json_response({"jobs": store.load("jobs.json", []), "log": store.load("log.json", [])})

async def add_job(r):
    b = await r.json()
    if not re.fullmatch(r"([01]\d|2[0-3]):[0-5]\d", b["time"]):
        raise ValueError
    days = sorted({int(d) for d in b.get("days", []) if 0 <= int(d) <= 6})
    when = date.fromisoformat(b["date"]).isoformat() if b.get("date") else None
    lead = int(b.get("lead", 20))
    if not 5 <= lead <= 60 or not (days or when):
        raise ValueError
    items = store.load("jobs.json", [])
    items.append({"id": uuid.uuid4().hex[:8], "time": b["time"], "days": days, "date": when,
                  "lead": lead, "temp": temp_of(b), "heaters": heaters_of(b), "enabled": True})
    store.save("jobs.json", items)
    return web.json_response({"ok": True})

async def toggle_job(r):
    enabled = bool((await r.json())["enabled"])
    items = store.load("jobs.json", [])
    for j in items:
        if j["id"] == r.match_info["id"]:
            j["enabled"] = enabled
    store.save("jobs.json", items)
    return web.json_response({"ok": True})

async def del_job(r):
    store.save("jobs.json", [j for j in store.load("jobs.json", []) if j["id"] != r.match_info["id"]])
    return web.json_response({"ok": True})

async def index(r):
    return web.FileResponse(STATIC / "index.html")

async def lifecycle(app):
    async with aiohttp.ClientSession() as session:
        app["http"] = session
        app["car"] = app.get("car") or Car(session)
        loop = asyncio.create_task(scheduler.run(app["car"]))
        yield
        loop.cancel()

def make_app(key, car=None):
    app = web.Application(middlewares=[auth])
    app["key"], app["tasks"], app["login"] = key, set(), {}
    app["verify"] = 8
    if car:
        app["car"] = car
    app.cleanup_ctx.append(lifecycle)
    app.add_routes([web.get("/", index), web.get("/api/status", status), web.post("/api/start", start),
                    web.post("/api/stop", stop), web.post("/api/locate", locate), web.post("/api/limit", limit), web.get("/api/photo", get_photo), web.post("/api/photo", put_photo),
                    web.post("/api/login/start", login_start), web.post("/api/login/finish", login_finish),
                    web.post("/api/route", plan), web.get("/api/raw", raw), web.get("/api/jobs", jobs), web.post("/api/jobs", add_job),
                    web.delete("/api/jobs/{id}", del_job), web.patch("/api/jobs/{id}", toggle_job),
                    web.post("/api/cmd", cmd), web.get("/api/trips", trips), web.get("/api/chargers", chargers),
                    web.static("/vendor", STATIC / "vendor"), web.static("/img", STATIC / "img")])
    return app

if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    key = os.environ.get("APP_KEY") or store.load("options.json", {}).get("app_key", "")
    if len(key) < 10:
        raise SystemExit("Sätt APP_KEY till minst 10 tecken.")
    web.run_app(make_app(key), port=int(os.environ.get("PORT", 8420)))
