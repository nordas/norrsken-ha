"""Allt som går att läsa och styra, grupperat för visning. Inga nätanrop."""
import re
from datetime import datetime
from lynk.api import redact
from monitor import dig, liters, pct
from scheduler import TZ

VALUES = {"LOCKED": "låst", "UNLOCKED": "olåst", "OPEN": "öppen", "CLOSED": "stängd", "CHARGING": "laddar",
          "NOT_CHARGING": "laddar inte", "FULLY_CHARGED": "fulladdad", "DISCONNECTED": "ej ansluten", "CONNECTED": "ansluten",
          "ACTIVE": "på", "DISABLED_UNLOCKED_CAR": "av, bilen är olåst", "INACTIVE": "av", "DISABLED": "finns inte", "ACTIVE_HEATING": "värmer", "ACTIVE_COOLING": "kyler",
          "RUNNING": "igång", "OFF": "av", "ON": "på", "ENGINE_RUNNING": "igång", "ENGINE_OFF": "av", "NORMAL": "normal",
          "LOW": "låg", "HIGH": "hög", "PETROL": "bensin", "GASOLINE": "bensin", "NO_WARNING": "ingen varning", "NO_FAULT": "inget fel", "FAULT": "fel", "NOT_DEPLOYED": "inte utlösta", "DEPLOYED": "utlösta", "OK": "ok",
          "CHARGER_CONNECTION_DISCONNECTED": "ej ansluten", "CHARGER_CONNECTION_CONNECTED_WITH_POWER": "ansluten med ström",
          "CHARGER_CONNECTION_CONNECTED_WITHOUT_POWER": "ansluten utan ström", "CHARGER_CONNECTION_FAULT": "fel",
          "CHARGER_CONNECTION_POWER_AVAILABLE_BUT_NOT_ACTIVATED": "ansluten, laddar inte", "CHARGER_CONNECTION_INIT": "startar",
          "NOT_TRUSTWORTHY": "osäker", "TRUSTWORTHY": "säker", "PHEV": "laddhybrid", "BEV": "elbil", "TYPE2": "Typ 2",
          "CHARGER_STATE_IDLE": "vilar", "CHARGER_STATE_CHARGN": "laddar", "CHARGER_STATE_ALRM": "larm"}
EMPTY = (None, "", "UNKNOWN", "UNSPECIFIED", "NOT_APPLICABLE", "NO_ENGINE_INFO")

def empty(v):
    return v in EMPTY or isinstance(v, str) and v.endswith("_UNSPECIFIED")

def number(v, digits=1):
    return f"{round(v, digits):g}".replace(".", ",") if abs(v) < 1e5 else str(round(v))

def text(v, unit=None):
    if isinstance(v, bool):
        return "ja" if v else "nej"
    if isinstance(v, str) and re.fullmatch(r"[A-Z]_\d{4}", v):  # årsmodell, till exempel N_2022
        return v[2:]
    if isinstance(v, str) and unit:
        try:
            v = float(v)
        except ValueError:
            unit = unit if unit == "tid" else None  # en varning i stället för en siffra
    if unit == "%" and isinstance(v, (int, float)):
        v = pct(v)
    if unit == "bar" and isinstance(v, (int, float)):  # tjänsten anger kPa
        return f"{v / 100:.1f}".replace(".", ",") + " bar" if 100 <= v <= 500 else number(v)
    if unit == "tid":
        try:
            t = datetime.fromtimestamp(v / 1000 if v > 1e11 else v, TZ) if isinstance(v, (int, float)) else datetime.fromisoformat(v)
            return t.astimezone(TZ).strftime("%Y-%m-%d %H:%M") if t.tzinfo else t.strftime("%Y-%m-%d %H:%M")
        except (ValueError, OverflowError, OSError):
            return str(v)
    if isinstance(v, (int, float)):
        return number(v, 2 if unit == "V" else 1) + (f" {unit}" if unit else "")
    return VALUES.get(str(v).upper(), str(v).lower().replace("_", " ") if str(v).isupper() else str(v)) + (f" {unit}" if unit else "")

