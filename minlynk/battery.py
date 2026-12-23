"""Uppskattad batterihälsa. Lynk lämnar inget värde, så den räknas fram ur en lång laddning hemma:
hur mycket el en av husets faser drog jämfört med hur många procent batteriet fick."""
import statistics, time
from datetime import datetime, timedelta, timezone
import store

NEW_KWH, GROSS_KWH = 14.1, 17.6  # användbart och totalt i en ny 01 laddhybrid, enligt auto motor und sport
EFFICIENCY = .88   # andel av elen ur uttaget som hamnar i batteriet vid 230 V. Antagen, därav osäkerheten
MARGIN = 7         # procentenheter
GAIN = 40          # så många procent måste laddas för att det ska gå att räkna
BIN = 300
LOOK = 3           # dygn bakåt
EVERY = 6 * 3600

def bins(rows):
    """Lasten i varje femminutersperiod: den nivå som underskrids en femtedel av tiden, så att korta toppar inte räknas."""
    out = {}
    for (t, w), (end, _) in zip(rows, rows[1:] + [(rows[-1][0] + 1, 0)] if rows else []):
        while t < end:
            b = int(t // BIN)
            stop = min(end, (b + 1) * BIN)
            out.setdefault(b, []).append((w, stop - t))
            t = stop
    low = {}
    for b, parts in out.items():
        left = sum(s for _, s in parts) / 5
        for w, s in sorted(parts):
            left -= s
            if left <= 0:
                low[b] = w
                break
    return low

def charges(load, soc):
    """Laddningar som går att räkna på. load och soc är [(tid i sekunder, värde)] i tidsordning."""
    low = bins(load)
    if len(low) < 12:
        return []
    keys, values = sorted(low), sorted(low.values())
    floor = values[len(values) // 20]
    limit = floor + 1000
    runs, last = [], None
    for b in keys:
        if low[b] >= limit:
            if last is not None and b - last <= 2:
                runs[-1].append(b)
            else:
                runs.append([b])
            last = b
    out = []
    for run in runs:
        level = statistics.median(low[b] for b in run)
        run = [b for b in run if low[b] >= floor + .6 * (level - floor)]  # annan last intill laddningen hör inte dit
        around = [sorted(x)[len(x) // 4] for x in ([low[b] for b in range(run[0] - 7, run[0] - 1) if b in low],
                                                 [low[b] for b in range(run[-1] + 2, run[-1] + 8) if b in low]) if x]
        if len(around) < 2:  # pågår än, eller började före det som är hämtat
            continue
        watts = level - sum(around) / 2
        start, end = run[0] * BIN, (run[-1] + 1) * BIN
        before = [p for t, p in soc if t <= start][-1:]
        during = [p for t, p in soc if start < t <= end + 1800]
        if not during or not 1200 <= watts <= 4200:
            continue
        first, final = min(before + during), max(during)
        if final - first < GAIN:
            continue
        kwh = watts / 1000 * (end - start) / 3600
        health = round(kwh * EFFICIENCY / ((final - first) / 100) / NEW_KWH * 100)
        if 50 <= health <= 115:
            out.append({"end": end, "kwh": round(kwh, 1), "from": first, "to": final, "health": min(health, 100)})
    return out

def points(rows):
    out = []
    for r in rows or []:
        try:
            out.append((datetime.fromisoformat(r.get("last_changed") or r["last_updated"]).timestamp(), float(r["state"])))
        except (KeyError, TypeError, ValueError):
            continue
    return out

async def check(ha, sensor):
    """Letar efter en ny laddning att räkna på. Sparar varje laddning en gång."""
    known = store.load("battery.json", {"list": []})
    if sensor and ha.token:
        start = (datetime.now(timezone.utc) - timedelta(days=LOOK)).strftime("%Y-%m-%dT%H:%M:%SZ")
        found = charges(points(await ha.history(sensor, start)), points(await ha.history("sensor.min_lynk_batteri", start)))
        for c in found:
            if all(abs(c["end"] - x["end"]) > 3600 for x in known["list"]):
                known["list"].insert(0, c)
        known["list"] = sorted(known["list"], key=lambda c: -c["end"])[:60]
    store.save("battery.json", {**known, "at": time.time()})

def summary():
    """Medel av de tre senaste laddningarna, eller None innan någon har gått att räkna på."""
    rows = store.load("battery.json", {"list": []})["list"]
    return {"now": round(statistics.mean(x["health"] for x in rows[:3])) if rows else None, "margin": MARGIN, "new": NEW_KWH, "gross": GROSS_KWH, "list": rows}
