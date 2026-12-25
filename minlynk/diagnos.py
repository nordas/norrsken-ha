"""Läser filerna från Lynks dataportal (data.lynkco.biz, Diagnostics): felkoder, parametrar och mjukvara i styrenheterna.
Bara en sammanfattning sparas. Serienummer, nycklar och tider för enskilda körningar läggs aldrig undan."""
import re, time
from datetime import datetime, timedelta
import store

NAMES = {"FLC": "Kameran i vindrutan", "FLR": "Radarn fram", "HCML": "Vänster strålkastare", "HCMR": "Höger strålkastare", "PSCM": "Servostyrningen", "CEM": "Bilens centralenhet",
         "ECM": "Motorstyrningen", "BECM": "Drivbatteriet", "TCM": "Växellådan", "OBC": "Laddaren i bilen", "DIM": "Instrumenten", "IHU": "Bilens skärm",
         "TEM": "Uppkopplingen", "SRS": "Krockkuddarna", "DDM": "Förardörren", "PDM": "Passagerardörren", "CCM": "Klimatanläggningen", "AUD": "Ljudet",
         "SODL": "Döda vinkeln vänster", "SODR": "Döda vinkeln höger", "POT": "Bakluckan"}
# Vad enheten sköter i en bil. Det säger inte vad en viss uppdatering ändrade.
DOES = {"OBC": "Gör om elen från uttaget så att den kan laddas i batteriet.", "BECM": "Övervakar drivbatteriets celler, temperatur och laddnivå.",
        "CCM": "Styr värme, kyla och förvärmning.", "CEM": "Styr bland annat lås, larm och belysning, och kopplar ihop styrenheterna.",
        "TEM": "Sköter kontakten mellan bilen och Lynks app.", "ECM": "Styr bensinmotorn.", "TCM": "Styr växellådan.", "IHU": "Skärmen i mitten.",
        "DIM": "Skärmen bakom ratten.", "SRS": "Styr krockkuddar och bältessträckare.", "DDM": "Styr fönster, lås och spegel i dörren.", "PDM": "Styr fönster, lås och spegel i dörren.",
        "AUD": "Styr ljudet i bilen.", "PSCM": "Styr rattens servo."}
# Till april 2025 stod adresser i stället för namn. Paren framgår av att samma felkod fortsätter under namnet.
OLD = {"1442": "FLC", "1444": "FLR", "1BB3": "HCML", "1612": "PSCM", "1A01": "CEM", "1630": "ECM"}
# De två sista tecknen i koden har samma betydelse för alla bilmärken (SAE J2012)
KINDS = {"11": "kortslutning till jord", "29": "ogiltig signal", "47": "omstart av styrenheten", "68": "händelse", "77": "nådde inte sitt läge",
         "78": "felaktig inriktning", "81": "ogiltiga data", "82": "data som inte uppdaterades", "86": "ogiltig signal", "87": "uteblivet meddelande", "97": "blockerad eller skymd"}
LIFE = {"km": ("ECM", "Total Distance Traveled (Lifetime)"), "liters": ("ECM", "Total Fuel Consumed (Lifetime)"), "kwh": ("ECM", "Total grid energy into the battery (Lifetime)"),
        "electric": ("ECM", "Total distance traveled in charge depleting operation with engine off (Lifetime)"), "hours": ("DIM", "Current Engine Time"), "starts": ("CEM", "Number Of Key Starts")}
HEALTH = {"capacity": "State Of Health Pack Capacity", "power": "State Of Health Pack Power", "ah": "Minimum Cell Capacity"}

def code(raw):
    """Lynks sex tecken till vanligt skrivsätt: 505F97 är C105F-97."""
    if not re.fullmatch(r"[0-9A-Fa-f]{6}", raw):
        return raw[:20]
    first = int(raw[0], 16)
    return f"{'PCBU'[first >> 2]}{first & 3}{raw[1:4]}-{raw[4:]}".upper()

def number(text):
    m = re.match(r"-?\d+(\.\d+)?", str(text))
    return float(m[0]) if m else None

def latest(rows):
    """{(styrenhet, namn): (tid, värde)} med det senaste värdet."""
    out = {}
    for at in sorted(rows):
        for x in rows[at]:
            out[x["ecuName"], x["description"]] = (at, x["value"])
    return out

MONTHS = "januari februari mars april maj juni juli augusti september oktober november december".split()
ALARM = {3: "rörelse i kupén", 8: "vänster bakdörr"}  # de orsaker som setts i en riktig fil

