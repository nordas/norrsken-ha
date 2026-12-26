"""Tolkar bilens status: händelser att larma om, entiteter till Home Assistant och statistik. Inga nätanrop."""
import diagnos

OPENINGS = {"doorFrontLeftStatus": "dörr vänster fram", "doorFrontRightStatus": "dörr höger fram",
            "doorRearLeftStatus": "dörr vänster bak", "doorRearRightStatus": "dörr höger bak",
            "windowFrontLeftStatus": "ruta vänster fram", "windowFrontRightStatus": "ruta höger fram",
            "windowRearLeftStatus": "ruta vänster bak", "windowRearRightStatus": "ruta höger bak",
            "sunroofStatus": "taklucka", "hoodStatus": "huv", "trunkStatus": "baklucka", "tankFlapStatus": "tanklock"}

def dig(d, *path):
    for k in path:
        d = d.get(k) if isinstance(d, dict) else None
    return d

def pct(v):
    """API:t anger andelar som 0–1."""
    return None if v is None else round(v * 100 if v <= 1 else v)

def lock(s):
    return dig(s, "vehicle", "centralLock", "status")

def driving(s):
    return dig(s, "vehicle", "driveModeEnabled") is True

def opened(s):
    return [name for k, name in OPENINGS.items() if dig(s, "doors", k) == "OPEN"]

def liters(s):
    cap, p = dig(s, "meta", "fuelInfo", "tankCapacity"), dig(s, "fuel", "fuelState", "percentageOfRemainingFuel")
    return None if cap is None or p is None else round(cap * pct(p) / 100, 1)

def software(s):
    v = dig(s, "meta", "vehicle", "softwareVersion")
    return str(v).strip() or None if v is not None else None

def software_change(log, s, day):
    """Ny rad till mjukvaruhistoriken (nyast först) när bilen rapporterar en annan version än sist."""
    v = software(s)
    return {"version": v, "date": day} if v and (not log or log[0]["version"] != v) else None

def summary(s):
    """Det lilla som behövs för att jämföra två avläsningar."""
    problem = []
    if not driving(s):
        problem = opened(s) + (["olåst"] if lock(s) == "UNLOCKED" else [])
    return {"charge": dig(s, "charge", "batteryState", "status"),
            "soc": pct(dig(s, "charge", "batteryState", "stateOfCharge")),
            "fuel": pct(dig(s, "fuel", "fuelState", "percentageOfRemainingFuel")), "problem": problem}

LEAVE = 120  # sekunder bilen ska ha stått stängd och olåst innan appen låser den

def forgotten(now, t):
    """Sant när bilen är parkerad och helt stängd men olåst, och ägaren har hunnit gå."""
    return now["problem"] == ["olåst"] and t - now["since"] >= LEAVE

SERVICE_KM, SERVICE_DAYS = 1000, 30

def service(s):
    """(om det är dags att boka service, text). (None, "") när bilen inte har lämnat uppgiften."""
    m = dig(s, "old", "record", "maintenanceStatus") or {}
    km, days = (m.get(k) if isinstance(m.get(k), (int, float)) else None for k in ("distanceToService", "daysToService"))
    if km is None and days is None:
        return None, ""
    near = km is not None and km <= SERVICE_KM or days is not None and days <= SERVICE_DAYS
    late = km is not None and km <= 0 or days is not None and days <= 0
    left = " eller ".join([f"{round(km)} km"] * (km is not None) + [f"{round(days)} dagar"] * (days is not None))
    return near, "Bilen har passerat tiden för service. Boka en tid." if late else f"Dags att boka service, om {left}."

GRACE = 600  # sekunder bilen får stå öppen eller olåst innan det larmas

def events(prev, now, t):
    """Texter att larma om. Öppet/olåst larmar efter GRACE, en gång per tillfälle. t är tiden i sekunder."""
    out = []
    now["since"] = (prev.get("since") or t) if now["problem"] else None
    now["warned"] = bool(now["problem"]) and prev.get("warned", False)
    if now["problem"] and t - now["since"] >= GRACE and not now["warned"]:
        out.append("Bilen står parkerad och är inte stängd: " + ", ".join(now["problem"]) + ".")
        now["warned"] = True
    if now["charge"] == "FULLY_CHARGED" and prev.get("charge") == "CHARGING":
        out.append(f"Laddningen är klar ({now['soc']} %)." if now["soc"] is not None else "Laddningen är klar.")
    if now["fuel"] is not None and prev.get("fuel") is not None and now["fuel"] <= 12 < prev["fuel"]:
        out.append(f"Låg bensinnivå: {now['fuel']} % kvar.")
    return out

