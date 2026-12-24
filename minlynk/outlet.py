"""Laddstopp, laddgräns och laddtider genom ett smart uttag i Home Assistant, för bilar som inte lyder Lynks egna laddkommandon.
Uttaget bryts bara av skälen här nedanför, och slås på igen när skälet inte gäller längre."""
import asyncio, time
from datetime import datetime, timezone
from zoneinfo import ZoneInfo
import ha as hass
import monitor, store

TZ = ZoneInfo("Europe/Stockholm")
AGAIN = 10         # procentenheter under gränsen innan laddningen får börja igen
PER_HOUR = 16      # procent i timmen när bilen laddar från ett vanligt uttag, mätt på en 01 laddhybrid
STALE = 1200       # sekunder innan laddnivån räknas fram i stället för att läsas
CHECK = (8, 8, 10, 14)  # sekunder mellan titt på elmätaren efter att strömmen brutits
DROP = 800         # watt som huset minst ska dra mindre när bilen slutar ladda
UNREAD = 3 * 3600

def chosen():
    return hass.settings()["outlet"]

def load():
    return {"off": None, "odo": None, "away": None, "back": None, "skip": False, "told": None, "silent": False, "cut": 0, "limit": 100, "window": None, **store.load("uttag.json", {})}

def save(**new):
    store.save("uttag.json", {**load(), **new})

async def choices(ha):
    """Uttag i Home Assistant: [(entitet, namn)]."""
    return sorted(((s["entity_id"], (s.get("attributes") or {}).get("friendly_name") or s["entity_id"])
                   for s in await ha._call("GET", "states") or [] if s.get("entity_id", "").startswith("switch.")
                   and ((s.get("attributes") or {}).get("device_class") == "outlet" or "uttag" in str((s.get("attributes") or {}).get("friendly_name")).lower())),
                  key=lambda x: x[1].lower())

async def state(ha):
    """'on', 'off' eller None när uttaget inte svarar."""
    got = (await ha.state(chosen()) or {}).get("state")
    return got if got in ("on", "off") else None

async def switch(ha, on, tries=6, pause=1):
    """Slår på eller av och läser tillbaka. Sant bara när uttaget visar det."""
    want = "on" if on else "off"
    await ha._call("POST", f"services/switch/turn_{want}", {"entity_id": chosen()})
    for _ in range(tries):
        if await state(ha) == want:
            return True
        await asyncio.sleep(pause)
    return False

def level(s, now):
    """Laddnivån. Är avläsningen gammal räknas den fram, så att gränsen håller även när Lynks egen app har bilen."""
    soc, age = monitor.pct(monitor.dig(s, "charge", "batteryState", "stateOfCharge")), unread(s, now)
    return soc if soc is None or age < STALE else min(100, soc + PER_HOUR * age / 3600)

def outside(window, clock):
    """Om klockslaget ligger utanför laddtiden. Tiden får gå över midnatt."""
    if not window:
        return False
    a, b = window["start"], window["end"]
    return not (a <= clock < b if a < b else clock >= a or clock < b)

async def load_now(ha):
    return hass.number(await ha.state(hass.settings()["phase"]))

async def cut(ha):
    """Bryter strömmen. (om uttaget lydde, om huset då drog tydligt mindre). Det andra är None när elmätaren inte svarar."""
    before = await load_now(ha)
    if not await switch(ha, False):
        return False, None
    if before is None:
        return True, None
    for pause in CHECK:
        await asyncio.sleep(pause)
        after = await load_now(ha)
        if after is not None and before - after >= DROP:
            return True, True
    return True, False

async def tick(car, ha, note, now=None):
    """Körs varje minut. Bryter vid gränsen eller utanför laddtiden, och slår på igen."""
    if not chosen():
        return
    mem, s, now = load(), store.load("last.json", {}), now or time.time()
    odo = monitor.dig(s, "meta", "vehicle", "odometer")
    clock = datetime.fromtimestamp(now, timezone.utc).astimezone(TZ).strftime("%H:%M")
    soc, charging = level(s, now), monitor.dig(s, "charge", "batteryState", "status") == "CHARGING"
    warming, late, limit = getattr(car, "warming", False), outside(mem["window"], clock), mem["limit"]
    if mem["skip"] and not late:
        save(skip=False)
    is_ = await state(ha)
    if is_ is None:
        return
    if is_ == "on":
        if mem["off"]:  # någon har slagit på uttaget för hand
            return save(off=None, back=None, away=odo, skip=late)
        full = charging and limit < 100 and soc is not None and soc >= limit and mem["away"] != odo
        why = "user" if mem["back"] == "user" and mem["odo"] == odo else "window" if late and not mem["skip"] else "limit" if full else None
        if warming or not why:
            return
        obeyed, dropped = await cut(ha)
        if not obeyed:
            return note("Smart uttag: uttaget lydde inte")
        save(off=why, odo=odo, back=None, silent=False, cut=now)
        if why == "window":
            return note("Smart uttag: väntar med laddningen till " + mem["window"]["start"])
        if why == "user":
            return note("Smart uttag: av igen efter värmen")
        if dropped is False:  # huset drog lika mycket som förut, så bilen laddar vid en annan laddare
            await switch(ha, True)
            save(off=None, away=odo)
            return note("Smart uttag: bilen laddar inte från uttaget, så gränsen gäller inte just nu")
        text = f"Laddningen stoppades vid ungefär {round(soc)} %. Din gräns är {limit} %."
        note(text)
        if mem["told"] != odo:
            save(told=odo)
            await ha.notify(text)
        return
    if not mem["off"]:
        return  # avslaget av någon annan
    driven, fresh = odo != mem["odo"], now - unread(s, now) > mem["cut"]  # en äldre avläsning säger inget om nivån nu
    real = monitor.pct(monitor.dig(s, "charge", "batteryState", "stateOfCharge"))
    done = {"window": True, "user": driven, "limit": driven or fresh and real is not None and real <= limit - AGAIN}[mem["off"]] and not late
    if warming or done:
        if await switch(ha, True):
            save(off=None, back=mem["off"] if warming and not done else None)
            note("Smart uttag: på igen" + (" medan bilen värms" if warming else ""))
    elif mem["off"] != "window" and not mem["silent"] and unread(s, now) > UNREAD:
        save(silent=True)
        await ha.notify("Uttaget till bilen är av, och bilen har inte gått att läsa av på flera timmar. Öppna Min Lynk så att laddningen kan börja igen när du har kört.")

def unread(s, now):
    try:
        return now - datetime.fromisoformat(s["_at"]).timestamp()
    except (KeyError, TypeError, ValueError):
        return 0

async def by_hand(ha, on):
    """Starta och Stoppa laddning: (lyckades, förklaring). En egen start går före gränsen och laddtiden tills bilen har körts."""
    odo = monitor.dig(store.load("last.json", {}), "meta", "vehicle", "odometer")
    if on:
        if not await switch(ha, True):
            return False, "Uttaget svarar inte."
        save(off=None, back=None, away=odo, skip=True)
        return True, "Uttaget är på. Laddningen börjar om kabeln sitter i."
    obeyed, dropped = await cut(ha)
    if not obeyed:
        return False, "Uttaget svarar inte."
    save(off="user", odo=odo, back=None, silent=False)
    return True, "Uttaget är av" + (", och huset drar tydligt mindre el." if dropped else ". Elmätaren visar ingen skillnad, så bilen laddade nog inte därifrån." if dropped is False else ".")
