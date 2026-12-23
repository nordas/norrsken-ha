import asyncio, logging, time
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo
from car import is_active, is_driving, is_unlocked, why
import ha as hass
import battery, monitor, store, vakt

TZ = ZoneInfo("Europe/Stockholm")
UTC = ZoneInfo("UTC")
WINDOW = timedelta(minutes=5)  # missad start äldre än så körs inte i efterhand
LATEST = timedelta(minutes=3)  # automatisk tid: starta hellre sent än inte alls, men inte precis före avresa
VERIFY_WAIT = 90
REPUBLISH = 600
BATTERY_LEAD = 20  # minuter fram till avresan som bilen får när batteriet ska värmas
GENTLE = 15  # minuter mellan avläsningar som inte tar sessionen från Lynks egen app
log = logging.getLogger("schema")

def auto_lead(outdoor):
    """Minuter före avresa efter utetemperatur. Okänd temperatur räknas som vinter."""
    if outdoor is None:
        return 25
    for limit, minutes in ((5, 10), (0, 15), (-10, 20), (-18, 25)):
        if outdoor >= limit:
            return minutes
    return 30

def due(job, now, outdoor=None):
    """Returnerar avresedatumet (str) om jobbet ska starta nu, annars None."""
    if not job.get("enabled", True):
        return None
    h, m = map(int, job["time"].split(":"))
    auto = job["lead"] == "auto"
    lead = timedelta(minutes=auto_lead(outdoor) if auto else job["lead"])
    today = now.astimezone(TZ).date()
    for offset in (0, 1):  # avresa strax efter midnatt startar dagen före
        day = today + timedelta(days=offset)
        if job.get("date"):
            if job["date"] != day.isoformat():
                continue
        elif day.weekday() not in job["days"]:
            continue
        depart = datetime(day.year, day.month, day.day, h, m, tzinfo=TZ).astimezone(UTC)
        start = depart - lead
        end = depart - LATEST if auto else start + WINDOW
        if start <= now < end and job.get("fired") != day.isoformat():
            return day.isoformat()
    return None

def note(text):
    entries = store.load("log.json", [])
    entries.insert(0, {"at": datetime.now(TZ).strftime("%d/%m %H:%M"), "text": text})
    store.save("log.json", entries[:50])
    log.info(text)

def standard():
    """Vad som värms utöver kupén när inget annat är valt."""
    return {"rear": True, "heaters": [], "battery": False, **store.load("standard.json", {})}

def extras(job):
    """Valen för en schemalagd tid. En tid utan egna val följer standarden, även när den ändras senare."""
    own = not job["std"] if "std" in job else bool(job.get("heaters"))
    return {"heaters": job.get("heaters", []), "rear": job.get("rear", True), "battery": job.get("battery", False)} if own else standard()

def level_of(temp):
    """Den äldre tjänsten tar nivå i stället för temperatur."""
    return ("LOW", "låg") if temp <= 18 else ("MEDIUM", "mellan") if temp <= 22 else ("HIGH", "hög")

def car_schedule():
    """Klimatschemat som Min Lynk har lagt i bilen, om det fortfarande gäller."""
    s = store.load("bilschema.json", {}).get("climate")
    if s and s["occurrence"] == "ONCE" and time.time() - s.get("at", 0) > 86400:
        return None
    return s

async def heat_battery(car):
    """Bilen värmer batteriet bara inför en avresa i sitt eget schema, så en engångstid läggs strax framåt."""
    if car_schedule():
        note("Batterivärme: bilen har redan ett eget schema, som inte skrivs över")
        return False, "Batteriet värms inte nu, för bilen har redan ett eget schema"
    at = (datetime.now(TZ) + timedelta(minutes=BATTERY_LEAD)).strftime("%H:%M")
    try:
        await car.command("set_climate_schedule", {"preCondition": False, "batteryPreheating": True, "startTime": at, "occurrence": "ONCE"}, TZ.key)
    except Exception as e:
        note(f"Batterivärme: {why(e)}")
        return False, f"Batterivärmen gick inte att starta ({why(e)})"
    note(f"Batterivärme inför {at}: Lynk & Co tog emot (inte bekräftat av bilen)")
    return True, "Lynk tog emot batterivärmen, men bilen visar inte om den är igång"