def sv(x, decimals=0):
    return f"{x:,.{decimals}f}".replace(",", "\u00a0").replace(".", ",")

def memory(rows, now):
    """Det begripliga i styrenheternas minne, som grupper med färdig text. Tider för enskilda körningar tas aldrig med."""
    get = lambda ecu, name: number(now[ecu, name][1]) if (ecu, name) in now else None
    times = lambda *names: (sum(v), " gånger") if (v := [n for x in names if (n := get("CEM", x)) is not None]) else (None, "")
    show = lambda v, unit="", decimals=0: None if v is None else sv(v, decimals) + unit
    ratio = lambda a, b, unit: sv(a / b * 10, 2) + unit if a and b and b > 0 else None
    km, liters = get(*LIFE["km"]), get(*LIFE["liters"])
    mixed, plus = (get("ECM", f"Total distance traveled in {x} (Lifetime)") for x in
                   ("charge depleting operation with engine running", "driver-selectable charge increasing operation"))
    burnt, extra = (get("ECM", f"Total fuel consumed in {x} (Lifetime)") for x in ("charge depleting operation", "driver-selectable charge increasing operation"))
    electric = get(*LIFE["electric"])
    whole = None not in (km, liters, mixed, plus, burnt, extra, electric)
    service = get("DIM", "Time Since Last Service")
    served = datetime.fromisoformat(now["DIM", "Time Since Last Service"][0].replace("Z", "+00:00")) - timedelta(seconds=service) if service else None
    clears = []  # mätarställningar där motorns felkoder raderades, en per tillfälle
    days = {}  # en avläsning kommer uppdelad på flera tider samma dag
    for at in sorted(rows):
        days.setdefault(at[:10], {}).update({x["description"]: number(x["value"]) for x in rows[at] if x["ecuName"] == "ECM"})
    for one in days.values():
        total, since = one.get("Total Distance Traveled (Lifetime)"), one.get("Distance since DTCs cleared")
        if total is not None and since is not None and not any(abs(c - (total - since)) < 50 for c in clears):
            clears.append(total - since)
    warned = sorted({n for x in ("last warning (n)", "warning (n-1)", "warning (n-2)", "warning (n-3)") if (n := get("VDDM", f"Odometer count at {x}"))})
    warned = [w for i, w in enumerate(warned) if not i or w - warned[i - 1] > 25]
    alarms = [ALARM.get(int(n), f"orsak {int(n)}") for i in range(1, 11) if (n := get("CEM", f"Alarm Status, Alarm Trigger cause #{i}"))]
    crank = get("CEM", "Battery Voltage Min During Cold Crank")
    drain = {x: get("CEM", f"Range {x} mA") for x in ("0 to -9", "-10 to -19", "-20 to -29", "-30 to -39", "-40 to -79", "-80 to -119")}
    most = max((x for x in drain if drain[x]), key=lambda x: drain[x], default=None)
    groups = [
        ("Händelser", [
            ("Senaste service", f"{served.day} {MONTHS[served.month - 1]} {served.year}" if served else None),
            ("Mätaren vid servicen", show(get("DIM", "Distance at Service"), " km")),
            ("Motorns felkoder raderade", ", ".join("vid " + sv(c) + " km" for c in clears) or None),
            ("Däckvarningar", ", ".join("vid " + sv(w) + " km" for w in warned) or None),
            ("Larmet har löst ut för", ", ".join(alarms) or None),
            ("Extra ström till autobromsen", show(*times("Counter for Increased Voltage Request at Cmbb"))),
            ("Extra ström vid undanmanöver", show(*times("Counter for Increased Voltage Request at Evasive Manouver")))]),
        ("Körningar och parkering", [
            ("Under 10 minuter", show(*times("Driving 0 – 10min"))), ("10 till 30 minuter", show(*times("Driving 10 – 30min"))),
            ("30 till 90 minuter", show(*times("Driving 30 – 90min"))), ("Över 90 minuter", show(*times("Driving > 90min"))),
            ("Parkerad 20 till 80 timmar", show(*times("Abandoned 20 – 80h"))), ("Parkerad längre än så", show(*times("Abandoned 80 – 500h", "Abandoned >500h")))]),
        ("Förbrukning sedan ny", [
            ("På el", ratio(get("ECM", "Total grid energy consumed in charge depleting operation with engine off (Lifetime)"), electric, " kWh per mil")),
            ("Med urladdat batteri", ratio(liters - burnt - extra, km - electric - mixed - plus, " liter per mil") if whole else None),
            ("Körsträcka så", show((km - electric - mixed - plus) / 10, " mil") if whole else None)]),
        ("12 V-batteriet", [
            ("Tid i bilen", show(get("CEM", "Vehicle Battery - Time In Service"), " dagar")),
            ("Avstängt för att spara ström", show(*times("Shut Down Counter"))),
            ("Laddat under 50 %", show(*times("Battery State of Charge Counter For Range 0-24 %", "Battery State of Charge Counter For Range 25-49 %"))),
            ("Lägsta spänning vid kallstart", show(crank, " V")),
            ("Drar oftast när bilen sover", "{} till {} mA".format(*sorted((int(p.lstrip("-")) for p in most.split(" to ")))) if most else None)]),
        ("Drivlinan", [
            ("Elmotorns högsta temperatur", show(get("IGM", "Max temp motor sensor 1"), " °C")),
            ("Fel i växellådans logg", show(get("TCM", "Number of overall errors reported since last clear"))),
            ("Energi kvar vid avläsningen", show(e / 1000, " kWh", 1) if (e := get("BECM", "Usable energy remaining")) is not None else None)]),
    ]
    return [{"title": t, "rows": kept} for t, r in groups if (kept := [list(x) for x in r if x[1] is not None])]

