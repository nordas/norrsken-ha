"""Rutt med tank- och laddställen. Öppna OpenStreetMap-tjänster, ingen nyckel.
Start och mål skickas till dessa tjänster (inte bilens identitet eller ditt konto)."""
import asyncio
import logging
import math
import re
import aiohttp

GEO = "https://nominatim.openstreetmap.org/search"
OSRM = "https://router.project-osrm.org/route/v1/driving/"
# Fria servrar som ofta är överbelastade. Nästa frågas när den förra har svarat fel eller dröjt HEDGE sekunder
OVERPASS = ("https://ovp.dresel.systems/api/interpreter", "https://overpass.private.coffee/api/interpreter", "https://overpass-api.de/api/interpreter")
HEDGE = 5
# En annan sorts tjänst på samma kartdata. Den saknar öppettider och effekt, men har namn och plats
PHOTON = "https://photon.komoot.io/reverse"
HEADERS = {"User-Agent": "MinLynk/0.7.7 (privat bruk)"}
RESERVE_KM = 60
DOWN = "Karttjänsten svarar inte just nu. Försök igen om en stund."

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
    try:
        async with s.request(method, url, headers=HEADERS, timeout=aiohttp.ClientTimeout(total=20), **kw) as r:
            r.raise_for_status()
            return await r.json(content_type=None)
    except (aiohttp.ClientError, TimeoutError, ValueError) as e:
        logging.warning("karttjänst %s: %s", url.split("/")[2], getattr(e, "status", type(e).__name__))
        raise LookupError(DOWN) from e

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

def type2(tags):
    """Falskt bara när OpenStreetMap anger uttag och inget av dem passar en laddhybrid."""
    sockets = [k for k, v in tags.items() if re.fullmatch(r"socket:[a-z0-9_]+", k) and v != "no"]
    return not sockets or any(k in ("socket:type2", "socket:type2_cable") for k in sockets)

def label(t):
    street = " ".join(filter(None, (t.get("addr:street"), t.get("addr:housenumber"))))
    return t.get("name") or t.get("brand") or t.get("operator") or t.get("network") or street or None

# Det som går att utforska på kartan: OpenStreetMaps märkning, i ordning efter knapparna i appen
KINDS = {"charging_station": '"amenity"="charging_station"', "fuel": '"amenity"="fuel"',
         "food": '"amenity"~"^(restaurant|fast_food)$"', "cafe": '"amenity"="cafe"',
         "shop": '"shop"~"^(supermarket|convenience)$"', "parking": '"amenity"="parking"["access"!="private"]',
         "toilets": '"amenity"="toilets"', "hotel": '"tourism"~"^(hotel|motel|hostel|guest_house)$"',
         "sight": '"tourism"~"^(attraction|viewpoint|museum)$"'}
UNNAMED = {"charging_station": "Laddstation", "parking": "Parkering", "toilets": "Toalett", "sight": "Sevärdhet"}

def web_link(t):
    url = t.get("website") or t.get("contact:website") or ""
    return url if re.match(r"https?://", url) else None

PHOTON_TAGS = {"charging_station": ("amenity:charging_station",), "fuel": ("amenity:fuel",),
               "food": ("amenity:restaurant", "amenity:fast_food"), "cafe": ("amenity:cafe",),
               "shop": ("shop:supermarket", "shop:convenience"), "parking": ("amenity:parking",), "toilets": ("amenity:toilets",),
               "hotel": ("tourism:hotel", "tourism:motel", "tourism:hostel", "tourism:guest_house"),
               "sight": ("tourism:attraction", "tourism:viewpoint", "tourism:museum")}

async def first(calls, wait):
    """Första lyckade svaret. Nästa anrop startar när det förra har misslyckats eller dröjt wait sekunder."""
    running, queue, error = set(), list(calls), None
    try:
        while running or queue:
            if queue:
                running.add(asyncio.ensure_future(queue.pop(0)()))
            done, running = await asyncio.wait(running, timeout=wait if queue else None, return_when=asyncio.FIRST_COMPLETED)
            for t in done:
                try:
                    return t.result()
                except LookupError as e:
                    error = e
        raise error
    finally:
        for t in running:
            t.cancel()

async def overpass(s, url, q):
    data = await _json(s, "POST", url, data={"data": q})
    # Överbelastade servrar svarar ibland 200 utan träffar, med felet i remark
    if not isinstance(data, dict) or not data.get("elements") and "error" in str(data.get("remark", "")).lower():
        logging.warning("karttjänst %s: ofullständigt svar", url.split("/")[2])
        raise LookupError(DOWN)
    return data.get("elements", [])

async def photon(s, kind, points, radius, digits):
    """Reserv när ingen Overpass-server svarar. Högst åtta punkter, eftersom servern är till för enstaka frågor."""
    step = max(1, -(-len(points) // 8))
    answers = await asyncio.gather(*(_json(s, "GET", PHOTON, params={"lat": f"{a:.{digits}f}", "lon": f"{b:.{digits}f}", "radius": str(max(1, round(radius / 1000))), "limit": "40", "osm_tag": tag})
                                     for a, b in points[::step] for tag in PHOTON_TAGS[kind]))
    out = {}
    for f in (f for a in answers for f in a.get("features", [])):
        p, (lon, lat) = f.get("properties", {}), f["geometry"]["coordinates"]
        out[p.get("osm_type"), p.get("osm_id")] = {"lat": lat, "lon": lon, "tags": {k: v for k, v in (
            ("name", p.get("name")), ("addr:street", p.get("street")), ("addr:housenumber", p.get("housenumber"))) if v}}
    return list(out.values())

async def pois(s, kind, points, radius, digits=4):
    coords = ",".join(f"{a:.{digits}f},{b:.{digits}f}" for a, b in points)
    q = f'[out:json][timeout:30];nwr[{KINDS[kind]}](around:{radius},{coords});out center 200;'
    try:
        found = await first([lambda u=url: overpass(s, u, q) for url in OVERPASS], HEDGE)
    except LookupError:
        found = await photon(s, kind, points, radius, digits)
    out = []
    for e in found:
        c = e.get("center", e)
        t = e.get("tags", {})
        if kind == "charging_station" and not type2(t):
            continue
        out.append({"name": label(t) or UNNAMED.get(kind, "Okänd"), "lat": c["lat"], "lon": c["lon"], "kw": power(t),
                    "hours": t.get("opening_hours"), "phone": t.get("phone") or t.get("contact:phone"), "web": web_link(t)})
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