def cabin(s):
    t = dig(s, "climate", "interiorTemperature")
    return round(t, 1) + 0.0 if isinstance(t, (int, float)) else t

def entities(s):
    """(entitet, värde, attribut) för allt bilen faktiskt rapporterar."""
    b, f = dig(s, "charge", "batteryState") or {}, dig(s, "fuel", "fuelState") or {}
    rows = [("sensor.min_lynk_batteri", pct(b.get("stateOfCharge")), "Batteri", "%", "battery", "measurement"),
            ("sensor.min_lynk_elrackvidd", b.get("remainingRange"), "Elräckvidd", "km", "distance", "measurement"),
            ("sensor.min_lynk_laddeffekt", dig(b, "chargingSpeed", "kW"), "Laddeffekt", "kW", "power", "measurement"),
            ("sensor.min_lynk_bensin", pct(f.get("percentageOfRemainingFuel")), "Bensin", "%", None, "measurement"),
            ("sensor.min_lynk_bensinrackvidd", f.get("remainingRange"), "Bensinräckvidd", "km", "distance", "measurement"),
            ("sensor.min_lynk_matarstallning", dig(s, "meta", "vehicle", "odometer"), "Mätarställning", "km", "distance", "total_increasing"),
            ("sensor.min_lynk_kupetemperatur", cabin(s), "Kupétemperatur", "°C", "temperature", "measurement"),
            ("sensor.min_lynk_maltemperatur", dig(s, "climate", "targetTemperature"), "Måltemperatur", "°C", "temperature", "measurement"),
            ("sensor.min_lynk_laddstatus", b.get("status"), "Laddstatus", None, None, None),
            ("sensor.min_lynk_mjukvara", software(s), "Mjukvara", None, None, None),
            ("sensor.min_lynk_klimat", dig(s, "climate", "status"), "Klimat", None, None, None),
            ("sensor.min_lynk_elforbrukning", b.get("powerAverageConsumption"), "Elförbrukning", "kWh/100 km", None, "measurement"),
            ("sensor.min_lynk_bensinforbrukning", f.get("averageConsumption"), "Bensinförbrukning", "L/100 km", None, "measurement")]
    old = lambda *path: dig(s, "old", *path)
    new = len(rows)
    rows += [("sensor.min_lynk_utetemperatur", old("record", "climate", "exteriorTemp", "temp"), "Utetemperatur", "°C", "temperature", "measurement"),
             ("sensor.min_lynk_12v", old("record", "battery", "voltage"), "12 V", "V", "voltage", "measurement"),
             ("sensor.min_lynk_service_km", old("record", "maintenanceStatus", "distanceToService"), "Service om", "km", "distance", "measurement"),
             ("sensor.min_lynk_service_dagar", old("record", "maintenanceStatus", "daysToService"), "Service om dagar", "d", "duration", "measurement")]
    rows += [(f"sensor.min_lynk_dack_{key}", old("shadow", "vrs", "vehicleTyresStatus", tyre, "pressure"), "Däck " + name, "kPa", "pressure", "measurement")
             for key, tyre, name in (("forare_fram", "driverFrontTyre", "förarsidan fram"), ("passagerare_fram", "passengerFrontTyre", "passagerarsidan fram"),
                                     ("forare_bak", "driverRearTyre", "förarsidan bak"), ("passagerare_bak", "passengerRearTyre", "passagerarsidan bak"))]
    out = []
    for i, (entity, value, name, unit, cls, kind) in enumerate(rows):
        if kind == "measurement" and isinstance(value, str):  # till exempel däckvarning i stället för tryck
            unit = cls = kind = None
        if value is None:
            continue
        a = {"friendly_name": "Lynk " + name, "unit_of_measurement": unit, "device_class": cls, "state_class": kind,
             "avlast": s.get("_at") if i < new else s.get("_old_at") or s.get("_at")}
        out.append((entity, value, {k: v for k, v in a.items() if v is not None}))
    if (health := diagnos.summary().get("parameters", {}).get("health", {})).get("capacity") is not None:
        out.append(("sensor.min_lynk_batterihalsa", health["capacity"], {"friendly_name": "Lynk Batterihälsa", "unit_of_measurement": "%", "state_class": "measurement",
                                                                        "icon": "mdi:battery-heart-variant", "avlast": health["at"]}))
    if lock(s) in ("LOCKED", "UNLOCKED"):
        out.append(("binary_sensor.min_lynk_las", "on" if lock(s) == "UNLOCKED" else "off",
                    {"friendly_name": "Lynk Lås", "device_class": "lock", "avlast": s.get("_at")}))
    if s.get("doors"):
        out.append(("binary_sensor.min_lynk_oppet", "on" if opened(s) else "off",
                    {"friendly_name": "Lynk Öppet", "device_class": "opening", "vad": opened(s), "avlast": s.get("_at")}))
    p = dig(s, "location", "vehicleLocation", "coordinates") or {}
    if p.get("latitude") is not None and p.get("longitude") is not None:
        out.append(("sensor.min_lynk_position", str(dig(s, "location", "vehicleLocation", "longAddress") or "Okänd adress")[:250],
                    {"friendly_name": "Lynk Position", "icon": "mdi:car", "latitude": p["latitude"],
                     "longitude": p["longitude"], "avlast": s.get("_at")}))
    return out

