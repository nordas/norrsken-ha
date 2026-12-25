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
HEADERS = {"User-Agent": "MinLynk/0.9.11 (privat bruk)"}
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
            raise LookupError("Räckvidden räcker inte för att föreslå tankställen.")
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

def cost(tags):
    """(gratis, pris) för en laddare enligt OpenStreetMap. gratis är None när ingen har fyllt i det."""
    fee, charge = tags.get("fee", "").lower(), (tags.get("charge") or "").strip()[:60]
    free = True if fee == "no" else False if fee.startswith("yes") or charge else None
    return free, None if free else charge or None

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
        if kind == "charging_station":
            free, charge = cost(t)
            out[-1].update(brand=" ".join(filter(None, (t.get("operator"), t.get("network"), t.get("brand")))) or None, free=free, price=charge, guests=t.get("access") in ("customers", "permissive", "private"))
        elif kind == "fuel":
            out[-1]["brand"] = t.get("brand") or t.get("operator")
    return out

def thin(line, most=1200):
    """Glesar ut linjen så att den går snabbt att räkna på och rita. Första och sista punkten är alltid med."""
    step = max(1, -(-len(line) // most))
    return line[::step] + ([line[-1]] if (len(line) - 1) % step else [])

async def drive(s, points):
    """Vägen genom punkterna i ordning: linje, sträcka och tid för hela resan och för varje del."""
    url = OSRM + ";".join(f"{lo},{la}" for la, lo in points)
    data = await _json(s, "GET", url, params={"overview": "full", "geometries": "geojson"})
    if not data.get("routes"):
        raise LookupError("Hittar ingen väg dit.")
    r = data["routes"][0]
    line = thin([(la, lo) for lo, la in r["geometry"]["coordinates"]])
    legs = [{"km": round(x["distance"] / 1000, 1), "min": round(x["duration"] / 60)} for x in r["legs"]]
    return {"line": line, "km": r["distance"] / 1000, "min": round(r["duration"] / 60), "legs": legs}

def distances(trip):
    """Avstånd från starten för varje punkt på linjen. Skalas så att slutet stämmer med vägens längd."""
    d = cumulative(trip["line"])
    k = trip["km"] / d[-1] if d[-1] else 1
    return [x * k for x in d]

def beside(trip, dist, found, most_km):
    """Lägger till hur långt in på vägen (at) och hur långt från vägen (off) varje plats ligger. Släpper dem som ligger för långt bort."""
    out = []
    for f in found:
        off, i = min((km(p, (f["lat"], f["lon"])), i) for i, p in enumerate(trip["line"]))
        if off <= most_km:
            out.append({**f, "at": round(dist[i], 1), "off": round(off, 1)})
    return sorted(out, key=lambda f: f["at"])

async def along(s, trip, kind):
    """Platser av en sort nära vägen, i den ordning man passerar dem."""
    dist = distances(trip)
    pts = segment(trip["line"], dist, 0, trip["km"], every=max(3, trip["km"] / 50))
    return beside(trip, dist, await pois(s, kind, pts, 2000), 3)

async def fuel_stops(s, trip, now_km, full_km):
    """Var man behöver tanka, med mackar före varje gräns."""
    dist, stops = distances(trip), []
    for lo, hi in windows(trip["km"], now_km, full_km):
        found = beside(trip, dist, await pois(s, "fuel", segment(trip["line"], dist, lo, hi), 1500), 3)
        stops.append({"before_km": round(hi), "stations": sorted((f for f in found if lo - 2 <= f["at"] <= hi + 2), key=lambda f: -f["at"])[:5]})
    return stops

# Sökning på namn och adress medan man skriver
SEARCH = "https://photon.komoot.io/api/"
TOWNS = ("city", "town", "village", "municipality", "suburb", "hamlet")

def words(text):
    return re.sub(r"[^\w]+", " ", text.lower()).split()

def rank(hit, text):
    """Orter som börjar på det man skrivit, sedan samma namn, sedan alla ord i namn och adress. Närmast först i varje grupp."""
    name, want = " ".join(words(hit["name"])), " ".join(words(text))
    joined, whole = name.replace(" ", ""), words(hit["name"] + " " + hit["where"])
    if hit["town"] and name.startswith(want):
        return 0 if hit["town"] in ("city", "town") else 1
    if joined.startswith(want.replace(" ", "")):
        return 1
    return 2 if all(any(x.startswith(w) for x in whole) for w in words(text)) else 3

async def search(s, text, spots, final=False):
    """Träffar runt punkterna. final är sant när man tryckt på sök: då frågas även reservtjänsterna."""
    async def ask(spot):
        return await _json(s, "GET", SEARCH, params={"q": text, "lat": f"{spot[0]:.2f}", "lon": f"{spot[1]:.2f}", "zoom": "10", "limit": "15", "lang": "default"})
    answers = await asyncio.gather(*map(ask, spots), return_exceptions=True)
    good, out = [a for a in answers if isinstance(a, dict)], {}
    for f in (f for a in good for f in a.get("features", [])):
        p, (lon, lat) = f.get("properties", {}), f["geometry"]["coordinates"]
        street = " ".join(filter(None, (p.get("street"), p.get("housenumber"))))
        name = p.get("name") or street
        if not name:
            continue
        where = [x for x in (street, p.get("city") or p.get("district") or p.get("county"), None if p.get("countrycode") == "SE" else p.get("country")) if x and x != name]
        out[name, round(lat, 3), round(lon, 3)] = {"name": name, "where": ", ".join(where), "lat": lat, "lon": lon, "town": p["osm_value"] if p.get("osm_key") == "place" and p.get("osm_value") in TOWNS else None}
    found, error = list(out.values()), next((a for a in answers if isinstance(a, Exception)), None)
    if final and not any(rank(h, text) < 3 for h in found):
        found += await by_name(s, text, spots[0])
        if not found:
            try:
                (lat, lon), full = await geocode(s, text)
                name, _, where = full.partition(", ")
                found = [{"name": name, "where": where, "lat": lat, "lon": lon, "town": None}]
            except LookupError as e:
                error = None if good and str(e) != DOWN else e
    if not found and error:
        raise error if isinstance(error, LookupError) else LookupError(DOWN)
    return found

async def by_name(s, text, spot):
    """Ställen med namnet inom tio mil, även när mellanslagen skiljer. Tyst när ingen server svarar."""
    name = " ?".join(re.sub(r"[^\w]", "", text))
    if len(name) < 7:
        return []
    q = f'[out:json][timeout:25];nwr["name"~"^{name}",i](around:100000,{spot[0]:.2f},{spot[1]:.2f});out center 40;'
    try:
        found = await first([lambda u=url: overpass(s, u, q) for url in OVERPASS], HEDGE)
    except LookupError:
        return []
    return [{"name": e["tags"]["name"], "where": ", ".join(filter(None, (" ".join(filter(None, (e["tags"].get("addr:street"), e["tags"].get("addr:housenumber")))), e["tags"].get("addr:city")))),
             "lat": (c := e.get("center", e))["lat"], "lon": c["lon"], "town": None} for e in found if e.get("tags", {}).get("name")]
