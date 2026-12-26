import asyncio, csv, hmac, io, json, logging, math, os, re, time, uuid
from datetime import date, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
import aiohttp
from aiohttp import web
from car import Car, NotLoggedIn, why
from ha import HA, KEY, SCRIPTS, check_settings, number, settings
from lynk.api import LynkCoAPI, LynkCoAuthError, redact
from lynk.legacy import LegacyError
import live as livecards
import battery, charge, diagnos, inventory, monitor, prices, route, scheduler, store, vakt, volt

STATIC = Path(__file__).parent / "static"
VERSION = re.search(r'^version: "(.+)"', (Path(__file__).parent / "config.yaml").read_text(), re.M).group(1)

class UserError(ValueError):
    """Fel som ska visas ordagrant för användaren."""

SUPERVISOR = "172.30.32.2"  # avsändaren när appen öppnas inne i Home Assistant

def ha_admin(request):
    """Sant när Home Assistant intygar en inloggad administratör. Supervisor sätter rubriken själv och rensar bort klientens."""
    return (request.remote == request.app["supervisor"]
            and "system-admin" in request.headers.get("X-Remote-User-Groups", "").split(","))

def tickets(key):
    """Passersedlar till hämtningen från Lynks dataportal. De gäller den här timmen och förra, och bara för att lämna in diagnosen."""
    hour = int(time.time() // 3600)
    return [hmac.new(key.encode(), f"diagnos {h}".encode(), "sha256").hexdigest() for h in (hour, hour - 1)]

def has_ticket(request):
    given = request.headers.get("X-Ticket", "").encode()
    return (request.method, request.path) == ("POST", "/api/diagnos") and any(hmac.compare_digest(given, t.encode()) for t in tickets(request.app["key"]))

@web.middleware
async def auth(request, handler):
    if request.path.startswith("/api/") and not ha_admin(request) and not has_ticket(request):
        given = request.headers.get("X-App-Key", "")
        if not hmac.compare_digest(given.encode(), request.app["key"].encode()):
            if given or "X-Ticket" in request.headers:
                await asyncio.sleep(1)
            return web.json_response({"error": "fel appkod"}, status=401)
    try:
        return await handler(request)
    except web.HTTPException:
        raise
    except NotLoggedIn:
        return web.json_response({"error": "Inte inloggad hos Lynk. Tryck på kugghjulet."}, status=409)
    except LynkCoAuthError:
        return web.json_response({"error": "Inte inloggad hos Lynk längre. Logga in igen under Profil."}, status=409)
    except aiohttp.ClientResponseError as e:
        logging.warning("Lynk & Co svarade %s på %s", e.status, request.path)
        return web.json_response({"error": why(e) + "."}, status=502)
    except (UserError, LegacyError) as e:
        return web.json_response({"error": str(e)}, status=400)
    except (ValueError, KeyError, TypeError) as e:
        if request.method == "GET":  # inget fel i det användaren skrev
            logging.exception("fel")
            return web.json_response({"error": f"Min Lynk kunde inte tolka svaret från Lynk & Co ({type(e).__name__}: {e})"[:200]}, status=502)
        return web.json_response({"error": "ogiltig förfrågan"}, status=400)
    except Exception as e:
        logging.exception("fel")
        return web.json_response({"error": f"Lynk & Co svarar inte ({type(e).__name__})"}, status=502)

def temp_of(body):
    t = int(body.get("temp", 21))
    if not 15 <= t <= 28:
        raise ValueError
    return t

HEATERS = {"steering_wheel", "front_left_seat", "front_right_seat", "defrost"}

def heaters_of(body):
    h = body.get("heaters", [])
    if not isinstance(h, list) or not set(h) <= HEATERS:
        raise ValueError
    return h

def extras_of(body):
    """Vad som värms utöver kupén: {"rear", "heaters", "battery"}."""
    return {"rear": body.get("rear") is not False, "heaters": heaters_of(body), "battery": body.get("battery") is True}

async def get_standard(r):
    return web.json_response(scheduler.standard())

async def put_standard(r):
    store.save("standard.json", extras_of(await r.json()))
    return await get_standard(r)

TRIPS = 3000

def observer(app):
    """Körs efter varje lyckad avläsning: journal, larm, låsning och entiteter i Home Assistant."""
    ha = app["ha"]

    async def on_status(s):
        rows = store.load("trips.json", [])
        row = monitor.trip(rows, s, datetime.now(scheduler.TZ))
        now = monitor.summary(s)
        before = store.load("seen.json", {})
        parked = before.get("parked")
        if row and not monitor.driving(s):  # resan skrivs när den är slut, inte en rad per avläsning
            if parked and rows and parked["odo"] == rows[0]["odo"]:
                row["start"] = {k: parked[k] for k in ("soc", "liters")}
            store.save("trips.json", [row, *rows][:TRIPS])
            scheduler.spawn(ha.tasks, price_trip(app, row["odo"]))
        odo = monitor.dig(s, "meta", "vehicle", "odometer")
        now["parked"] = parked if monitor.driving(s) or odo is None else {"odo": odo, "soc": now["soc"], "liters": monitor.liters(s)}
        found = monitor.events(before, now, time.time())
        versions = store.load("software.json", [])
        new = monitor.software_change(versions, s, date.today().isoformat())
        if new:
            store.save("software.json", [new, *versions])
            if versions:
                found.append(f"Bilens mjukvara är uppdaterad från {versions[0]['version']} till {new['version']}.")
        if now["charge"] == "CHARGING":
            fields, known = inventory.charge_fields(s), store.load("laddfalt.json", [])
            if set(fields) - set(known):
                store.save("laddfalt.json", sorted({*known, *fields}))
                scheduler.note("Bilen lämnar vid laddning: " + ", ".join(f"{k} = {v:g}" for k, v in fields.items())[:200])
        due, text = monitor.service(s)
        now["service"] = before.get("service", False) if due is None else due
        if due and not before.get("service"):
            found.append(text)
        weak = volt.remember(s)
        if weak:
            found.append(weak)
        now["autolock"] = bool(now["problem"]) and before.get("autolock", False)
        if settings()["autolock"] and not now["autolock"] and monitor.forgotten(now, time.time()):
            now["autolock"] = now["warned"] = True  # en gång per tillfälle, i stället för larmet
            found = [x for x in found if "olåst" not in x]
            scheduler.spawn(ha.tasks, lock_up(app, "Bilen var olåst."))
        store.save("seen.json", now)
        for text in found:
            scheduler.note(text)
        scheduler.spawn(ha.tasks, tell(ha, found if settings()["alerts"] else [], s))
    return on_status

async def price_trip(app, odo):
    """Sparar dagens pris på el och bensin vid resan, så att kostnaden inte ändras i efterhand."""
    power = number(await app["ha"].state(settings()["price"]))
    try:
        listed = await prices.petrol(app["http"])
    except Exception as e:
        logging.warning("bensinpris till resan: %s", type(e).__name__)
        listed = None
    rows = store.load("trips.json", [])
    for x in rows:
        if x["odo"] == odo:
            x.update(power=power, petrol=listed and round(listed["price"] + prices.STAFFED, 2))
    store.save("trips.json", rows)

async def lock_up(app, why_):
    """Låser utan att någon tryckt. Utfallet blir en notis, med en knapp om det inte gick."""
    try:
        await run_cmd(SimpleNamespace(app=app), {"action": "lock"}, quiet=True)
        await asyncio.wait({app["confirm"]["task"]})
        ok = app["confirm"]["state"] == "confirmed"
    except Exception as e:
        logging.warning("låser själv: %s", type(e).__name__)
        ok = False
    if ok:
        await app["ha"].notify(f"{why_} Den är låst nu.")
    else:
        await app["ha"].ask(f"{why_} Appen försökte låsa, men bilen har inte bekräftat.", ("lock",), minutes=60)

AWAY = 90  # sekunder att kliva ur på
AWAY_TRIES = 40

async def walk_away(app):
    """Väntar tills alla dörrar är stängda och låser sedan. Avbryts om bilen körs igen."""
    await asyncio.sleep(AWAY * app["pace"])
    for _ in range(AWAY_TRIES):
        try:
            s = await app["car"].status(quick=True)
        except Exception as e:
            logging.warning("lås när jag går: %s", type(e).__name__)
            s = {}
        if monitor.driving(s) or monitor.lock(s) == "LOCKED":
            return
        if s.get("doors") and monitor.lock(s) == "UNLOCKED" and not monitor.opened(s):
            return await lock_up(app, "Du gick från bilen.")
        await asyncio.sleep(15 * app["pace"])
    await app["ha"].notify("Bilen är inte låst. Något står öppet eller så svarar inte bilen.")

async def tell(ha, texts, s):
    if any("olåst" in x for x in texts) and settings()["notify"].startswith("mobile_app_"):
        await ha.ask(" ".join(texts), ("lock",), minutes=60)
    elif texts:
        await ha.notify(" ".join(texts))
    await ha.publish(s)
    await livecards.show(ha, s)

async def status(r):
    if "cached" in r.query:
        s = store.load("last.json", {})
    else:
        s = await r.app["car"].status(quick=True)
    return web.json_response({**s, "_warnings": inventory.warnings(s), "_limit": charge.load()["limit"]} if s else s)

LIVE_EVERY = 15  # sekunder mellan täta avläsningar, även när flera skärmar är öppna

async def live(r):
    """Tät avläsning medan appen visas. Tar aldrig sessionen från Lynks egen app: paused säger att den har bilen."""
    app, paused = r.app, False
    async with app["live"]["lock"]:
        if time.monotonic() - app["live"]["at"] >= LIVE_EVERY:
            app["live"]["at"] = time.monotonic()
            try:
                app["live"]["paused"] = await app["car"].live() is None
            except (aiohttp.ClientError, asyncio.TimeoutError):
                app["live"]["paused"] = False
        paused = app["live"]["paused"]
    s = store.load("last.json", {})
    return web.json_response({**s, "_warnings": inventory.warnings(s), "_limit": charge.load()["limit"], "_paused": paused} if s else s)

async def trips(r):
    return web.json_response([{**x, "cost": monitor.cost(x)} for x in store.load("trips.json", [])])

async def trips_csv(r):
    """Körjournal för Excel (semikolon och BOM som svensk Excel väntar sig)."""
    rows = list(reversed(store.load("trips.json", [])))
    out = io.StringIO()
    w = csv.writer(out, delimiter=";")
    w.writerow(["Datum", "Tid", "Från", "Till", "Mätare start", "Mätare slut", "Km", "Kostnad ca, kr"])
    safe = lambda v: "'" + v if v[:1] in ("=", "+", "-", "@") else v
    for a, b in zip(rows, rows[1:]):
        w.writerow([b["date"], b.get("time") or "", safe(a.get("addr") or ""), safe(b.get("addr") or ""),
                    a["odo"], b["odo"], b["odo"] - a["odo"], str(c["kr"]).replace(".", ",") if (c := monitor.cost(b)) else ""])
    return web.Response(body=("\ufeff" + out.getvalue()).encode(), content_type="text/csv", charset="utf-8",
                        headers={"Content-Disposition": 'attachment; filename="korjournal.csv"'})

async def stats(r):
    ym = datetime.now(scheduler.TZ).strftime("%Y-%m")
    return web.json_response({**monitor.month(store.load("trips.json", []), ym), "meter": await r.app["ha"].meter()})

async def software(r):
    """Bilens mjukvara (bara läsning: Lynks tjänst har inget kommando för att starta en uppdatering) och appens egen."""
    return web.json_response({"car": store.load("software.json", []), "app": VERSION, "update": await r.app["ha"].app_update()})

async def update_app(r):
    ha = r.app["ha"]
    u = await ha.app_update()
    if not u or not u["available"]:
        raise UserError("Ingen ny version av appen finns i Home Assistant.")
    scheduler.note(f"Uppdaterar appen till {u['latest']}")
    scheduler.spawn(ha.tasks, ha.install_update(u["entity"]))
    return web.json_response({"ok": True, "version": u["latest"]})

async def get_settings(r):
    ha = r.app["ha"]
    outdoor = await ha.outdoor()
    paused = store.load("poll.json", {}).get("paused") or ""
    return web.json_response({**{k: v for k, v in settings().items() if k != "key_user"}, "paused": paused > (store.load("last.json", {}).get("_at") or ""), "ha": bool(ha.token), "notifiers": await ha.notifiers(), "phones": await ha.phones(),
                              "outdoor_now": outdoor, "auto_lead": scheduler.auto_lead(outdoor)})

async def put_settings(r):
    new, before = {**check_settings(await r.json()), "key_user": settings()["key_user"], "key": settings()["key"]}, settings()["buttons"]
    if new["notify"] != settings()["notify"]:  # rutan ska inte bli kvar på den gamla telefonen
        await livecards.end(r.app["ha"], *store.load("live.json", {}))
    if new["buttons"] != before and not await r.app["ha"].set_buttons(new["buttons"]):
        await r.app["ha"].set_buttons(False)
        raise UserError("Home Assistant tog inte emot knapparna.")
    store.save("settings.json", new)
    r.app["ha"].forget()
    if not settings()["old_trust"]:
        store.save("pins.json", {})
    return web.json_response({"ok": True})

def phone():
    if not settings()["notify"].startswith("mobile_app_"):
        raise UserError("Välj först din telefon vid Notiser till, under Profil.")

async def get_guard(r):
    g = vakt.load()
    return web.json_response({**{k: g[k] for k in ("on", "state", "at", "last")}, "key": settings()["key"], "direct": bool(settings()["key_user"])})

async def put_guard(r):
    on = (await r.json())["on"] is True
    if on:
        phone()
    vakt.save({**vakt.load(), "on": on, "state": "waiting" if on else "off", "base": None, "prev": None, "silent": 0})
    scheduler.note("Vaktläget är " + ("på" if on else "av"))
    return await get_guard(r)

async def put_key(r):
    """Nyckelskripten i Home Assistant. Lås upp bilen lyder bara den som slår på nyckeln här, så vem det är måste vara säkert."""
    on, user = (await r.json())["on"] is True, r.headers.get("X-Remote-User-Id", "") if ha_admin(r) else ""
    if on:
        phone()
        if not user:
            raise UserError("Öppna Min Lynk inne i Home Assistant och slå på nyckeln där. Annars vet appen inte vem som får låsa upp.")
        if not await r.app["ha"].set_buttons(True, KEY):
            raise UserError("Home Assistant tog inte emot bilnyckeln.")
    else:
        await r.app["ha"].set_buttons(False, KEY)
    store.save("settings.json", {**settings(), "key": on, "key_user": user})
    return await get_guard(r)

async def test_notify(r):
    if not await r.app["ha"].notify("Testnotis. Så här ser det ut när bilen behöver din uppmärksamhet."):
        raise UserError("Home Assistant tog inte emot notisen.")
    return web.json_response({"ok": True})

COMMANDS = {"lock": "lock_door", "unlock": "unlock_door", "flash": "flash_lights", "honk": "honk_horn",
            "charge_start": "start_charging", "charge_stop": "stop_charging", "sunroof_open": "open_sunroof",
            "sunroof_close": "close_sunroof", "ventilate": "start_ventilate", "windows_close": "close_windows",
            "glovebox_unlock": "unlock_glovebox"}
# via Lynks äldre tjänst
OLD_COMMANDS = {"engine_start": "engine_start", "engine_stop": "engine_stop", "climate_old": "climate_start", "climate_old_stop": "climate_stop"}

NAMES = {"lock": "Lås", "unlock": "Lås upp", "flash": "Blinka", "honk": "Tuta", "find": "Tuta och blinka",
         "charge_start": "Starta laddning", "charge_stop": "Stoppa laddning", "sunroof_open": "Öppna taklucka",
         "sunroof_close": "Stäng taklucka", "ventilate": "Vädra", "windows_close": "Stäng rutor", "heaters_on": "Extra värme på",
         "heaters_off": "Extra värme av", "engine_start": "Starta motorn", "engine_stop": "Stäng av motorn",
         "glovebox_lock": "Lås handskfacket", "glovebox_unlock": "Lås upp handskfacket", "heat_level": "Förvärmning med nivå",
         "climate_old": "Förvärmning via äldre tjänsten", "climate_old_stop": "Stoppa förvärmning via äldre tjänsten"}

# Bilen säger själv ifrån i senaste avläsningen
BLOCKED = {"flash": (("vehicle", "flashingPermitted"), "Bilen tillåter inte blinkning just nu."),
           "honk": (("vehicle", "honkingPermitted"), "Bilen tillåter inte tutan just nu."),
           "ventilate": (("doors", "windowVentilateState", "enabled"), "Bilen tillåter inte vädring just nu.")}

async def cmd(r):
    b = await r.json()
    try:
        return await run_cmd(r, b)
    except (aiohttp.ClientResponseError, LegacyError) as e:
        text = f"{NAMES[b['action']]}: {why(e) if isinstance(e, aiohttp.ClientResponseError) else e}"
        scheduler.note(text)
        tell_result(r.app, "Det gick inte. " + text)
        raise

async def run_cmd(r, b, quiet=False):
    """quiet: den som anropar berättar själv hur det gick."""
    action, car, began = b["action"], r.app["car"], time.monotonic()
    if action not in NAMES:
        raise ValueError
    path, blocked = BLOCKED.get(action, ((), ""))
    last = store.load("last.json", {})
    if path and monitor.dig(last, *path) is False and datetime.now().astimezone() - datetime.fromisoformat(last["_at"]) < timedelta(minutes=15):
        raise UserError(blocked)
    if action in ("unlock", "ventilate", "sunroof_open", "engine_start"):
        vakt.expect()
    if action in OLD_COMMANDS:
        args = []
        if action == "engine_start":
            args = [int(b.get("minutes", 10))]
            if not 1 <= args[0] <= 15:
                raise ValueError
        elif action == "climate_old":
            args = [b.get("level", "HIGH"), int(b.get("minutes", 30))]
            if args[0] not in ("LOW", "MEDIUM", "HIGH") or not 1 <= args[1] <= 30:
                raise ValueError
            if b.get("extra") is False:
                args.append(False)
        await car.old_command(OLD_COMMANDS[action], *args)
    elif action in ("heaters_on", "heaters_off"):
        zones = b.get("zones")
        if not isinstance(zones, list) or not zones or not set(zones) <= HEATERS:
            raise UserError("Välj minst en sak att värma.")
        await car.heat(action == "heaters_on", zones)
    elif action == "glovebox_lock":
        if not re.fullmatch(r"[0-9]{4}", str(b.get("pin"))):  # koden sparas och loggas aldrig
            raise UserError("Koden ska ha fyra siffror.")
        await car.command("lock_glovebox", b["pin"])
    elif action == "heat_level":
        if b.get("level") not in (1, 2, 3):
            raise ValueError
        await car.command("start_conditioning", temp_of(b), b["level"])
    else:
        for name in ("flash_lights", "honk_horn") if action == "find" else (COMMANDS[action],):
            if name == "start_charging":
                try:
                    await charge.release(car)
                except Exception as e:
                    scheduler.note(f"Laddspärren gick inte att ta bort: {type(e).__name__}")
            await car.command(name)
    result = {"ok": True, "confirmed": False}
    if action in ("lock", "unlock"):
        if (old := r.app["confirm"].get("task")):
            old.cancel()
        r.app["confirm"] = {"want": "LOCKED" if action == "lock" else "UNLOCKED", "state": "waiting"}
        r.app["confirm"]["task"] = scheduler.spawn(r.app["ha"].tasks, confirm(r.app, action, r.app["confirm"], time.monotonic() - began, quiet))
        result["pending"] = True
    else:
        scheduler.note(f"{NAMES[action]}: skickad")
    if action in ("charge_start", "charge_stop"):
        if (old := r.app["charging"].get("task")):
            old.cancel()
        job = r.app["charging"] = {"state": "waiting", "text": "Lynk tog emot. Väntar på bilen."}
        job["task"] = scheduler.spawn(r.app["ha"].tasks, obeyed(r.app, action, job, quiet))
        result["pending"] = True
    elif action not in ("lock", "unlock", "flash", "honk", "find") and not quiet:  # blinka och tuta märks ändå
        tell_result(r.app, f"{NAMES[action]}: Lynk tog emot. Bilen svarar inte på om det är utfört.")
    return web.json_response(result)

def tell_result(app, text):
    """Notis om hur ett kommando gick, så att det syns även när telefonen är låst."""
    if settings()["results"]:
        scheduler.spawn(app["ha"].tasks, app["ha"].notify(text))

TRIES = 3

async def obeyed(app, action, job, quiet=False):
    """Följer laddningen efter ett kommando. Startar den inte skickas starten igen, högst tre gånger."""
    start, status, car = action == "charge_start", None, app["car"]
    if start:
        charge.save(skip=True)  # en egen start går före gränsen tills kabeln dras ur

    def end(state, text):
        job.update(state=state, text=text)
        scheduler.note(f"{NAMES[action]}: {text}")
        if not quiet:
            tell_result(app, f"{NAMES[action]}: {text}")

    if not start:
        try:
            ok, text = await charge.stop(car, app["ha"], scheduler.note, app["pace"], lambda text: job.update(text=text), sent=True)
        except Exception as e:
            ok, text = False, why(e)
        return end("ok" if ok else "failed", text)
    for attempt in range(1, TRIES + 1):
        if attempt > 1:
            job["text"] = f"Laddningen startade inte. Försök {attempt} av {TRIES}."
            try:
                await car.command("start_charging")
                scheduler.note(f"{NAMES[action]}, försök {attempt}: skickad")
            except Exception as e:
                scheduler.note(f"{NAMES[action]}, försök {attempt}: {why(e)}")
        for pause in (6, 10, 15, 20, 30):
            await asyncio.sleep(pause * app["pace"])
            try:
                status = monitor.dig(await car.charge_state(), "batteryState", "status") or status
            except Exception as e:
                logging.warning("laddningens läge: %s", type(e).__name__)
                continue
            if status == "CHARGING":
                return end("ok", "Bilen laddar.")
        if status == "DISCONNECTED":
            return end("failed", "Laddkabeln är inte ansluten.")
        if status == "FULLY_CHARGED":
            return end("failed", "Batteriet är redan fulladdat.")
    if not status:
        return end("failed", "Kommandot är skickat, men bilens läge gick inte att läsa.")
    end("failed", f"Bilen laddar inte efter {TRIES} försök.")

async def charge_result(r):
    """Hur det går med det senaste laddkommandot."""
    return web.json_response({k: v for k, v in r.app["charging"].items() if k != "task"})

# Varje sekund så länge bilen brukar svara (6 till 16 s), sedan glesare. Tillsammans ungefär en och en halv minut.
CONFIRM_STEPS = (1,) * 20 + (2,) * 8 + (4, 4, 6, 8, 10, 15)
WAKE_EVERY = 240  # sekunder. Varje väckning drar lite ur 12 V-batteriet

def wake(app):
    """Ber bilen om sin position, så att den är vaken när nästa kommando kommer. Mätt på bilen: 6 s till låst när den var vaken, 11 till 16 s annars."""
    now = time.monotonic()
    if now - app["woken"] < WAKE_EVERY or monitor.driving(store.load("last.json", {})):
        return False
    app["woken"] = now

    async def ring():
        try:
            await app["car"].locate()
        except Exception as e:
            logging.info("väcka bilen: %s", type(e).__name__)
    scheduler.spawn(app["ha"].tasks, ring())
    return True

async def wake_car(r):
    return web.json_response({"ok": wake(r.app)})

async def confirm(app, action, job, sent, quiet=False):
    """Läser låset tills bilen svarar. Kommandot är redan skickat, så ingen väntar på det här."""
    began, car = time.monotonic(), app["car"]
    warned = f", väckt {ago:.0f} s innan" if (ago := began - sent - app["woken"]) < WAKE_EVERY else ""
    for pause in CONFIRM_STEPS:
        await asyncio.sleep(pause * app["pace"])
        try:
            got = ((await car.vehicle_data()).get("centralLock") or {}).get("status")
        except Exception as e:
            logging.warning("låsets läge: %s", type(e).__name__)
            continue
        if got == job["want"]:
            job["state"] = "confirmed"
            scheduler.note(f"{NAMES[action]}: bekräftad av bilen efter {time.monotonic() - began + sent:.0f} s (Lynk tog emot efter {sent:.0f} s{warned})")
            if not quiet:
                tell_result(app, "Bilen är låst." if action == "lock" else "Bilen är upplåst.")
            await app["ha"].publish(car.lock_seen(got))
            return
    job["state"] = "unconfirmed"
    scheduler.note(f"{NAMES[action]}: skickad, men bilen har inte bekräftat")
    if not quiet:
        tell_result(app, f"{NAMES[action]}: skickad, men bilen har inte bekräftat. Kontrollera bilen.")

async def lock_state(r):
    """Hur det går med det senaste låskommandot."""
    return web.json_response({k: v for k, v in r.app["confirm"].items() if k != "task"})

TIME = r"([01]\d|2[0-3]):[0-5]\d"
OCCURRENCE = {"ONCE": "en gång", "WEEKDAYS": "vardagar", "WEEKEND": "helger", "DAILY": "varje dag"}

async def to_car(r, text, name, *args):
    """Skickar något till bilen som inte går att läsa tillbaka på ett säkert sätt, och skriver utfallet i loggen."""
    try:
        await r.app["car"].command(name, *args)
    except aiohttp.ClientResponseError as e:
        scheduler.note(f"{text}: {why(e)}")
        raise
    scheduler.note(f"{text}: Lynk & Co tog emot")

async def car_route(r):
    to = str((await r.json()).get("to") or "").strip()
    if not 2 <= len(to) <= 200:
        raise UserError("Skriv ett resmål först.")
    await to_car(r, "Resmål till bilen", "set_navigation", to)
    return web.json_response({"ok": True})

async def car_name(r):
    name = str((await r.json()).get("name") or "").strip()
    if not 1 <= len(name) <= 30:
        raise UserError("Skriv ett namn på högst 30 tecken.")
    await to_car(r, "Bilens namn", "set_car_name", name)
    return web.json_response({"ok": True})

async def car_schedules(r):
    """Det som senast skickades härifrån. confirmed är sant bara när Lynk själv visar samma tid."""
    sent = store.load("bilschema.json", {})
    climate = sent.get("climate")
    if climate:
        try:
            climate["confirmed"] = scheduler.in_schedule(climate["startTime"], json.dumps(await r.app["car"].scheduled()))
        except Exception as e:
            logging.warning("bilens schema: %s", type(e).__name__)
    return web.json_response(sent)

async def car_climate(r):
    b, sent = await r.json(), store.load("bilschema.json", {})
    if b.get("on") is False:
        await to_car(r, "Schemat för klimat i bilen, borttaget", "stop_climate_schedule")
        sent.pop("climate", None)
    else:
        cabin, battery, when = b["cabin"] is True, b["battery"] is True, b["occurrence"]
        if not re.fullmatch(TIME, b["time"]) or when not in OCCURRENCE:
            raise UserError("Ange avresetid.")
        if not (cabin or battery):
            raise UserError("Välj kupén, batteriet eller båda.")
        body = {"preCondition": cabin, "batteryPreheating": battery, "startTime": b["time"], "occurrence": when}
        what = " och ".join(x for x, on in (("kupé", cabin), ("batteri", battery)) if on)
        what = f"Schema i bilen, {what} {b['time']} {OCCURRENCE[when]}"
        try:
            shown, _ = await scheduler.put_schedule(r.app["car"], body)
        except Exception as e:
            scheduler.note(f"{what}: {why(e)}")
            raise
        text = f"{what}: " + ("Lynk visar tiden." if shown else "Lynk tog emot, men visar inte tiden. Räkna inte med att bilen följer den.")
        scheduler.note(text)
        tell_result(r.app, text)
        sent["climate"] = {**body, "at": time.time()}
    store.save("bilschema.json", sent)
    return web.json_response({"ok": True})

async def car_charge(r):
    b, sent = await r.json(), store.load("bilschema.json", {})
    if b.get("on") is False:
        await to_car(r, "Laddschemat i bilen, borttaget", "stop_charge_schedule", (sent.get("charge") or {}).get("cycle", True))
        sent.pop("charge", None)
    else:
        if not all(re.fullmatch(TIME, b[k]) for k in ("start", "end")) or b["start"] == b["end"]:
            raise UserError("Ange när laddningen ska börja och sluta.")
        body = {"cycleStartTime": b["start"], "cycleEndTime": b["end"], "useBatteryLimit": b["limit"] is True, "cycle": b["cycle"] is True}
        await to_car(r, f"Laddschema i bilen {b['start']}–{b['end']}", "set_charge_schedule", body)
        sent["charge"] = body
        charge.save(hold=None)  # den egna tiden ersätter spärren
    store.save("bilschema.json", sent)
    return web.json_response({"ok": True})

CHARGER_KM = 60

async def chargers(r):
    """Laddare med uttag som passar bilen. Positionen avrundas till ungefär en kilometer innan den skickas."""
    s = store.load("last.json", {})
    p = (((s.get("location") or {}).get("vehicleLocation")) or {}).get("coordinates") or {}
    if p.get("latitude") is None:
        return web.json_response([])
    here = (p["latitude"], p["longitude"])
    spot, cache = [round(x, 2) for x in here], store.load("chargers.json", {})
    if cache.get("spot") == spot and time.time() - cache["at"] < 86400 and all("guests" in c for c in cache["found"]):
        found = cache["found"]
    else:
        try:
            found = await route.pois(r.app["http"], "charging_station", [spot], CHARGER_KM * 1000, digits=2)
        except LookupError as e:
            if cache.get("spot") != spot:
                return web.json_response({"error": str(e)}, status=502)
            found = cache["found"]  # hellre gårdagens laddare än inga
        else:
            cache = {}
        if found and not cache:
            store.save("chargers.json", {"spot": spot, "at": time.time(), "found": found})
    for c in found:
        c["km"] = round(route.km(here, (c["lat"], c["lon"])), 1)
    return web.json_response(await prices.add(r.app["http"], "charging_station", sorted(found, key=lambda c: c["km"])[:15]))

PLACES = {}  # sökningar i minnet: (sort, punkt) -> (tid, träffar)

async def places(r):
    """Platser runt kartans mitt. Punkten avrundas till ungefär en kilometer innan den skickas."""
    kind = r.query.get("kind")
    try:
        here = (float(r.query["lat"]), float(r.query["lon"]))
    except (KeyError, ValueError):
        here = (999, 999)
    if kind not in route.KINDS or not (abs(here[0]) <= 90 and abs(here[1]) <= 180):
        return web.json_response({"error": "Ogiltig sökning"}, status=400)
    spot = (round(here[0], 2), round(here[1], 2))
    at, found = PLACES.get((kind, spot), (0, None))
    if found is None or time.time() - at > 3600:
        try:
            # Glest mellan ställena i norr: sök längre bort när det är tomt i närheten
            for radius in (10, 50):
                found = await route.pois(r.app["http"], kind, [spot], radius * 1000, digits=2)
                if found:
                    break
        except LookupError as e:
            return web.json_response({"error": str(e)}, status=502)
        if len(PLACES) > 100:
            PLACES.clear()
        PLACES[kind, spot] = (time.time(), found)
    out = [{**p, "km": round(route.km(here, (p["lat"], p["lon"])), 1)} for p in found]
    return web.json_response(await prices.add(r.app["http"], kind, sorted(out, key=lambda p: p["km"])[:40]))

async def get_prices(r):
    """Bensin och el just nu. Det som inte går att få fram är null."""
    ha = r.app["ha"]
    return web.json_response({"petrol": await prices.petrol(r.app["http"]), "power": number(await ha.state(settings()["price"]))})

async def put_charger_price(r):
    """Priset som användaren själv läst på en laddare. 0 är gratis, null tar bort det."""
    b = await r.json()
    lat, lon = spot_of(b)
    if (value := b["price"]) is not None:
        value = round(float(value), 2)
        if not 0 <= value <= 30:
            raise UserError("Skriv priset i kronor per kWh, till exempel 4,50.")
    prices.set_own(lat, lon, value)
    return web.json_response({"ok": True})

async def get_battery(r):
    if time.time() - store.load("battery.json", {}).get("at", 0) > 900:
        await battery.check(r.app["ha"], settings()["phase"])
    return web.json_response({**battery.summary(), "own": diagnos.summary().get("parameters", {}).get("health")})

async def get_diagnos(r):
    return web.json_response({**diagnos.summary(), "ticket": tickets(r.app["key"])[0]})

async def put_diagnos(r):
    """En fil från Lynks dataportal. Den sparas inte, bara sammanfattningen."""
    try:
        part = diagnos.read(await r.json())
    except ValueError:
        part = None
    if not part:
        raise UserError("Filen gick inte att läsa. Välj en JSON-fil från Diagnostics på Lynks dataportal.")
    health = diagnos.summary().get("parameters", {}).get("health")
    if part == "parameters" and health["capacity"] is not None:
        await r.app["ha"].publish(store.load("last.json", None))
    return web.json_response({"part": part, **diagnos.summary()})

async def charge_live(r):
    """Effekt, spänning och ström från husets elmätare. Lynk lämnar dem inte för alla bilar."""
    return web.json_response(await battery.live(r.app["ha"], settings()["phase"]) or {})

async def get_volt(r):
    await volt.seed(r.app["ha"])
    return web.json_response(volt.summary())

def cancel_preheat(app):
    """Avbryter pågående förvärmning, även schemalagd, så att ett omförsök inte startar värmen igen."""
    for t in list(app["tasks"]):
        t.cancel()

async def start(r):
    b = await r.json()
    temp, extras = temp_of(b), extras_of(b) if {"heaters", "rear", "battery"} & set(b) else scheduler.standard()
    cancel_preheat(r.app)
    car, wait = r.app["car"], b.get("lock") is True
    if wait:
        await run_cmd(r, {"action": "lock"}, quiet=True)
    car.heat_state = {"state": "waiting", "text": "Låser bilen först." if wait else "Skickar."}

    async def go():
        if wait:
            await asyncio.wait({r.app["confirm"]["task"]})
            if r.app["confirm"]["state"] != "confirmed":
                car.heat_state = {"state": "failed", "text": "Bilen bekräftade inte att den är låst, så värmen startades inte."}
                scheduler.note("Förvärmningen startade inte: bilen bekräftade inte låset")
                await r.app["ha"].notify(car.heat_state["text"])
                return
        await scheduler.warm(car, temp, r.app["ha"].notify, **extras)
    scheduler.spawn(r.app["tasks"], go())
    return web.json_response({"ok": True})

async def start_battery(r):
    """Värmer bara batteriet, utan kupén."""
    ok, text = await scheduler.heat_battery(r.app["car"], r.app["ha"])
    return web.json_response({**store.load("batterivarme.json", {}), "ok": ok, "text": text + ".", "following": bool(scheduler._following)})

async def battery_state(r):
    """Hur den senaste batterivärmen gick."""
    return web.json_response(store.load("batterivarme.json", {}))

async def heat_state(r):
    """Hur det går med den senaste förvärmningen."""
    return web.json_response(r.app["car"].heat_state)

async def stop(r):
    cancel_preheat(r.app)
    car = r.app["car"]
    try:
        await car.stop()
    finally:
        if car.old and not car.old.error:  # värmen kan ha startats den vägen
            await asyncio.gather(car.old_command("climate_stop"), return_exceptions=True)
    scheduler.note("Förvärmningen stoppad")
    scheduler.spawn(r.app["ha"].tasks, livecards.end(r.app["ha"], "heat"))
    tell_result(r.app, "Stoppa förvärmning: Lynk tog emot.")
    return web.json_response({"ok": True})

async def locate(r):
    await r.app["car"].locate()
    return web.json_response({"ok": True})

# Prov av sådant som är bekräftat på nyare modeller men inte på den här bilen
EXTRA = {"light": "get_light_charge", "glovebox": "get_glovebox"}

async def get_tests(r):
    return web.json_response(store.load("prov.json", {}))

async def put_test(r):
    """Sparar vad som hände vid bilen: ok är true, false eller null för att ta bort svaret."""
    b, done = await r.json(), store.load("prov.json", {})
    key, name, ok = b["id"], b["name"], b["ok"]
    if not re.fullmatch(r"[a-z_]{2,30}", key) or not isinstance(name, str) or not 1 <= len(name) <= 60 or ok not in (True, False, None):
        raise ValueError
    if ok is None:
        done.pop(key, None)
    else:
        done[key] = {"ok": bool(ok), "at": date.today().isoformat()}
        scheduler.note(f"Prov, {name}: " + ("fungerade" if ok else "hände inget"))
    store.save("prov.json", done)
    return web.json_response(done)

async def read_extra(r):
    """En läsning som bara nyare modeller säkert svarar på."""
    name = EXTRA.get(r.query.get("what"))
    if not name:
        raise UserError("Ogiltig läsning.")
    rows = [f"{p}: {inventory.text(v)}" for p, v in inventory.leaves(redact(await r.app["car"].extra(name) or {}))]
    return web.json_response({"rows": rows[:12]})

async def everything(r):
    """Allt bilen lämnar, med namn. ?old=1 provar den äldre tjänsten igen direkt."""
    s = await r.app["car"].status(force_old=True) if "old" in r.query else store.load("last.json", {})
    return web.json_response({**inventory.inventory(s), "old": bool(s.get("old")), "old_error": s.get("_old_error"), "at": s.get("_at")})

async def raw(r):
    return web.json_response(redact(await r.app["car"].status()))

def spot_of(p):
    """(lat, lon) ur det sidan skickar, eller UserError."""
    try:
        lat, lon = float(p["lat"]), float(p["lon"])
    except (KeyError, TypeError, ValueError):
        lat = 999
    if not (abs(lat) <= 90 and abs(lon) <= 180):
        raise UserError("Platsen saknar position.")
    return lat, lon

def ranges(s):
    """(räckvidd nu, räckvidd på full tank) i km, eller None när bilen inte lämnar dem."""
    fuel, batt = (s.get("fuel") or {}).get("fuelState") or {}, (s.get("charge") or {}).get("batteryState") or {}
    pct, rng = monitor.pct(fuel.get("percentageOfRemainingFuel")), fuel.get("remainingRange")
    if not pct or not isinstance(rng, (int, float)):
        return None
    return rng + float(batt.get("remainingRange") or 0), rng / (pct / 100)

async def plan(r):
    """Vägen genom stoppen till målet. Tankställen hämtas för sig, eftersom de tjänsterna är långsammare."""
    b, s = await r.json(), store.load("last.json", {})
    pos = ((s.get("location") or {}).get("vehicleLocation") or {}).get("coordinates") or {}
    if not isinstance(b.get("points"), list) or not 1 <= len(b["points"]) <= 10:
        raise UserError("Välj ett resmål och högst nio stopp.")
    points = [spot_of(p) for p in b["points"]]
    if b.get("start"):
        start = spot_of(b["start"])
    elif pos.get("latitude") is None:
        raise UserError("Bilen lämnar ingen position. Välj var resan börjar.")
    else:
        start = pos["latitude"], pos["longitude"]
    try:
        trip = await route.drive(r.app["http"], [start, *points])
    except LookupError as e:
        return web.json_response({"error": str(e)}, status=502)
    r.app["trip"]["now"] = trip
    factor, reach = min(max(float(b.get("factor", 80)), 50), 110) / 100, ranges(s)
    trip["reach"] = [x * factor for x in reach] if reach and not b.get("start") else None
    return web.json_response({"line": [[round(x, 5) for x in p] for p in trip["line"]], "km": round(trip["km"], 1), "min": trip["min"],
                              "legs": trip["legs"], "range_km": round(trip["reach"][0]) if trip["reach"] else None})

def planned(r):
    trip = r.app["trip"].get("now")
    if not trip:
        raise UserError("Planera resan igen.")
    return trip

async def plan_fuel(r):
    trip = planned(r)
    if not trip["reach"]:
        return web.json_response([])
    try:
        stops = await route.fuel_stops(r.app["http"], trip, *trip["reach"])
        return web.json_response([{**x, "stations": await prices.add(r.app["http"], "fuel", x["stations"])} for x in stops])
    except LookupError as e:
        return web.json_response({"error": str(e)}, status=502)

async def search(r):
    """Sökförslag. Punkten avrundas till ungefär en kilometer innan den skickas. along=1 söker nära den planerade vägen."""
    text = r.query.get("q", "").strip()
    here = spot_of(r.query)
    if not 2 <= len(text) <= 100:
        return web.json_response([])
    trip = planned(r) if "along" in r.query else None
    spots = [here] if not trip else [trip["line"][round(i * (len(trip["line"]) - 1) / 3)] for i in range(4)]
    try:
        found = await route.search(r.app["http"], text, [(round(a, 2), round(b, 2)) for a, b in spots], "final" in r.query)
    except LookupError as e:
        return web.json_response({"error": str(e)}, status=502)
    if trip:
        found = route.beside(trip, route.distances(trip), found, math.inf)
        # Ett par kilometer hit eller dit från vägen spelar ingen roll, då gäller den man passerar först
        order = lambda p: (route.rank(p, text), round(p["off"] / 5), p["at"])
    else:
        found = [{**p, "km": round(route.km(here, (p["lat"], p["lon"])), 1)} for p in found]
        order = lambda p: (route.rank(p, text), p["km"])
    return web.json_response(sorted(found, key=order)[:20])

async def along(r):
    if r.query.get("kind") not in route.KINDS:
        return web.json_response({"error": "Ogiltig sökning"}, status=400)
    try:
        found = await route.along(r.app["http"], planned(r), r.query["kind"])
        return web.json_response(await prices.add(r.app["http"], r.query["kind"], found[:60]))
    except LookupError as e:
        return web.json_response({"error": str(e)}, status=502)

async def limit(r):
    percent = int((await r.json())["percent"])
    if not 50 <= percent <= 100:
        raise ValueError
    try:
        got = await r.app["car"].set_limit(percent)
    except aiohttp.ClientResponseError as e:
        got = None
        scheduler.note(f"Laddgräns {percent} %: {why(e)}")
    ok = got == percent
    # Visar bilen inte gränsen vaktar appen den själv
    charge.save(limit=100 if ok else percent, failed=False, last=0)
    scheduler.note(f"Laddgräns {percent} %: " + ("bekräftad av bilen" if ok else f"EJ bekräftad (bilen visar {got})"))
    return web.json_response({"ok": ok, "value": got, "guard": not ok and percent < 100, "reads": bool(settings()["poll"] or settings()["gentle"])})

LOGIN_VALID = 3600  # sekunder en hämtad länk går att använda

async def login_start(r):
    """Varje länk får ett eget state, så att svaret hittar rätt verifier även om fler länkar hämtats eller appen startat om."""
    url, verifier, _ = LynkCoAPI.generate_auth_url()
    state = uuid.uuid4().hex
    kept = [x for x in store.load("login.json", []) if time.time() - x["at"] < LOGIN_VALID]
    store.save("login.json", [{"state": state, "verifier": verifier, "at": time.time()}, *kept][:10])
    return web.json_response({"url": f"{url}&state={state}"})

async def login_finish(r):
    pasted = re.split(r"['\"]?\s+because ", str((await r.json())["url"]))[0]  # hela felraden från webbläsarens konsol duger
    code = LynkCoAPI.extract_code_from_url(pasted.strip().rstrip("'\""))
    if not code:
        raise UserError("Klistra in hela adressen som börjar med msauth://.")
    links = [x for x in store.load("login.json", []) if time.time() - x["at"] < LOGIN_VALID]
    state = re.search(r"[?&]state=([0-9a-f]+)", pasted)
    link = next((x for x in links if state and x["state"] == state[1]), None if state else next(iter(links), None))
    if not link:
        raise UserError("Länken är för gammal. Hämta en ny och logga in igen.")
    verifier = link["verifier"]
    t = await LynkCoAPI.exchange_code(r.app["http"], code, verifier)
    if not t:
        return web.json_response({"error": "Lynk godkände inte koden. Den gäller en kort stund och bara en gång. Hämta en ny länk och logga in igen."}, status=400)
    device = str(uuid.uuid4())
    api = LynkCoAPI(r.app["http"], t["access_token"], t["refresh_token"], device)
    if not await api.validate_session():
        return web.json_response({"error": "Sessionen godkändes inte."}, status=400)
    store.save("tokens.json", {"access": api.access_token, "refresh": api.refresh_token, "device": device})
    store.save("login.json", [])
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

def job_of(b):
    if not re.fullmatch(r"([01]\d|2[0-3]):[0-5]\d", b["time"]):
        raise UserError("Ange avresetid.")
    days = sorted({int(d) for d in b.get("days", []) if 0 <= int(d) <= 6})
    when = date.fromisoformat(b["date"]).isoformat() if b.get("date") else None
    if not (days or when):
        raise UserError("Välj minst en dag eller ett datum.")
    if when and datetime.fromisoformat(f"{when}T{b['time']}").replace(tzinfo=scheduler.TZ) <= datetime.now(scheduler.TZ):
        raise UserError("Avresetiden har redan passerat.")
    lead = b.get("lead", "auto")
    if lead != "auto":
        lead = int(lead)
        if not 5 <= lead <= 60:
            raise UserError("Starttiden ska vara 5–60 minuter före avresa.")
    return {"time": b["time"], "days": [] if when else days, "date": when, "lead": lead,
            "temp": temp_of(b), **extras_of(b), "std": b["std"] is True if "std" in b else not b.get("heaters")}

async def add_job(r):
    job = job_of(await r.json())
    items = store.load("jobs.json", [])
    items.append({"id": uuid.uuid4().hex[:8], **job, "enabled": True})
    store.save("jobs.json", items)
    return web.json_response({"ok": True})

async def edit_job(r):
    job = job_of(await r.json())
    items = store.load("jobs.json", [])
    store.save("jobs.json", [{"id": j["id"], **job, "enabled": True} if j["id"] == r.match_info["id"] else j for j in items])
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

async def manifest(r):
    return web.FileResponse(STATIC / "manifest.webmanifest", headers={"Content-Type": "application/manifest+json"})

async def phone_script(r):
    return web.FileResponse(STATIC / r.path[1:], headers={"Cache-Control": "no-cache"})

async def index(r):
    return web.FileResponse(STATIC / "index.html", headers={"Cache-Control": "no-cache"})

BUTTON_NAMES = {"nyckel": "Bilnyckel", "las_upp": "Lås upp bilen", "ga": "Lås bilen när jag går", "tryck_unlock": "Lås upp", "tryck_lock": "Lås", "tryck_find": "Blinka och tuta"}

def buttons(app):
    """Kör det som ett skript i Home Assistant bad om. Ett i taget; ett fel blir en notis."""
    lock = asyncio.Lock()

    async def work(name, data):
        car, r = app["car"], SimpleNamespace(app=app)
        async with lock:
            try:
                if name == "las_av":
                    at = store.load("last.json", {}).get("_at")
                    if at and datetime.now().astimezone() - datetime.fromisoformat(at) < timedelta(minutes=1):
                        return
                elif name == "varm":
                    try:
                        temp = temp_of({"temp": data.get("temperatur", 21)})
                    except (TypeError, ValueError):
                        raise UserError("Temperaturen ska vara mellan 15 och 28 grader.") from None
                    cancel_preheat(app)
                    scheduler.spawn(app["tasks"], scheduler.warm(car, temp, app["ha"].notify, **scheduler.standard()))
                    return
                elif name == "nyckel":
                    phone()
                    wake(app)  # medan frågan läses
                    if not await app["ha"].ask("Vad vill du göra med bilen?", ("unlock", "lock")):
                        raise UserError("Notisen gick inte att skicka.")
                    return
                elif name == "ga":
                    if not (old := app["away"]) or old.done():  # väntar utanför kön, så att andra tryck går fram
                        app["away"] = scheduler.spawn(app["ha"].tasks, walk_away(app))
                    return
                elif name == "las_upp" and (not settings()["key_user"] or data.get("user") != settings()["key_user"]):
                    raise UserError("Bara den som slog på nyckeln i Min Lynk kan låsa upp. Är det du? Slå av och på Mobilen som nyckel i appen.")
                elif name.startswith("tryck_") or name == "las_upp":
                    action = "unlock" if name == "las_upp" else name.removeprefix("tryck_")
                    await run_cmd(r, {"action": action}, quiet=True)
                    if action in ("lock", "unlock"):
                        await asyncio.wait({app["confirm"]["task"]})
                        ok = app["confirm"]["state"] == "confirmed"
                        await app["ha"].notify(("Bilen är låst." if action == "lock" else "Bilen är upplåst.") if ok else "Kommandot är skickat, men bilen har inte bekräftat.")
                elif name == "varm_stopp":
                    await stop(r)
                else:
                    await run_cmd(r, {"action": {"las": "lock", "blinka": "flash"}[name]}, quiet=True)
                    if name == "las":
                        await asyncio.wait({app["confirm"]["task"]})
                await car.status()
            except Exception as e:
                logging.warning("knapp %s: %s", name, type(e).__name__)
                text = f"{BUTTON_NAMES.get(name) or SCRIPTS[name][0]}: det gick inte. " + (str(e) if isinstance(e, UserError) else "Öppna Min Lynk och försök igen.")
                scheduler.note(text)
                await app["ha"].notify(text)

    async def handle(name, data):
        scheduler.spawn(app["ha"].tasks, work(name, data))
    return handle

async def lifecycle(app):
    async with aiohttp.ClientSession() as session:
        app["http"] = session
        app["ha"] = app.get("ha") or HA(session)
        app["car"] = app.get("car") or Car(session)
        app["car"].on_status = observer(app)
        loop = asyncio.create_task(scheduler.run(app["car"], app["ha"], app["tasks"]))
        ear = asyncio.create_task(app["ha"].listen(buttons(app)))
        yield
        loop.cancel()
        ear.cancel()
        cancel_preheat(app)

def make_app(key, car=None, ha=None):
    app = web.Application(middlewares=[auth], client_max_size=8 * 1024 ** 2)
    app["key"], app["tasks"] = key, set()
    app["charging"], app["woken"], app["away"] = {}, float("-inf"), None
    app["live"] = {"lock": asyncio.Lock(), "at": float("-inf"), "paused": False}
    app["pace"], app["confirm"], app["trip"], app["supervisor"] = 1, {}, {}, SUPERVISOR
    if car:
        app["car"] = car
    if ha:
        app["ha"] = ha
    app.cleanup_ctx.append(lifecycle)
    app.add_routes([web.get("/", index), web.get("/api/status", status), web.post("/api/start", start),
                    web.post("/api/stop", stop), web.post("/api/locate", locate), web.post("/api/wake", wake_car), web.post("/api/limit", limit), web.get("/api/photo", get_photo), web.post("/api/photo", put_photo),
                    web.post("/api/login/start", login_start), web.post("/api/login/finish", login_finish),
                    web.post("/api/route", plan), web.get("/api/route/fuel", plan_fuel), web.get("/api/route/along", along), web.get("/api/search", search), web.post("/api/car/route", car_route), web.post("/api/car/name", car_name), web.get("/api/car/schedules", car_schedules),
                    web.post("/api/car/climate", car_climate), web.post("/api/car/charge", car_charge), web.get("/api/raw", raw), web.get("/api/all", everything), web.get("/api/jobs", jobs), web.post("/api/jobs", add_job),
                    web.delete("/api/jobs/{id}", del_job), web.patch("/api/jobs/{id}", toggle_job), web.put("/api/jobs/{id}", edit_job),
                    web.get("/api/trips.csv", trips_csv), web.get("/api/stats", stats),
                    web.get("/api/guard", get_guard), web.put("/api/guard", put_guard), web.put("/api/key", put_key), web.get("/api/tests", get_tests), web.put("/api/tests", put_test), web.get("/api/extra", read_extra), web.get("/api/standard", get_standard), web.put("/api/standard", put_standard), web.get("/api/settings", get_settings), web.put("/api/settings", put_settings), web.post("/api/notify", test_notify),
                    web.get("/api/software", software), web.post("/api/update", update_app),
                    web.get("/manifest.webmanifest", manifest), web.get("/lynk-login.js", phone_script), web.get("/lynk-diagnos.js", phone_script),
                    web.post("/api/cmd", cmd), web.get("/api/lock", lock_state), web.get("/api/charging", charge_result), web.get("/api/heat", heat_state), web.post("/api/heat/battery", start_battery), web.get("/api/heat/battery", battery_state), web.get("/api/trips", trips), web.get("/api/chargers", chargers), web.get("/api/places", places), web.get("/api/prices", get_prices), web.get("/api/live", live), web.get("/api/battery", get_battery), web.get("/api/diagnos", get_diagnos), web.post("/api/diagnos", put_diagnos), web.get("/api/12v", get_volt), web.get("/api/charge/live", charge_live), web.put("/api/charger/price", put_charger_price),
                    web.static("/vendor", STATIC / "vendor"), web.static("/img", STATIC / "img")])
    return app

if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    key = os.environ.get("APP_KEY") or store.load("options.json", {}).get("app_key", "")
    if len(key) < 10:
        raise SystemExit("Sätt APP_KEY till minst 10 tecken.")
    web.run_app(make_app(key), port=int(os.environ.get("PORT", 8420)))
