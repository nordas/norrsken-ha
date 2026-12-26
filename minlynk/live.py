"""Laddning och värme som följs på telefonens låsskärm. Visas av Home Assistants app: Live Activities på iPhone (iOS 17.2), livenotis på Android."""
import asyncio, time
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo
import battery, ha as hass, monitor, store
from car import is_active

TZ = ZoneInfo("Europe/Stockholm")
TAGS = {"charge": "min_lynk_laddning", "heat": "min_lynk_varme"}
QUIET = 600   # sekunder till nästa uppdatering när siffran är densamma. Telefonen stryper täta uppdateringar
LOST = 2700   # utan ny avläsning så här länge tas rutan bort hellre än att visa gamla värden
LOCK = asyncio.Lock()

def _measured(s):
    try:
        return datetime.fromisoformat(s["_at"])
    except (KeyError, TypeError, ValueError):
        return datetime.now(timezone.utc)

def charge_card(s, plug=None):
    """Rutan för laddningen, eller None när bilen inte laddar."""
    b = monitor.dig(s, "charge", "batteryState") or {}
    soc = monitor.pct(b.get("stateOfCharge"))
    if b.get("status") != "CHARGING" or soc is None or monitor.driving(s):
        return None
    left, at = b.get("remainingChargingTime"), _measured(s)
    text = []
    if isinstance(left, (int, float)) and 0 < left < 1440:
        text.append(f"Klar omkring {(at + timedelta(minutes=left)).astimezone(TZ):%H:%M}")
    kw = (plug or {}).get("kw") or monitor.dig(b, "chargingSpeed", "kW")
    if isinstance(kw, (int, float)) and kw > 0:
        text.append(f"{kw:.1f} kW".replace(".", ","))
    if isinstance(b.get("remainingRange"), (int, float)):
        text.append(f"{round(b['remainingRange'])} km på el")
    return {"title": f"Bilen laddar, {soc} %", "text": ", ".join(text) or "Laddningen pågår", "short": f"{soc} %",
            "progress": soc, "icon": "mdi:ev-station", "color": "#2f8f5b"}

def heat_card(s, start=None):
    """Rutan för värmen eller kylan. start är kupéns temperatur när den började."""
    c = s.get("climate") or {}
    inside, goal = monitor.cabin(s), c.get("targetTemperature")
    if not is_active(c) or monitor.driving(s):
        return None
    cool = c.get("status") == "ACTIVE_COOLING"
    known = isinstance(inside, (int, float))
    aim = isinstance(goal, (int, float))
    card = {"title": "Bilen kyls" if cool else "Bilen värms", "short": f"{round(inside)}°" if known else "På",
            "text": ". ".join(filter(None, [f"Kupén är {round(inside)} °C" if known else "", f"Målet är {round(goal)} °C" if aim else ""])) or "Klimatet är igång",
            "icon": "mdi:car-seat-cooler" if cool else "mdi:car-seat-heater", "color": "#3d7cc9" if cool else "#e0672f"}
    if known and aim and isinstance(start, (int, float)) and abs(goal - start) >= 1:
        card["progress"] = max(0, min(100, round((inside - start) / (goal - start) * 100)))
    return card

async def _put(ha, kind, card, mem, now):
    old = mem.get(kind)
    if not card:
        # Kvar i minnet tills Home Assistant har tagit emot, annars blir rutan stående
        if old and await ha.live(TAGS[kind], None):
            mem.pop(kind)
        return
    same = old and old["title"] == card["title"] and old["short"] == card["short"] and old["text"][:16] == card["text"][:16]
    if same and now - old["sent"] < QUIET:
        old["at"] = now
    elif await ha.live(TAGS[kind], card, quiet=bool(old)):
        mem[kind] = {**{k: card[k] for k in ("title", "short", "text")}, "at": now, "sent": now, "start": (old or {}).get("start")}

async def show(ha, s):
    """Körs efter varje avläsning. Startar, uppdaterar och tar bort rutorna."""
    async with LOCK:
        mem, now, wish = store.load("live.json", {}), time.time(), hass.settings()
        on = wish["live"] and wish["notify"].startswith("mobile_app_")
        if not on and not mem:
            return
        charging = charge_card(s) if on else None
        if charging:
            charging = charge_card(s, await battery.live(ha, wish["phase"]) if wish["phase"] else None)
        start = (mem.get("heat") or {}).get("start")
        start = monitor.cabin(s) if start is None else start
        await _put(ha, "charge", charging, mem, now)
        await _put(ha, "heat", heat_card(s, start) if on else None, mem, now)
        if mem.get("heat"):
            mem["heat"]["start"] = start
        store.save("live.json", mem)

async def end(ha, *kinds):
    async with LOCK:
        mem = store.load("live.json", {})
        for kind in kinds:
            await _put(ha, kind, None, mem, 0)
        store.save("live.json", mem)

async def expire(ha):
    """Tar bort rutor som inte har fått nya värden, till exempel när Lynks egen app är inloggad."""
    old = [k for k, v in store.load("live.json", {}).items() if time.time() - v["at"] > LOST]
    if old:
        await end(ha, *old)
