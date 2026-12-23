import asyncio, logging, time
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo
from car import is_active, is_driving, is_unlocked
import ha as hass
import monitor, store

TZ = ZoneInfo("Europe/Stockholm")
UTC = ZoneInfo("UTC")
WINDOW = timedelta(minutes=5)  # missad start äldre än så körs inte i efterhand
LATEST = timedelta(minutes=3)  # automatisk tid: starta hellre sent än inte alls, men inte precis före avresa
VERIFY_WAIT = 90
REPUBLISH = 600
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

async def preheat(car, temp, wait=None, heaters=(), notify=None):
    """Skickar kommandot och kontrollerar att värmen faktiskt startade. Ett omförsök."""
    wait = VERIFY_WAIT if wait is None else wait
    reason = "värmen är inte igång"
    for attempt in (1, 2):
        try:
            # 2022 års bil kan ta emot kommandot utan att värmen startar: ta då den äldre vägen om den svarar
            old = attempt == 2 and car.old is not None and car.old.error is None
            if old:
                await car.old_command("climate_start")
            else:
                await car.start(temp)
            await asyncio.sleep(wait)
            climate = await car.climate()
            if is_driving(climate):
                note("Bilen körs redan, ingen förvärmning behövs")
                return True
            if is_active(climate):
                got = climate.get("targetTemperature")
                got = round(got) if isinstance(got, (int, float)) else None
                note("Värmen igång" + (" via den äldre tjänsten" if old else f", du valde {temp} °C" + (f" och bilen visar {got} °C" if got is not None else ""))
                     + (", försök 2" if attempt == 2 else ""))
                if not old and got is not None and got != temp:
                    note(f"Bilen tog inte emot {temp} °C. Den använder {got} °C, som är inställt i bilen")
                if heaters:  # obekräftat på äldre 01
                    try:
                        await car.heat(True, heaters)
                        note("Ratt/sätesvärme: kommandot skickat (inte bekräftat av bilen)")
                    except Exception as e:
                        note(f"Ratt/sätesvärme misslyckades: {type(e).__name__}")
                return True
            if is_unlocked(climate):
                reason = "bilen är olåst, lås den och försök igen"
                break
            note(f"Försök {attempt}: kommandot skickat men värmen är inte igång")
        except Exception as e:
            reason = "inte inloggad hos Lynk" if type(e).__name__ in ("NotLoggedIn", "LynkCoAuthError") else "Lynk & Co svarar inte"
            note(f"Försök {attempt} misslyckades: {type(e).__name__}")
    note(f"VARNING: förvärmningen startade inte ({reason})")
    if notify:
        await notify(f"Förvärmningen startade inte ({reason}).")
    return False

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
            spawn(tasks, preheat(car, job["temp"], heaters=job.get("heaters", []), notify=ha.notify))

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
    polled, published = time.monotonic(), float("-inf")
    while True:
        try:
            await run_jobs(car, ha, tasks)
            wish = hass.settings()
            every = wish["poll"] or (GENTLE if wish["gentle"] else 0)
            if every and time.monotonic() - polled >= every * 60 and not background:
                polled = time.monotonic()
                spawn(background, read(car, ha, gentle=not wish["poll"]))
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
