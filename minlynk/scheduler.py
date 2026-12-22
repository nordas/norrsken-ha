import asyncio, logging
from datetime import datetime, timedelta, date
from zoneinfo import ZoneInfo
from car import is_active
import store

TZ = ZoneInfo("Europe/Stockholm")
WINDOW = timedelta(minutes=5)  # missad start äldre än så körs inte i efterhand
VERIFY_WAIT = 90
log = logging.getLogger("schema")

def due(job, now):
    """Returnerar avresedatumet (str) om jobbet ska starta nu, annars None."""
    if not job.get("enabled", True):
        return None
    h, m = map(int, job["time"].split(":"))
    for offset in (0, 1):  # avresa strax efter midnatt startar dagen före
        day = now.date() + timedelta(days=offset)
        if job.get("date"):
            if job["date"] != day.isoformat():
                continue
        elif day.weekday() not in job["days"]:
            continue
        depart = datetime(day.year, day.month, day.day, h, m, tzinfo=TZ)
        start = depart.astimezone(ZoneInfo("UTC")) - timedelta(minutes=job["lead"])
        if start <= now < start + WINDOW and job.get("fired") != day.isoformat():
            return day.isoformat()
    return None

def note(text):
    entries = store.load("log.json", [])
    entries.insert(0, {"at": datetime.now(TZ).strftime("%d/%m %H:%M"), "text": text})
    store.save("log.json", entries[:30])
    log.info(text)

async def preheat(car, temp, wait=None, heaters=()):
    """Skickar kommandot och kontrollerar att värmen faktiskt startade. Ett omförsök."""
    wait = VERIFY_WAIT if wait is None else wait
    for attempt in (1, 2):
        try:
            await car.start(temp)
            await asyncio.sleep(wait)
            if is_active(await car.climate()):
                note(f"Värmen igång ({temp} °C), försök {attempt}")
                if heaters:  # obekräftat på äldre 01
                    try:
                        await car.command("start_heaters", list(heaters))
                        note("Ratt/sätesvärme: kommandot skickat (inte bekräftat av bilen)")
                    except Exception as e:
                        note(f"Ratt/sätesvärme misslyckades: {type(e).__name__}")
                return True
            note(f"Försök {attempt}: kommandot skickat men värmen är inte igång")
        except Exception as e:
            note(f"Försök {attempt} misslyckades: {type(e).__name__}")
    note("VARNING: förvärmningen startade inte")
    return False

async def run(car):
    tasks = set()
    while True:
        try:
            jobs = store.load("jobs.json", [])
            now = datetime.now(ZoneInfo("UTC"))
            for job in jobs:
                day = due(job, now)
                if day:
                    job["fired"] = day
                    if job.get("date"):
                        job["enabled"] = False
                    store.save("jobs.json", jobs)
                    t = asyncio.create_task(preheat(car, job["temp"], heaters=job.get("heaters", [])))
                    tasks.add(t); t.add_done_callback(tasks.discard)
        except Exception:
            log.exception("schemaläggaren")
        await asyncio.sleep(20)