R, V = "old.record.", "old.shadow."
B, F, C, D = "charge.batteryState.", "fuel.fuelState.", "climate.", "doors."

# (grupp, [(namn, "sökväg|reservsökväg", enhet)]). Sökvägar som börjar med old. kommer från den äldre tjänsten.
GROUPS = [
    ("Batteri och laddning", [
        ("Laddnivå", B + "stateOfCharge", "%"), ("Elräckvidd", B + "remainingRange|" + R + "electricStatus.distanceToEmptyOnBatteryOnly", "km"),
        ("Laddstatus", B + "status", None), ("Laddeffekt", B + "chargingSpeed.kW", "kW"), ("Laddtid kvar", B + "remainingChargingTime|" + R + "electricStatus.timeToFullyCharged", "min"),
        ("Laddgräns", B + "chargeLimit.value", "%"), ("Elförbrukning i snitt", B + "powerAverageConsumption", "kWh/100 km"),
        ("Batterikapacitet", "meta.batteryInfo.batteryCapacity", "kWh"),
        ("Laddkontakt", "charge.batteryInfo.chargerType|meta.batteryInfo.chargerType", None), ("Laddtiden är tillförlitlig", B + "isChargingDataAccurate", None),
        ("Laddkabel", V + "evs.chargerStatusData.chargerConnectionStatus", None), ("Laddare", V + "evs.chargerStatusData.chargerState", None),
        ("Bilen rapporterade", B + "updatedAt", "tid")]),
    ("Bränsle och förbrukning", [
        ("Bränslenivå", F + "percentageOfRemainingFuel", "%"), ("Bränsle", "_liter|" + R + "fuel.level", "liter"),
        ("Bensinräckvidd", F + "remainingRange|" + R + "fuel.distanceToEmpty", "km"),
        ("Förbrukning i snitt", F + "averageConsumption|" + R + "fuel.averageConsumption", "l/100 km"),
        ("Förbrukning senaste resan", R + "fuel.averageConsumptionLatestDrivingCycle", "l/100 km"),
        ("Bränsletyp", "fuel.fuelInfo.fuelType|meta.fuelInfo.fuelType|" + R + "fuel.fuelType", None), ("Tankvolym", "meta.fuelInfo.tankCapacity", "liter"),
        ("Bränslevarning", R + "fuel.levelStatus", None), ("Bilen rapporterade", F + "updatedAt|" + R + "fuel.vehicleUpdatedAt", "tid")]),
    ("Klimat och motor", [
        ("Klimat", C + "status", None), ("Förvärmning igång", R + "climate.preClimateActive", None),
        ("Kupétemperatur", C + "interiorTemperature|" + R + "climate.interiorTemp.temp", "°C"), ("Utetemperatur vid bilen", R + "climate.exteriorTemp.temp", "°C"),
        ("Inställd temperatur", C + "targetTemperature", "°C"), ("Temperaturen går att ställa härifrån", C + "isTargetTemperatureConfigurable", None),
        ("Lägsta temperatur", C + "minAvailableHvacTemperature", "°C"), ("Högsta temperatur", C + "maxAvailableHvacTemperature", "°C"),
        ("Klimatet är begränsat just nu", C + "isUsageLimited", None),
        ("Motor", V + "bvs.engineStatus|" + C + "engineStatus", None), ("Motorn startar när klimatet startar", C + "isEngineStartedWhenActive", None),
        ("Motorn startar vid lågt batteri", C + "engineStartingForLowBattery", None),
        ("Rattvärme", C + "heaters.steeringWheel.status", None), ("Sätesvärme vänster fram", C + "heaters.frontLeftSeat.status", None),
        ("Sätesvärme höger fram", C + "heaters.frontRightSeat.status", None), ("Vindruta", C + "heaters.windshield.status", None),
        ("Bilen rapporterade", C + "updatedAt|" + R + "climate.vehicleUpdatedAt", "tid")]),
    ("Dörrar, rutor och lås", [
        ("Centrallås", "vehicle.centralLock.status|" + V + "vls.doorLocksStatus", None),
        ("Dörr vänster fram", D + "doorFrontLeftStatus|" + V + "vls.doorOpenStatusDriver", None), ("Dörr höger fram", D + "doorFrontRightStatus|" + V + "vls.doorOpenStatusPassenger", None),
        ("Dörr vänster bak", D + "doorRearLeftStatus|" + V + "vls.doorOpenStatusDriverRear", None), ("Dörr höger bak", D + "doorRearRightStatus|" + V + "vls.doorOpenStatusPassengerRear", None),
        ("Ruta vänster fram", D + "windowFrontLeftStatus|" + V + "vls.windowStatusDriver", None), ("Ruta höger fram", D + "windowFrontRightStatus|" + V + "vls.windowStatusPassenger", None),
        ("Ruta vänster bak", D + "windowRearLeftStatus|" + V + "vls.windowStatusDriverRear", None), ("Ruta höger bak", D + "windowRearRightStatus|" + V + "vls.windowStatusPassengerRear", None),
        ("Taklucka", D + "sunroofStatus|" + V + "vls.sunroofOpenStatus", None), ("Motorhuv", D + "hoodStatus|" + V + "vls.engineHoodStatus", None),
        ("Baklucka", D + "trunkStatus|" + V + "vls.trunkOpenStatus", None), ("Tanklock", D + "tankFlapStatus|" + V + "vls.tankFlapStatus", None),
        *((f"Lås {n}", V + "vls.doorLockStatus" + k, None) for n, k in (("förardörr", "Driver"), ("passagerardörr", "Passenger"),
                                                                     ("bakdörr förarsidan", "DriverRear"), ("bakdörr passagerarsidan", "PassengerRear"))),
        *((f"Bälte {n}", V + f"vrs.seatBeltStatus.{k}.fastened", None) for n, k in (("förare", "driver"), ("passagerare", "passenger"),
            ("bak förarsidan", "driverRear"), ("bak mitten", "midRear"), ("bak passagerarsidan", "passengerRear"))),
        ("Laddlucka", D + "chargeLidStatus", None), ("Larm", V + "vls.alarmStatusData", None), ("Bilen rapporterade", D + "updatedAt", "tid")]),
    ("Däck, 12 V och service", [
        ("Däck förarsidan fram", V + "vrs.vehicleTyresStatus.driverFrontTyre.pressure", "bar"), ("Däck passagerarsidan fram", V + "vrs.vehicleTyresStatus.passengerFrontTyre.pressure", "bar"),
        ("Däck förarsidan bak", V + "vrs.vehicleTyresStatus.driverRearTyre.pressure", "bar"), ("Däck passagerarsidan bak", V + "vrs.vehicleTyresStatus.passengerRearTyre.pressure", "bar"),
        ("12 V laddnivå", R + "battery.chargeLevel", "%"), ("12 V spänning", R + "battery.voltage", "V"), ("12 V hälsa", R + "battery.health", None), ("12 V laddning", R + "battery.charge", None),
        ("12 V effektnivå", R + "battery.powerLevel", None), ("12 V energinivå", R + "battery.energyLevel", None),
        ("Service om", R + "maintenanceStatus.distanceToService", "km"), ("Service om (dagar)", R + "maintenanceStatus.daysToService", "dagar"),
        ("Service om (motortimmar)", R + "maintenanceStatus.engineHoursToService", "h"), ("Servicevarning", R + "maintenanceStatus.serviceWarningStatus", None),
        ("Oljenivå", R + "maintenanceStatus.engineOilLevelStatus", None), ("Oljetryck", R + "maintenanceStatus.engineOilPressureStatus", None),
        ("Kylvätskans temperatur", R + "maintenanceStatus.engineCoolantTemperature", "°C"), ("Spolarvätska", R + "maintenanceStatus.washerFluidLevelStatus", None),
        ("Bromsvätska", R + "maintenanceStatus.brakeFluidLevelStatus", None),
        ("Kylvätskenivå", R + "maintenanceStatus.coolantLevelStatus|" + R + "maintenanceStatus.engineCoolantLevelStatus", None),
        ("Krockkuddar", V + "vrs.airbagStatus.srsStatus", None), ("Bilen rapporterade", R + "maintenanceStatus.vehicleUpdatedAt", "tid")]),
    ("Lampor", [(n, V + "vms.bulbStatus." + k, None) for n, k in (
        ("Halvljus vänster", "lowBeamLeft"), ("Halvljus höger", "lowBeamRight"), ("Helljus vänster", "highBeamLeft"), ("Helljus höger", "highBeamRight"),
        ("Varselljus", "dayRunningAny"), ("Positionsljus", "positionAny"), ("Bromsljus", "stopAny"), ("Blinkers vänster", "leftTurnAny"),
        ("Blinkers höger", "rightTurnAny"), ("Dimljus fram", "fogFrontAny"), ("Dimljus bak", "fogRearAny"), ("Släpvagnens elfel", "trailerElFailure"),
        ("Släpvagnens bromsljus", "trailerStopAny"), ("Släpvagnens blinkers", "trailerTurnAny"), ("Flera lampor", "multiple"))]),
    ("Resor och position", [
        ("Mätarställning", "meta.vehicle.odometer|" + R + "odometer.odometerKm", "km"), ("Körs nu", "vehicle.driveModeEnabled", None),
        ("Hastighet", R + "speed.speed", "km/h"), ("Trippmätare 1", R + "trip.tripMeter", "km"), ("Trippmätare 2", R + "trip.tripMeter2", "km"),
        ("Snitthastighet", R + "trip.avgSpeed", "km/h"), ("Snitthastighet senaste resan", R + "trip.avgSpeedLastDrivingCycle", "km/h"),
        ("Adress", "location.vehicleLocation.longAddress", None), ("Höjd över havet", R + "position.altitude", "m"),
        ("Positionen är", "location.vehicleLocation.status|vehicle.vehicleLocation.status", None),
        ("Bilen delar sin position", "vehicle.vehicleAutoShareLocationDataEnabled", None), ("Positionen rapporterad", "location.vehicleLocation.updatedAt|" + R + "position.vehicleUpdatedAt", "tid")]),
    ("Bilen", [
        ("Modellkod", "meta.vehicle.model", None), ("Årsmodell", "meta.vehicle.year", None), ("Drivlina", "meta.vehicle.propulsionType", None),
        ("Mjukvara", "meta.vehicle.softwareVersion", None), ("Blinka tillåtet", "vehicle.flashingPermitted", None), ("Tuta tillåtet", "vehicle.honkingPermitted", None),
        ("Vikt", "meta.vehicle.weight", "kg"), ("Släpvagn utan broms, högst", "meta.vehicle.towingCapacityUnbraked", "kg"),
        ("Släpvagn med broms, högst", "meta.vehicle.towingCapacityBraked", "kg"), ("Uppkopplad", "vehicle.vehicleTelematicsEnabled", None),
        ("Vädring tillåten", "doors.windowVentilateState.enabled", None)]),
]

