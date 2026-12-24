"""Laddstopp och laddgräns för bilar som inte lyder Lynks laddkommando.
Fungerar inte det vanliga stoppet läggs en engångstid i bilens eget laddschema, långt fram, så att bilen väntar med laddningen.
Obeprövat på en 01 från 2022: därför räknas inget som stoppat förrän bilen eller husets elmätare visar det."""
import asyncio, logging, time
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo
import ha as hass
import monitor, store

TZ = ZoneInfo("Europe/Stockholm")
PER_HOUR = 16   # procent i timmen från ett vanligt uttag, mätt på en 01 laddhybrid
STALE = 1200    # sekunder innan laddnivån räknas fram i stället för att läsas
DROP = 800      # watt som huset minst ska dra mindre när bilen slutar ladda
PAUSES = (6, 10, 15, 20, 30)
AGAIN = 1800    # sekunder innan gränsen får stoppa samma laddning en gång till
TRIES = 3

def load():
    return {"limit": 100, "hold": None, "way": None, "skip": False, "failed": False, "last": 0, "tries": 0, "next": 0, **store.load("laddning.json", {})}

def save(**new):
    store.save("laddning.json", {**load(), **new})

def far_window(now):
    """En timme som slutade för tre timmar sedan, alltså nästa gång i morgon. Håller även om bilen räknar i UTC."""
    local = now.astimezone(TZ)
    return {"cycleStartTime": (local - timedelta(hours=4)).strftime("%H:%M"), "cycleEndTime": (local - timedelta(hours=3)).strftime("%H:%M"),
            "useBatteryLimit": False, "cycle": False}

def battery_of(s):
    return monitor.dig(s, "charge", "batteryState") or {}

def age(s, now):
    try:
        return now - datetime.fromisoformat(s["_at"]).timestamp()
    except (KeyError, TypeError, ValueError):
        return 0

def level(s, now):
    """Laddnivån. Är avläsningen gammal räknas den fram, så att bilen inte hinner långt över gränsen."""
    soc, old = monitor.pct(battery_of(s).get("stateOfCharge")), age(s, now)
    return soc if soc is None or old < STALE else min(100, soc + PER_HOUR * old / 3600)

async def load_now(ha):
    return hass.number(await ha.state(hass.settings()["phase"]))

async def ended(car, ha, before, pace):
    """Hur det märks att laddningen slutade, annars None. Elmätaren ska visa det två gånger i rad."""
    low = 0
    for pause in PAUSES:
        await asyncio.sleep(pause * pace)
        try:
            status = battery_of({"charge": await car.charge_state()}).get("status")
            if status and status != "CHARGING":
                return "Bilen laddar inte."
        except Exception as e:
            logging.warning("laddningens läge: %s", type(e).__name__)
        after = await load_now(ha)
        low = low + 1 if None not in (before, after) and before - after >= DROP else 0
        if low == 2:
            return "Husets elmätare visar att laddningen slutade."
    return None

async def stop(car, ha, note, pace=1, tell=lambda text: None, sent=False):
    """Provar det vanliga stoppet, sedan bilens laddschema: (stoppad, text). sent: det vanliga är redan skickat."""
    before = await load_now(ha)
    if sent or load()["way"] != "schema":
        if not sent:
            await car.command("stop_charging")
        if how := await ended(car, ha, before, pace):
            save(way="stopp")
            return True, how
        note("Stoppa laddning: bilen lydde inte det vanliga stoppet. Provar bilens laddschema")
        tell("Bilen lydde inte. Provar genom bilens laddschema.")
    now = datetime.now(TZ)
    body = far_window(now)
    await car.command("set_charge_schedule", body)
    save(hold=now.timestamp(), tries=0, next=0)
    if how := await ended(car, ha, before, pace):
        save(way="schema")
        note(f"Laddschemat höll laddningen (väntar till {body['cycleStartTime']})")
        return True, how
    try:
        seen = battery_of({"charge": await car.charge_state()}).get("chargeSchedule")
    except Exception as e:
        seen = type(e).__name__
    note(f"Laddschemat stoppade inte laddningen. Lynk visar: {seen}")
    save(way=None)
    await release(car)
    return False, "Bilen laddar fortfarande. Den lydde varken stoppet eller laddschemat."

async def release(car):
    """Tar bort engångstiden så att bilen laddar som vanligt. Ett eget schema som gäller varje dag rörs inte."""
    if load()["hold"]:
        await car.command("stop_charge_schedule", False)
        save(hold=None)

async def tick(car, ha, note, now=None, pace=1):
    """Vaktar gränsen, och släpper spärren när bilen har kopplats ur eller kört."""
    mem, s, now = load(), store.load("last.json", {}), now or time.time()
    status, read = battery_of(s).get("status"), now - age(s, now)
    loose = status == "DISCONNECTED" or monitor.driving(s)
    if loose and read > (mem["hold"] or 0):
        if mem["skip"] or mem["failed"] or mem["last"]:
            save(skip=False, failed=False, last=0)
        if mem["hold"] and now >= mem["next"] and mem["tries"] < TRIES:
            save(tries=mem["tries"] + 1, next=now + 600)
            try:
                await release(car)
                note("Laddspärren är borttagen, så nästa laddning börjar som vanligt")
            except Exception as e:
                note(f"Laddspärren gick inte att ta bort: {type(e).__name__}")
                if mem["tries"] + 1 == TRIES:
                    await ha.notify("Laddspärren i bilen gick inte att ta bort. Tryck på Starta laddning när du har satt i kabeln.")
        return
    soc = level(s, now)
    if mem["limit"] >= 100 or status != "CHARGING" or soc is None or soc < mem["limit"] or mem["skip"] or mem["failed"] or now - mem["last"] < AGAIN or read <= mem["last"]:
        return
    save(last=now)
    try:
        ok, text = await stop(car, ha, note, pace)
    except Exception as e:
        ok, text = False, f"Lynk svarade inte ({type(e).__name__})."
    save(failed=not ok)
    text = f"Laddningen stoppades vid ungefär {round(soc)} %. Din gräns är {mem['limit']} %." if ok else f"Gränsen {mem['limit']} % gick inte att hålla. {text}"
    note(text)
    await ha.notify(text)