def parameters(rows):
    now = latest(rows)
    get = lambda key: number(now[key][1]) if key in now else None
    cells = [n for (ecu, name), (_, v) in now.items() if ecu == "BECM" and re.fullmatch(r"SOH Capacity Cell \d+", name) and (n := number(v)) is not None]
    lamp = now.get(("ECM", "Malfunction Indicator Lamp (MIL) Status"))
    return {"at": max(rows), "memory": memory(rows, now), "health": {**{k: get(("BECM", name)) for k, name in HEALTH.items()}, "cells": len(cells), "low": min(cells, default=None), "high": max(cells, default=None),
                                        "at": now.get(("BECM", HEALTH["capacity"]), (None,))[0]},
            "life": {**{k: get(key) for k, key in LIFE.items()}, "at": now.get(LIFE["km"], (None,))[0]},
            "engine": {"at": lamp[0], "lamp": number(lamp[1]) != 0, "codes": get(("ECM", "# of DTCs stored in this ECU"))} if lamp else None}

def trouble(rows):
    """Varje felkod en gång, den senast sedda först."""
    seen = {}
    for at in sorted(rows):
        for x in rows[at]:
            unit = OLD.get(x["ecuName"], x["ecuName"])
            c = seen.setdefault((unit, x["description"]), {"code": code(x["description"]), "unit": NAMES.get(unit, "Styrenhet " + unit[:12]),
                                                           "kind": KINDS.get(x["description"][-2:]), "first": at, "times": 0})
            c["last"], c["times"] = at, c["times"] + 1
    return {"at": max(rows), "list": sorted(seen.values(), key=lambda c: c["last"], reverse=True)}

def software(rows):
    """När mjukvaran i styrenheterna byttes, den senaste gången först."""
    parts = lambda at: {x["nodeName"]: sorted(s["softwarePartNumber"] for s in x["softwares"]) for x in rows[at]}
    order, out = sorted(rows), []
    for a, b in zip(order, order[1:]):
        old, new = parts(a), parts(b)
        changed = [{"unit": NAMES.get(n, f"Styrenhet {n}"), "does": DOES.get(n), "out": sorted(set(old[n]) - set(new[n])), "in": sorted(set(new[n]) - set(old[n]))}
                   for n in new if n in old and old[n] != new[n]]
        if changed:
            out.insert(0, {"at": b, "units": sorted(changed, key=lambda c: c["unit"])})
    return {"at": order[-1], "units": len(rows[order[-1]]), "changes": out}

READERS = {"parameters": parameters, "dtcs": trouble, "hardwares": software}

def read(data):
    """Tar emot en fil och sparar sammanfattningen. Returnerar delen, eller None när filen är något annat eller tom."""
    part = next((k for k in READERS if isinstance(data, dict) and isinstance(data.get(k), dict) and data[k]), None)
    if not part:
        return None
    try:
        got = READERS[part](data[part])
    except (KeyError, TypeError, ValueError, AttributeError, IndexError):
        return None
    saved = summary()
    if got["at"] >= saved.get(part, got)["at"]:  # en äldre fil skriver inte över en nyare
        saved = {**saved, part: got}
    store.save("diagnos.json", {**saved, "fetched": int(time.time())})
    return part

def summary():
    return store.load("diagnos.json", {})