# Sådant som ingen av de genomgångna kopplingarna har en väg till.
UNREACHABLE = [
    ("Starta en mjukvaruuppdatering av bilen", "Lynk & Co skickar ut dem. Installationen godkänns på bilens skärm."),
    ("Läsa felkoder direkt", "De finns på Lynks dataportal. Hämta filen där och läs in den under Bil, Bilens diagnos."),
    ("Byta körläge, bromsåtervinning eller förarstöd", "Ställs in på bilens skärm."),
    ("Se kamerorna", "Ses på bilens skärm."),
    ("Styra musik, ambientebelysning och skärm", "Ställs in i bilen."),
    ("Värma bara batteriet", "Lynk tar emot kommandot, men sparar det inte i bilens schema. Fyra försök i december 2026 gav ingen värme."),
    ("Starta och köra med mobilen som nyckel, och dela bilen", "Finns bara i Lynks egen app. Lås upp och lås går härifrån, under Bil, Mobilen som nyckel."),
]

# Samma uppgifter en gång till, behörigheter och bildadresser. Finns kvar under Visa rådata.
REPEATED = re.compile(r"vehicle\.(vehicle|fuelState|batteryState|climateControl|doorsAndWindows|vehicleLocation)\.|climate\.vehicle\."
                      r"|location\.(isDriveModeEnabled|isFlashingPermitted|isHonkingPermitted|vehicleLocation\.vehicle\w+Enabled)$"
                      r"|vehicle\.vehicleLocationDataEnabled$|.*\.(permittedToRead|imageUrl|showBanner|generalStatus)$")

