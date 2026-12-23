"""Bensinpris och elpris. Ingen öppen källa har det verkliga priset på varje mack i Sverige.
Därför räknas ett ungefärligt pris från kedjornas egna listpriser och hur kedjorna brukar ligga mot dem."""
import asyncio, html, logging, re, time
import aiohttp
import route, store

# Listpris för företagskort. Sidorna är öppna och visar dagens pris
SOURCES = {"Circle K": ("https://www.circlek.se/foretag/drivmedel/priser",
                        r"Produktnamn:?\s*miles 95\s*Pris:?\s*(\d+,\d+)\s*Ändringsdatum:?\s*(\d{4}-\d\d-\d\d)"),
           "Preem": ("https://www.preem.se/foretag/listpriser/",
                     r"Preem Evolution Bensin 95\s*Pris inkl\. moms:?\s*(\d+,\d+)\s*kr/l\s*Gäller fr\.? ?om:?\s*(\d{4}-\d\d-\d\d)")}
FRESH = 3 * 3600
OLD = 7 * 86400  # äldre listpris än så visas inte
# Kedjans vanliga nivå mot listpriset, kr per liter (Konkurrensverket, rapport 2024:6)
STAFFED, PUMPS, OTHER = -.07, -.26, -.20
LEVELS = (("circle k", STAFFED), ("okq8", STAFFED), ("ok q8", STAFFED), ("preem", STAFFED), ("st1", STAFFED), ("shell", STAFFED),
          ("ingo", PUMPS), ("tanka", PUMPS), ("qstar", PUMPS), ("din-x", PUMPS), ("din x", PUMPS))

def parse(page, pattern):
    text = re.sub(r"<script[\s\S]*?</script>|<style[\s\S]*?</style>|<[^>]+>", " ", page, flags=re.I)
    m = re.search(pattern, re.sub(r"\s+", " ", html.unescape(text)), re.I)
    price = float(m[1].replace(",", ".")) if m else None
    return (price, m[2]) if price and 8 < price < 40 else None  # en omgjord sida får aldrig ge ett orimligt pris

async def fetch(s, name):
    url, pattern = SOURCES[name]
    try:
        async with s.get(url, headers=route.HEADERS, timeout=aiohttp.ClientTimeout(total=12)) as r:
            r.raise_for_status()
            found = parse(await r.text(), pattern)
    except (aiohttp.ClientError, TimeoutError, ValueError) as e:
        logging.warning("listpris %s: %s", name, getattr(e, "status", type(e).__name__))
        return None
    if not found:
        logging.warning("listpris %s: hittar inget pris på sidan", name)
    return found

LOCK = asyncio.Lock()

async def petrol(s):
    """{"price", "date", "from"} för bensin 95, eller None. Frågar sidorna högst var tredje timme."""
    async with LOCK:
        saved = store.load("prices.json", {})
        if time.time() - saved.get("tried", 0) >= FRESH:
            got = {n: x for n, x in zip(SOURCES, await asyncio.gather(*(fetch(s, n) for n in SOURCES))) if x}
            if got:
                saved = {"at": time.time(), "price": round(sum(p for p, _ in got.values()) / len(got), 2),
                         "date": max(d for _, d in got.values()), "from": list(got)}
            # Svarar ingen försöker appen igen om en kvart
            saved["tried"] = time.time() - (0 if got else FRESH - 900)
            store.save("prices.json", saved)
    return {k: saved[k] for k in ("price", "date", "from")} if time.time() - saved.get("at", 0) < OLD else None

def at_station(listed, name):
    n = (name or "").lower()
    return round(listed["price"] + next((v for k, v in LEVELS if re.search(rf"\b{re.escape(k)}\b", n)), OTHER), 1)

async def add(s, kind, found):
    """Ungefärligt pris på varje mack. Kopior, så att sparade träffar inte får gårdagens pris."""
    listed = await petrol(s) if kind == "fuel" and found else None
    return [{**f, "price": at_station(listed, f"{f.get('brand') or ''} {f['name']}")} for f in found] if listed else found
