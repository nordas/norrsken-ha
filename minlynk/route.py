"""Rutt med tank- och laddställen. Öppna OpenStreetMap-tjänster, ingen nyckel.
Start och mål skickas till dessa tjänster (inte bilens identitet eller ditt konto)."""
import math
import re
import aiohttp

GEO = "https://nominatim.openstreetmap.org/search"
OSRM = "https://router.project-osrm.org/route/v1/driving/"
OVERPASS = "https://overpass-api.de/api/interpreter"
HEADERS = {"User-Agent": "MinLynk/0.2 (privat bruk)"}
RESERVE_KM = 60

def km(a, b):
    la1, lo1, la2, lo2 = map(math.radians, (*a, *b))
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 12742 * math.asin(math.sqrt(h))

def cumulative(line):
    d = [0.0]
    for a, b in zip(line, line[1:]):
        d.append(d[-1] + km(a, b))
    return d

def windows(total, now_km, full_km, reserve=RESERVE_KM):
    """Sträckor (från_km, till_km) där man bör tanka. Antar full tank efter varje stopp."""
    out, reach = [], max(now_km - reserve, 0)
    step = full_km - reserve
    while reach < total:
        if step <= 20 or len(out) >= 8:
            raise ValueError("räckvidden räcker inte för att planera")
        lo = max(reach - 100, 0)
        if out:
            lo = max(lo, out[-1][1] + 1)
        out.append((lo, reach))
        reach += step
    return out

def segment(line, dist, lo, hi, every=8):
    pts, last = [], -every
    for p, d in zip(line, dist):
        if lo <= d <= hi and d - last >= every:
            pts.append(p); last = d
    return pts or [min(zip(line, dist), key=lambda x: abs(x[1] - hi))[0]]

async def _json(s, method, url, **kw):
    async with s.request(method, url, headers=HEADERS, timeout=aiohttp.ClientTimeout(total=40), **kw) as r:
        r.raise_for_status()
        return await r.json(content_type=None)

async def geocode(s, text):
    hits = await _json(s, "GET", GEO, params={"q": text, "format": "json", "limit": 1})
    if not hits:
        raise LookupError(f"Hittar inte platsen: {text}")
    return (float(hits[0]["lat"]), float(hits[0]["lon"])), hits[0]["display_name"]

def power(tags):
    """Högsta effekt i kW som OpenStreetMap anger, annars None."""
    found = []
    for k, v in tags.items():
        if k.endswith("output"):
            found += [float(x.replace(",", ".")) for x in re.findall(r"(\d+(?:[.,]\d+)?)\s*kW", v, re.I)]
    return round(max(found)) if found else None

async def pois(s, amenity, points, radius):
    coords = ",".join(f"{a:.4f},{b:.4f}" for a, b in points)
    q = f'[out:json][timeout:30];nwr["amenity"="{amenity}"](around:{radius},{coords});out center 60;'
    data = await _json(s, "POST", OVERPASS, data={"data": q})
    out = []
    for e in data.get("elements", []):
        c = e.get("center", e)
        t = e.get("tags", {})
        out.append({"name": t.get("name") or t.get("brand") or t.get("operator") or "Okänd", "lat": c["lat"], "lon": c["lon"], "kw": power(t)})
    return out

async def plan(s, start, dest_text, now_km, full_km):
    dest, label = await geocode(s, dest_text)
    url = f"{OSRM}{start[1]},{start[0]};{dest[1]},{dest[0]}"
    r = (await _json(s, "GET", url, params={"overview": "full", "geometries": "geojson"}))["routes"][0]
    line = [(la, lo) for lo, la in r["geometry"]["coordinates"]]
    dist = cumulative(line)
    total = r["distance"] / 1000
    stops = []
    for lo, hi in windows(total, now_km, full_km):
        found = await pois(s, "fuel", segment(line, dist, lo, hi), 1500)
        for f in found:
            f["km"] = round(dist[min(range(0, len(line), 3), key=lambda i: km(line[i], (f["lat"], f["lon"])))])
        found = sorted((f for f in found if f["km"] <= hi + 2), key=lambda f: -f["km"])[:5]
        stops.append({"before_km": round(hi), "stations": found})
    chargers = (await pois(s, "charging_station", [dest], 3000))[:8]
    return {"dest": label, "km": round(total), "hours": round(r["duration"] / 3600, 1),
            "stops": stops, "chargers": chargers}