async def preheat(car, temp, wait=None, heaters=(), rear=True, battery=False, notify=None):
    """Skickar kommandot och följer bilen tills värmen är igång. Utfallet finns i car.heat_state och skickas som notis."""
    car.heat_state = {"state": "waiting", "text": "Skickat. Väntar på att bilen ska börja värma."}
    ok, text = False, "avbruten"
    try:
        ok, text = await _preheat(car, temp, VERIFY_WAIT if wait is None else wait, heaters, rear)
        if not ok and "olåst" not in text:
            text += ". Kontrollera att bilen är låst och att nyckeln inte ligger i den"
        if ok and battery and "körs redan" not in text:
            text += ". " + (await heat_battery(car))[1]
    finally:  # även när den avbryts
        car.heat_state = {"state": "ok" if ok else "failed", "text": text[0].upper() + text[1:] + "."}
    if notify:
        await notify(text[0].upper() + text[1:] + "." if ok else f"Förvärmningen startade inte ({text}).")
    return ok

async def _wait_for_heat(car, wait):
    """Läser klimatet ungefär var tionde sekund. Slutar så fort svaret är säkert."""
    climate, steps = {}, max(1, round(wait / 10))
    for step in range(steps):
        await asyncio.sleep(wait / steps)
        try:
            climate = await car.climate()
        except Exception:
            if step + 1 == steps:
                raise
            continue
        if is_active(climate) or is_driving(climate) or is_unlocked(climate) and step:
            break
    return climate

async def _preheat(car, temp, wait, heaters, rear):
    """(om värmen är igång, förklaring). Upp till tre försök."""
    reason = "värmen är inte igång"
    works = car.old is not None and car.old.error is None
    # Bara den äldre tjänsten kan ta emot att bakrutan inte ska värmas. Går det inte är en varm bil viktigare
    bare = not rear and works
    for attempt in (1, 2, 3):
        if attempt > 1:
            car.heat_state = {"state": "waiting", "text": f"Värmen startade inte. Försök {attempt} av 3."}
        # 2022 års bil kan ta emot kommandot utan att värmen startar: ta då den äldre vägen om den svarar
        old = attempt == 1 if bare else attempt == 2 and works
        try:
            if old:
                await (car.old_command("climate_start", level_of(temp)[0], 30, False) if bare else car.old_command("climate_start"))
            else:
                await car.start(temp)
            climate = await _wait_for_heat(car, wait)
        except Exception as e:
            reason = why(e)
            note(f"Värmen, försök {attempt}: {reason}")
            try:  # nekas kommandot är det ofta för att bilen är olåst
                climate = await car.climate()
            except Exception:
                climate = {}
            if not is_active(climate) and not is_driving(climate) and not is_unlocked(climate):
                await asyncio.sleep(wait / 5)  # ett nekat kommando behöver en stund innan nästa försök
                continue
        if is_driving(climate):
            note("Bilen körs redan, ingen förvärmning behövs")
            return True, "bilen körs redan, ingen förvärmning behövs"
        if is_active(climate):
            got = climate.get("targetTemperature")
            got = round(got) if isinstance(got, (int, float)) else None
            text = "värmen är igång"
            if old and bare:
                text += f" på nivå {level_of(temp)[1]} utan bakruta. Bilen bekräftar inte att bakrutan är av"
            elif old:
                text += f" via den äldre tjänsten, som inte tar emot temperatur. Ditt val på {temp} °C gäller inte"
            elif got is None:
                text += f". Du valde {temp} °C, men bilen visar inte vilken temperatur den använder"
            elif got == temp:
                text += f" på {temp} °C"
            else:
                text += f", men bilen tog inte emot {temp} °C. Den använder {got} °C, som är inställt i bilen"
            if not rear and not old:
                text += ". Bakrutan gick inte att välja bort den här gången"
            note(text[0].upper() + text[1:])
            if heaters:  # obekräftat på äldre 01
                try:
                    await car.heat(True, heaters)
                    note("Säten, ratt och vindruta: kommandot skickat (inte bekräftat av bilen)")
                except Exception as e:
                    note(f"Säten, ratt och vindruta: {why(e)}")
            return True, text
        if is_unlocked(climate):
            reason = "bilen är olåst, lås den och försök igen"
            break
        note(f"Värmen, försök {attempt}: kommandot skickat men värmen är inte igång")
    note(f"VARNING: förvärmningen startade inte ({reason})")
    return False, reason