def leaves(v, path=""):
    if isinstance(v, dict):
        for k, x in v.items():
            yield from leaves(x, f"{path}.{k}" if path else str(k))
    elif isinstance(v, list):
        for i, x in enumerate(v):
            yield from leaves(x, f"{path}.{i}")
    else:
        yield path, v

FINE = {"NOT_DEPLOYED", "OK", "NORMAL", "NO_WARNING", "NO_FAILURE", "NO_FAULT", "NO_ERROR", "GOOD", "INACTIVE", "OFF", "ON", "CLOSED"}

METER = re.compile(r"volt|[ui]act|ampere|charg\w*(current|power)|obc", re.I)

def charge_fields(s):
    """Siffror som kan vara laddarens spänning, ström eller effekt, om bilen skulle börja lämna dem."""
    return {p: v for p, v in leaves(redact({k: v for k, v in s.items() if k[0] != "_"}))
            if METER.search(p.split(".")[-1]) and p != "old.record.battery.voltage" and isinstance(v, (int, float)) and not isinstance(v, bool)}

def warnings(s):
    """Det bilen rapporterar som avviker: servicevarningar, oljenivå, krockkuddar, lampor och Lynks egen varningslista."""
    out = []
    # Bälten och 12 V-nivåer beskriver ett läge och är inga fel i sig
    watch = [(n, p) for title, rows in GROUPS if title in ("Däck, 12 V och service", "Lampor", "Bränsle och förbrukning") for n, paths, unit in rows
             if unit in (None, "bar") for p in paths.split("|") if p.startswith("old.") and not p.endswith(("fuelType", "battery.charge", "powerLevel", "energyLevel"))]
    for name, path in watch:
        v = dig(s, *path.split("."))
        if v is True or isinstance(v, str) and not empty(v) and v.upper() not in FINE:
            out.append(name if v is True else f"{name}: {text(v)}")
    for path, v in leaves(redact(dig(s, "vehicle", "statusAndWarnings"))):
        if v is True or isinstance(v, str) and not empty(v) and v.upper() not in FINE and not re.match(r"\d{4}-\d\d-", v) and v != "<redacted>":
            out.append(f"{path}: {text(v)}" if path else text(v))
    return out

def inventory(s):
    """Grupper med värden, det bilen inte lämnar, och det som kommer från bilen utan att ha ett namn här."""
    if not s:
        return {"groups": [], "missing": [], "other": [], "unreachable": UNREACHABLE}
    s = {**s, "_liter": liters(s)}
    used, groups, missing = set(), [], []
    for title, rows in GROUPS:
        found = []
        for name, paths, unit in rows:
            paths = paths.split("|")
            used.update(paths)
            path, value = next(((p, v) for p in paths if not empty(v := dig(s, *p.split("."))) and not isinstance(v, (dict, list))), (None, None))
            if path:
                found.append({"name": name, "value": text(value, unit),
                              "old": path.startswith("old.")})
            elif unit != "tid":
                missing.append({"group": title, "name": name, "old": all(p.startswith("old.") for p in paths)})
        if found:
            groups.append({"title": title, "rows": found})
    other = [{"name": p, "value": text(v)} for p, v in leaves(redact({k: v for k, v in s.items() if k[0] != "_"}))
             if p not in used and not REPEATED.match(p) and not empty(v) and v != "<redacted>"]
    return {"groups": groups, "missing": missing, "other": other, "unreachable": UNREACHABLE}