def trip(log, s, now):
    """Ny rad till körjournalen när mätarställningen ändrats, annars None."""
    odo = dig(s, "meta", "vehicle", "odometer")
    if odo is None or (log and log[0]["odo"] == odo):
        return None
    return {"date": now.date().isoformat(), "time": now.strftime("%H:%M"), "odo": odo,
            "fuel": dig(s, "fuel", "fuelState", "percentageOfRemainingFuel"), "liters": liters(s),
            "soc": dig(s, "charge", "batteryState", "stateOfCharge"),
            "addr": dig(s, "location", "vehicleLocation", "longAddress")}

FULL = 16  # kWh ur uttaget för en full laddning, med förlusterna

def cost(row):
    """Ungefärlig kostnad i kronor {"el", "fuel", "kr"} för en resa, eller None när något som behövs är okänt.

    Räknas från läget strax före resan, eftersom bilen ofta laddas mellan två resor."""
    a, power, petrol = row.get("start") or {}, row.get("power"), row.get("petrol")
    if None in (a.get("soc"), a.get("liters"), row.get("soc"), row.get("liters")):
        return None
    share, used = a["soc"] - pct(row["soc"]), a["liters"] - row["liters"]
    if share > 0 and power is None or used > 0 and petrol is None or used < -1:  # mer i tanken: tankad på vägen
        return None
    el, fuel = max(share, 0) / 100 * FULL * (power or 0), max(used, 0) * (petrol or 0)
    return {"el": round(el, 1), "fuel": round(fuel, 1), "kr": round(el + fuel, 1)} if share > 0 or used > 0 else None

def month(log, ym):
    """Körda km och förbrukad bensin en månad ('2026-12'). Loggen har nyast först."""
    rows = list(reversed(log))
    first = next((i for i, x in enumerate(rows) if x["date"][:7] == ym), None)
    if first is None:
        return {"km": 0, "liters": None, "since": None, "kr": None, "trips": 0}
    last = max(i for i, x in enumerate(rows) if x["date"][:7] == ym)
    base = max(first - 1, 0)
    used, known = 0.0, False
    for a, b in zip(rows[base:last], rows[base + 1:last + 1]):
        if a.get("liters") is not None and b.get("liters") is not None:
            known = True
            used += max(a["liters"] - b["liters"], 0)
    costs = [c for x in rows[first:last + 1] if (c := cost(x))]
    return {"km": rows[last]["odo"] - rows[base]["odo"], "liters": round(used, 1) if known else None,
            "since": rows[0]["date"] if first == 0 else None,
            "kr": round(sum(c["kr"] for c in costs)) if costs else None, "trips": len(costs)}
