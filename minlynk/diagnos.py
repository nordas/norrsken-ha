"""Läser filerna från Lynks dataportal (data.lynkco.biz, Diagnostics): felkoder, parametrar och mjukvara i styrenheterna.
Bara en sammanfattning sparas. Serienummer, nycklar och tider för enskilda körningar läggs aldrig undan."""
import re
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

def parameters(rows):
    now = latest(rows)
    get = lambda key: number(now[key][1]) if key in now else None
    cells = [n for (ecu, name), (_, v) in now.items() if ecu == "BECM" and re.fullmatch(r"SOH Capacity Cell \d+", name) and (n := number(v)) is not None]
    lamp = now.get(("ECM", "Malfunction Indicator Lamp (MIL) Status"))
    return {"at": max(rows), "health": {**{k: get(("BECM", name)) for k, name in HEALTH.items()}, "cells": len(cells), "low": min(cells, default=None), "high": max(cells, default=None),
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
        store.save("diagnos.json", {**saved, part: got})
    return part

def summary():
    return store.load("diagnos.json", {})