def spawn(tasks, coro):
    t = asyncio.create_task(coro)
    tasks.add(t)
    t.add_done_callback(tasks.discard)
    return t

async def run_jobs(car, ha, tasks):
    jobs = store.load("jobs.json", [])
    auto = any(j.get("enabled", True) and j["lead"] == "auto" for j in jobs)
    outdoor = await ha.outdoor() if auto else None
    jobs = store.load("jobs.json", [])  # kan ha ändrats medan temperaturen hämtades
    now = datetime.now(UTC)
    for job in jobs:
        day = due(job, now, outdoor)
        if day:
            job["fired"] = day
            if job.get("date"):
                job["enabled"] = False
            store.save("jobs.json", jobs)
            if job["lead"] == "auto":
                note(f"Automatisk start inför {job['time']}" + (f" ({outdoor:g} °C ute)" if outdoor is not None else ""))
            spawn(tasks, preheat(car, job["temp"], **extras(job), notify=ha.notify))

async def read(car, ha, gentle=False):
    """En bakgrundsavläsning. on_status sköter journal, larm och entiteter. gentle=True lämnar Lynks egen app inloggad."""
    if gentle and car.api is None:
        return
    try:
        if not gentle:
            await car.status()
        elif await car.peek() is None:
            store.save("poll.json", {**store.load("poll.json", {}), "paused": datetime.now(UTC).isoformat(timespec="seconds")})
            return
        if store.load("poll.json", {}).get("error"):
            note("Kontakten med Lynk & Co är tillbaka")
        store.save("poll.json", {"error": None})
    except Exception as e:
        kind = type(e).__name__
        if store.load("poll.json", {}).get("error") != kind:  # bara när felet är nytt
            store.save("poll.json", {"error": kind})
            note(f"Bakgrundsavläsning misslyckades: {kind}")
            if kind in ("NotLoggedIn", "LynkCoAuthError"):
                await ha.notify("Inloggningen hos Lynk & Co gäller inte längre. Logga in igen under Profil.")

async def plug_reminder(car, ha, now):
    want = hass.settings()["plug_time"]
    local = now.astimezone(TZ)
    day = local.date().isoformat()
    if not want or store.load("plug.json", {}).get("day") == day:
        return
    h, m = map(int, want.split(":"))
    at = local.replace(hour=h, minute=m, second=0, microsecond=0)
    if not at <= local < at + timedelta(minutes=15):
        return
    store.save("plug.json", {"day": day})
    s = await car.status()
    if monitor.driving(s) or monitor.dig(s, "charge", "batteryState", "status") != "DISCONNECTED":
        return
    soc = monitor.pct(monitor.dig(s, "charge", "batteryState", "stateOfCharge"))
    await ha.notify("Bilen är inte inkopplad" + (f" ({soc} % i batteriet)." if soc is not None else "."))

async def run(car, ha, tasks):
    background = set()
    polled, published, looked = time.monotonic(), float("-inf"), float("-inf")
    guard = set()
    while True:
        try:
            await run_jobs(car, ha, tasks)
            wish = hass.settings()
            every = wish["poll"] or (GENTLE if wish["gentle"] else 0)
            if every and time.monotonic() - polled >= every * 60 and not background:
                polled = time.monotonic()
                spawn(background, read(car, ha, gentle=not wish["poll"]))
            if vakt.load()["on"] and time.monotonic() - looked >= vakt.EVERY - 5 and not guard:
                looked = time.monotonic()
                spawn(guard, vakt.look(car, ha, note))
            if time.time() - store.load("battery.json", {}).get("at", 0) >= battery.EVERY:
                await battery.check(ha, wish["phase"])
            if time.monotonic() - published >= REPUBLISH:  # entiteterna försvinner när HA startas om
                published = time.monotonic()
                spawn(background, ha.publish(store.load("last.json", None)))
        except Exception:
            log.exception("schemaläggaren")
        try:
            await plug_reminder(car, ha, datetime.now(UTC))
        except Exception as e:
            note(f"Påminnelsen om laddkabeln misslyckades: {type(e).__name__}")
        await asyncio.sleep(20)
