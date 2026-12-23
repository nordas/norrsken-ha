"""Vaktläge: jämför avläsningar av den låsta, parkerade bilen och säger till när något ändras. Bilens kameror går inte att nå."""
import logging
import re
import time
from datetime import datetime
from zoneinfo import ZoneInfo
import monitor, route, store

EVERY = 120  # sekunder mellan avläsningarna
MOVED_KM = .2  # positionen kan hoppa lite fast bilen står still
QUIET = 3  # så många uteblivna svar i rad innan det sägs till
FILE = "vakt.json"

def load():
    return {"on": False, "state": "off", "base": None, "prev": None, "silent": 0, "at": None, "last": None, **store.load(FILE, {})}

def save(g):
    store.save(FILE, g)

def view(s):
    """Det som vaktas, ur en avläsning."""
    p = monitor.dig(s, "location", "vehicleLocation", "coordinates") or {}
    alarm = s.get("alarm")
    return {"lock": monitor.lock(s), "open": monitor.opened(s), "drive": monitor.driving(s), "alarm": str(alarm) if alarm else None,
            "pos": [p["latitude"], p["longitude"]] if p.get("latitude") is not None and p.get("longitude") is not None else None}

def changes(base, now):
    out = []
    if now["lock"] == "UNLOCKED":
        out.append("bilen är upplåst")
    out += [f"{x} är öppen" for x in now["open"] if x not in base["open"]]
    if now["drive"]:
        out.append("bilen är i körläge")
    if base["pos"] and now["pos"] and (far := route.km(base["pos"], now["pos"])) > MOVED_KM:
        out.append(f"bilen har flyttats {far:.1f} km".replace(".", ","))
    # Vilka ord larmet använder är inte känt, så bara tydliga ord räknas
    if now["alarm"] and now["alarm"] != base["alarm"] and re.search(r"TRIGGER|SOUND|INTRU|ALARM_ON", now["alarm"], re.I):
        out.append("bilens larm har gått")
    return out

def same(a, b):
    return bool(a) and all(a[k] == b[k] for k in ("lock", "open", "drive", "alarm"))

def step(g, now):
    """Nästa läge och det som ska larmas. Vakten börjar när två avläsningar i rad visar samma låsta bil."""
    g = {**g, "silent": 0}
    if g["base"]:
        found = changes(g["base"], now)
        # En uppgift som saknas ibland får inte tappas ur jämförelsen
        base = None if found else {**g["base"], "pos": g["base"]["pos"] or now["pos"], "alarm": now["alarm"] or g["base"]["alarm"]}
        return {**g, "base": base, "prev": None, "state": "waiting" if found else "guarding"}, found
    if now["lock"] != "LOCKED" or now["drive"]:
        return {**g, "prev": None, "state": "waiting"}, []
    if same(g["prev"], now):
        return {**g, "base": now, "prev": None, "state": "guarding"}, []
    return {**g, "prev": now, "state": "waiting"}, []

def expect():
    """Ägaren öppnar själv bilen från appen: börja om i stället för att larma."""
    g = load()
    if g["on"]:
        save({**g, "base": None, "prev": None, "state": "waiting"})

async def look(car, ha, note):
    """En avläsning. ha.ask skickar notisen med knappar."""
    token = load().get("base")
    try:
        s, reason = await car.watch(), "Lynks egen app är inloggad"
    except Exception as e:
        logging.warning("vaktläget: %s", type(e).__name__)
        s, reason = None, "Lynk & Co svarar inte"
    g = load()
    if not g["on"] or g.get("base") != token:  # avstängd eller omstartad under tiden
        return
    if not s or monitor.lock(s) not in ("LOCKED", "UNLOCKED"):
        g["silent"] += 1
        g["state"] = "paused" if g["silent"] >= QUIET else g["state"]
        save(g)
        if g["silent"] == QUIET:
            text = f"Vaktläget ser inte bilen: {reason if not s else 'bilen lämnar inte låsets läge'}. Det fortsätter av sig självt när svaren kommer tillbaka."
            note(text)
            await ha.notify(text)
        return
    g, found = step(g, view(s))
    g["at"] = datetime.now(ZoneInfo("Europe/Stockholm")).strftime("%H:%M")
    if found:
        g["last"] = {"at": time.strftime("%Y-%m-%d ") + g["at"], "text": ", ".join(found)}
    save(g)
    if found:
        text = "Vaktläget: " + ", ".join(found) + "."
        note(text)
        await ha.ask(text, ("find", "lock"), minutes=30)
