"""12 V-batteriet. Bilen lämnar bara spänningen, så varje avläsning sparas för att visa hur den ändras."""
import time
from datetime import datetime, timedelta, timezone
from monitor import dig
import store

CHARGING = 13.0  # däröver laddas batteriet, och spänningen säger inget om hur det mår
WEAK = 12.2      # däunder är ett vilande batteri ungefär halvt eller mindre
KEEP = 600

def reading(s):
    """(tid i sekunder, volt) för den avläsning som finns i s, annars None."""
    v, at = dig(s, "old", "record", "battery", "voltage"), s.get("_old_at") or s.get("_at")
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not 5 < v < 20 or not at:
        return None
    return round(datetime.fromisoformat(at.replace("Z", "+00:00")).timestamp()), round(v, 2)

def remember(s):
    """Sparar avläsningen. Ger en text att larma om när ett vilande batteri just har blivit svagt."""
    got, rows = reading(s), store.load("volt.json", {}).get("list", [])
    if not got or rows and got[0] <= rows[-1][0]:
        return None
    store.save("volt.json", {**store.load("volt.json", {}), "list": [*rows, got][-KEEP:]})
    if got[1] < WEAK and (not rows or rows[-1][1] >= WEAK):
        return f"12 V-batteriet är svagt ({got[1]:g} V). Kör eller ladda bilen.".replace(".", ",", 1)

async def seed(ha):
    """Hämtar en gång det som Home Assistant redan har sparat."""
    data = store.load("volt.json", {})
    if data.get("seeded"):
        return
    start = (datetime.now(timezone.utc) - timedelta(days=30)).strftime("%Y-%m-%dT%H:%M:%SZ")
    rows = []
    for x in await ha.history("sensor.min_lynk_12v", start):
        try:
            v, at = float(x["state"]), datetime.fromisoformat(x["last_changed"].replace("Z", "+00:00")).timestamp()
        except (KeyError, ValueError):
            continue
        v = v / 10 if 60 < v < 200 else v  # före 0.7.1 stod värdet i tiondels volt
        if 5 < v < 20:
            rows.append((round(at), round(v, 2)))
    data = store.load("volt.json", {})
    own = data.get("list", [])
    rows = [r for r in rows if not own or r[0] < own[0][0] - 60]
    if rows or own:
        store.save("volt.json", {"seeded": True, "list": [*rows, *own][-KEEP:]})

def summary():
    rows = store.load("volt.json", {}).get("list", [])
    month = [r for r in rows if r[0] > time.time() - 30 * 86400]
    return {"list": month, "low": min((v for _, v in month), default=None), "high": max((v for _, v in month), default=None),
            "rest": next((r for r in reversed(rows) if r[1] < CHARGING), None), "weak": WEAK, "charging": CHARGING}
