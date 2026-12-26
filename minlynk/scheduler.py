import asyncio, json, logging, time
from datetime import date, datetime, time as clock, timedelta
from zoneinfo import ZoneInfo
from car import is_active, is_driving, is_unlocked, why
import ha as hass
from lynk.api import redact
import battery, charge, live, monitor, store, vakt

TZ = ZoneInfo("Europe/Stockholm")
UTC = ZoneInfo("UTC")
WINDOW = timedelta(minutes=5)  # missad start äldre än så körs inte i efterhand
LATEST = timedelta(minutes=3)  # automatisk tid: starta hellre sent än inte alls, men inte precis före avresa
VERIFY_WAIT = 90
REPUBLISH = 600
BATTERY_LEAD = 20  # minuter fram till avresan som bilen får när batteriet ska värmas
GENTLE = 15  # minuter mellan avläsningar som inte tar sessionen från Lynks egen app
BUSY = 2  # minuter när bilen körs, laddar eller värms
log = logging.getLogger("schema")

def auto_lead(outdoor):
    """Minuter före avresa efter utetemperatur. Okänd temperatur räknas som vinter."""
    if outdoor is None:
        return 25
    for limit, minutes in ((5, 10), (0, 15), (-10, 20), (-18, 25)):
        if outdoor >= limit:
            return minutes
    return 30

def due(job, now, outdoor=None):
    """Returnerar avresedatumet (str) om jobbet ska starta nu, annars None."""
    if not job.get("enabled", True):
        return None
    h, m = map(int, job["time"].split(":"))
    auto = job["lead"] == "auto"
    lead = timedelta(minutes=auto_lead(outdoor) if auto else job["lead"])
    today = now.astimezone(TZ).date()
    for offset in (0, 1):  # avresa strax efter midnatt startar dagen före
        day = today + timedelta(days=offset)
        if job.get("date"):
            if job["date"] != day.isoformat():
                continue
        elif day.weekday() not in job["days"]:
            continue
        depart = datetime(day.year, day.month, day.day, h, m, tzinfo=TZ).astimezone(UTC)
        start = depart - lead
        end = depart - LATEST if auto else start + WINDOW
        if start <= now < end and job.get("fired") != day.isoformat():
            return day.isoformat()
    return None

def note(text):
    entries = store.load("log.json", [])
    entries.insert(0, {"at": datetime.now(TZ).strftime("%d/%m %H:%M"), "text": text})
    store.save("log.json", entries[:50])
    log.info(text)

def standard():
    """Vad som värms utöver kupén när inget annat är valt. Batteriet är av: bilens schema tar inte emot det på en 01 från 2022."""
    return {"rear": True, "heaters": [], **store.load("standard.json", {}), "battery": False}

def extras(job):
    """Valen för en schemalagd tid. En tid utan egna val följer standarden, även när den ändras senare."""
    own = not job["std"] if "std" in job else bool(job.get("heaters"))
    return {"heaters": job.get("heaters", []), "rear": job.get("rear", True), "battery": False} if own else standard()

def level_of(temp):
    """Den äldre tjänsten tar nivå i stället för temperatur."""
    return ("LOW", "låg") if temp <= 18 else ("MEDIUM", "mellan") if temp <= 22 else ("HIGH", "hög")

def car_schedule():
    """Klimatschemat som Min Lynk har lagt i bilen, om det fortfarande gäller."""
    s = store.load("bilschema.json", {}).get("climate")
    if s and s["occurrence"] == "ONCE" and time.time() - s.get("at", 0) > 86400:
        return None
    return s

READBACK = (4, 8, 12)  # sekunder mellan försöken att läsa tillbaka schemat

def in_schedule(at, text):
    """Om klockslaget finns i Lynks svar, i svensk tid eller i UTC."""
    day = datetime.combine(datetime.now(TZ).date(), datetime.strptime(at, "%H:%M").time(), TZ)
    return any(x in (text or "") for x in (at, day.astimezone(UTC).strftime("T%H:%M"), day.astimezone(UTC).strftime('"%H:%MZ')))

async def _schedule_text(car):
    """Bilens schema hos Lynk som text, utan känsliga uppgifter. None när det inte går att läsa."""
    try:
        return json.dumps(redact(await car.scheduled()), ensure_ascii=False)
    except Exception as e:
        log.info("bilens schema: %s", type(e).__name__)
        return None

async def put_schedule(car, body):
    """Lägger schemat i bilen och läser tillbaka det. Syns det inte provas den andra vägen in.
    Returnerar (om Lynk visar tiden, Lynks svar). Kastar bara om första vägen nekas."""
    after = None
    for path in ("set_climate_schedule", "set_climate_schedule_direct"):
        try:
            await car.command(path, body, TZ.key)
        except Exception as e:
            if path == "set_climate_schedule":
                raise
            note(f"Schema i bilen, andra vägen: {why(e)}")
            break
        for pause in READBACK:
            await asyncio.sleep(pause)
            after = await _schedule_text(car)
            if in_schedule(body["startTime"], after):
                note(f"Schema i bilen: Lynk visar {body['startTime']}" + (" efter den andra vägen" if path.endswith("direct") else ""))
                return True, after
        if after is None:
            break
    return False, after

def unplugged():
    """Om laddkabeln inte satt i vid senaste avläsningen. Med kabeln i drar värmen el från huset."""
    return monitor.dig(store.load("last.json", {}), "charge", "batteryState", "status") == "DISCONNECTED"

_following = set()

async def heat_battery(car, ha=None):
    """(om Lynk visar att det är inlagt, förklaring). Bilen värmer batteriet bara inför en avresa i sitt eget schema,
    så en engångstid läggs strax framåt och läses sedan tillbaka. Med ha följs den tills tiden har gått."""
    def done(state, text):
        store.save("batterivarme.json", {"at": time.time(), "state": state, "text": text})
        return state == "yes", text
    if car_schedule():
        note("Batterivärme: bilen har redan ett eget schema, som inte skrivs över")
        return done("no", "Batteriet värms inte nu, för bilen har redan ett eget schema")
    at = (datetime.now(TZ) + timedelta(minutes=BATTERY_LEAD)).strftime("%H:%M")
    try:
        shown, after = await put_schedule(car, {"preCondition": False, "batteryPreheating": True, "startTime": at, "occurrence": "ONCE"})
    except Exception as e:
        note(f"Batterivärme: {why(e)}")
        return done("no", f"Batterivärmen gick inte att starta ({why(e)})")
    if ha:  # värms kupén samtidigt säger elmätaren inget om batteriet
        for old in list(_following):
            old.cancel()
        spawn(_following, follow_battery(car, ha))
    if shown:
        note(f"Batterivärme inför {at}: inlagd, Lynk visar tiden i bilens schema")
        return done("yes", f"Batterivärmen är inlagd inför {at}. Lynk visar den i bilens schema")
    if after is None:
        note(f"Batterivärme inför {at}: Lynk tog emot, men schemat gick inte att läsa tillbaka")
        return done("unknown", "Lynk tog emot batterivärmen, men bilens schema gick inte att läsa. Det är osäkert om bilen gör den")
    note(f"Batterivärme inför {at}: EJ bekräftad, syns inte i schemat. Lynk svarar {after}"[:240])
    return done("no", "Lynk tog emot batterivärmen, men den syns inte i bilens schema. Räkna inte med att batteriet värms" + (". Laddkabeln sitter inte i, så prova en gång till med den i" if unplugged() else ""))

async def follow_battery(car, ha, step=60):
    """Letar efter tecken på att batteriet verkligen värms: mer el från huset eller lägre laddnivå."""
    sensor, watts = hass.settings()["phase"], []
    level = lambda: monitor.pct(monitor.dig(store.load("last.json", {}), "charge", "batteryState", "stateOfCharge"))
    async def load():
        try:
            return float((await ha.state(sensor))["state"])
        except (KeyError, TypeError, ValueError):
            return None
    soc = level()
    base = [x for _ in range(3) if (x := await load()) is not None]
    for _ in range(BATTERY_LEAD + 5):
        await asyncio.sleep(step)
        x = await load()
        if x is not None:
            watts.append(x)
    try:
        await car.peek()
    except Exception as e:
        log.info("avläsning efter batterivärme: %s", type(e).__name__)
    now = level()
    more = sorted(watts)[-6] - min(base) if len(watts) > 10 and base else None  # minst sex minuter över nivån
    signs = []
    if more is not None and more >= 400:
        signs.append(f"huset drog ungefär {more / 1000:.1f} kW mer i minst sex minuter".replace(".", ","))
    if soc is not None and now is not None and now < soc:
        signs.append(f"laddnivån gick från {soc} till {now} %")
    text = ("Batterivärme: tecken på att den gick igång, " + " och ".join(signs) + ". Annat hemma kan också ha dragit el.") if signs else \
        "Batterivärme: inget tecken på att batteriet värmdes. " + ("Varken elmätaren eller laddnivån ändrades." if more is not None else "Laddnivån ändrades inte.")
    last = store.load("batterivarme.json", {})
    store.save("batterivarme.json", {**last, "signs": bool(signs), "after": text.removeprefix("Batterivärme: ")})
    note(text)
    await ha.notify(text)

async def preheat(car, temp, wait=None, heaters=(), rear=True, battery=False, notify=None):
    """Skickar kommandot och följer bilen tills värmen är igång. Utfallet finns i car.heat_state och skickas som notis."""
    car.heat_state = {"state": "waiting", "text": "Skickat. Väntar på att bilen ska börja värma."}
    ok, text = False, "avbruten"
    try:
        ok, text = await _preheat(car, temp, VERIFY_WAIT if wait is None else wait, heaters, rear)
        if not ok and "olåst" not in text:
            text += ". Kontrollera att bilen är låst och att nyckeln inte ligger i den"
        if ok and battery and "körs redan" not in text:
            car.heat_state = {"state": "waiting", "text": "Kupén värms. Lägger in batterivärmen och läser tillbaka den."}
            text += ". " + (await heat_battery(car))[1]
    finally:  # även när den avbryts
        car.heat_state = {"state": "ok" if ok else "failed", "text": text[0].upper() + text[1:] + "."}
    if notify:
        await notify(text[0].upper() + text[1:] + "." if ok else f"Förvärmningen startade inte ({text}).")
    return ok

FOLLOW = 25  # minuter som värmen följs när ingen avresetid är vald
LOOK_EVERY = 240  # sekunder mellan titt på värmen medan den är igång
WARM_ENOUGH = 3  # grader under den valda temperaturen som räknas som varmt

async def warm(car, temp, notify, minutes=FOLLOW, **extras):
    """Startar värmen och ser till att den håller i sig tills bilen ska åka."""
    end = time.monotonic() + minutes * 60
    if await preheat(car, temp, **extras, notify=notify):
        try:
            await car.peek()  # hela bilen, så att låsskärm och Home Assistant visar värmen direkt
        except Exception as e:
            log.info("avläsning efter start: %s", type(e).__name__)
        await follow_heat(car, temp, notify, end, extras)

async def follow_heat(car, temp, notify, end, extras):
    """Bilen kan stänga av värmen i förtid. Då startas den en gång till, och utfallet skickas som notis.
    Avbryts av Stoppa. Slutar tyst om Lynks egen app tar över, om bilen låses upp eller börjar köra."""
    began, again = time.time(), False
    while (left := end - time.monotonic()) > 0:
        await asyncio.sleep(min(LOOK_EVERY, left))
        try:
            s = await car.peek()
        except Exception as e:
            log.info("titt på värmen: %s", type(e).__name__)
            continue
        if s is None:
            return
        climate = s.get("climate") or {}
        if is_driving(climate) or monitor.driving(s) or is_unlocked(climate):
            return
        if is_active(climate) or not climate.get("status") or not _newer(climate.get("updatedAt"), began):
            continue
        inside = climate.get("interiorTemperature")
        cabin = f" Kupén är {round(inside)} °C." if isinstance(inside, (int, float)) else ""
        cable = " Laddkabeln satt inte i. Med den i drar värmen el från huset." if monitor.dig(s, "charge", "batteryState", "status") == "DISCONNECTED" else ""
        if cabin and inside >= temp - WARM_ENOUGH:
            note("Värmen är klar." + cabin)
            return
        left = end - time.monotonic()
        if left < LATEST.total_seconds():
            return
        after = max(1, round((time.time() - began) / 60))
        note(f"Värmen stängdes av i förtid, inom {after} min.{cabin}")
        if again:
            await notify(f"Bilen stängde av värmen i förtid två gånger.{cabin}{cable}")
            return
        again, began = True, time.time()
        car.heat_state = {"state": "waiting", "text": "Bilen stängde av värmen i förtid. Startar den igen."}
        ok, text = False, "avbruten"
        try:
            ok, text = await _preheat(car, temp, VERIFY_WAIT, extras.get("heaters", ()), extras.get("rear", True))
        finally:
            car.heat_state = {"state": "ok" if ok else "failed", "text": text[0].upper() + text[1:] + "."}
        await notify(f"Bilen stängde av värmen i förtid.{cabin} " + ("Den är igång igen." if ok else f"Den gick inte att starta igen ({text}).") + cable)
        if not ok:
            return

def _newer(at, since):
    """Om bilen mätte efter starten. En sovande bil upprepar gamla värden."""
    try:
        return datetime.fromisoformat(at).timestamp() >= since - 60 if isinstance(at, str) else True
    except ValueError:
        return True

async def _wait_for_heat(car, wait):
    """Läser klimatet ungefär var fjärde sekund. Slutar så fort svaret är säkert."""
    climate, steps = {}, max(1, round(wait / 4))
    for step in range(steps):
        await asyncio.sleep(wait / steps)
        try:
            climate = await car.climate()
        except Exception:
            if step + 1 == steps:
                raise
            continue
        if is_active(climate) or is_driving(climate) or is_unlocked(climate) and step:
            break
    return climate

async def _preheat(car, temp, wait, heaters, rear):
    """(om värmen är igång, förklaring). Upp till tre försök."""
    reason = "värmen är inte igång"
    works = car.old is not None and car.old.error is None
    # Bara den äldre tjänsten kan ta emot att bakrutan inte ska värmas. Går det inte är en varm bil viktigare
    bare = not rear and works
    # Säten och ratt: den äldre tjänsten kan slå på all extra värme i samma kommando som kupén
    full = rear and works and bool(heaters)
    for attempt in (1, 2, 3):
        if attempt > 1:
            car.heat_state = {"state": "waiting", "text": f"Värmen startade inte. Försök {attempt} av 3."}
        # 2022 års bil kan ta emot kommandot utan att värmen startar: ta då den äldre vägen om den svarar
        old = attempt == 1 if bare or full else attempt == 2 and works
        try:
            if old:
                await (car.old_command("climate_start", level_of(temp)[0], 30, full) if bare or full else car.old_command("climate_start"))
            else:
                await car.start(temp)
            climate = await _wait_for_heat(car, wait)
        except Exception as e:
            reason = why(e)
            note(f"Värmen, försök {attempt}: {reason}")
            try:  # nekas kommandot är det ofta för att bilen är olåst
                climate = await car.climate()
            except Exception:
                climate = {}
            if not is_active(climate) and not is_driving(climate) and not is_unlocked(climate):
                await asyncio.sleep(wait / 5)  # ett nekat kommando behöver en stund innan nästa försök
                continue
        if is_driving(climate):
            note("Bilen körs redan, ingen förvärmning behövs")
            return True, "bilen körs redan, ingen förvärmning behövs"
        if is_active(climate):
            got = climate.get("targetTemperature")
            got = round(got) if isinstance(got, (int, float)) else None
            text = "värmen är igång"
            if old and bare:
                text += f" på nivå {level_of(temp)[1]} utan bakruta. Bilen bekräftar inte att bakrutan är av"
            elif old and full:
                text += f" på nivå {level_of(temp)[1]} med all extra värme. Bilen bekräftar inte säten och ratt"
            elif old:
                text += f" via den äldre tjänsten, som inte tar emot temperatur. Ditt val på {temp} °C gäller inte"
            elif got is None:
                text += f". Du valde {temp} °C, men bilen visar inte vilken temperatur den använder"
            elif got == temp:
                text += f" på {temp} °C"
            else:
                text += f", men bilen tog inte emot {temp} °C. Den använder {got} °C, som är inställt i bilen"
            if not rear and not old:
                text += ". Bakrutan gick inte att välja bort den här gången"
            note(text[0].upper() + text[1:])
            if heaters:  # obekräftat på äldre 01
                try:
                    await car.heat(True, heaters)
                    note("Säten, ratt och vindruta: kommandot skickat (inte bekräftat av bilen)")
                except Exception as e:
                    note(f"Säten, ratt och vindruta: {why(e)}")
            return True, text
        if is_unlocked(climate):
            reason = "bilen är olåst, lås den och försök igen"
            break
        note(f"Värmen, försök {attempt}: kommandot skickat men värmen är inte igång")
    note(f"VARNING: förvärmningen startade inte ({reason})")
    return False, reason

def spawn(tasks, coro):
    t = asyncio.create_task(coro)
    tasks.add(t)
    t.add_done_callback(tasks.discard)
    return t

async def run_jobs(car, ha, tasks):
    jobs = store.load("jobs.json", [])
    auto = any(j.get("enabled", True) and j["lead"] == "auto" for j in jobs)
    outdoor = await ha.outdoor() if auto else None
    jobs = store.load("jobs.json", [])  # kan ha ändrats medan temperaturen hämtades
    now = datetime.now(UTC)
    for job in jobs:
        day = due(job, now, outdoor)
        if day:
            job["fired"] = day
            if job.get("date"):
                job["enabled"] = False
            store.save("jobs.json", jobs)
            if job["lead"] == "auto":
                note(f"Automatisk start inför {job['time']}" + (f" ({outdoor:g} °C ute)" if outdoor is not None else ""))
            h, m = map(int, job["time"].split(":"))
            depart = datetime.combine(date.fromisoformat(day), clock(h, m), TZ)
            spawn(tasks, warm(car, job["temp"], ha.notify, (depart - now).total_seconds() / 60, **extras(job)))

def pace_of(s):
    """Minuter till nästa varsamma avläsning: tätt medan något händer med bilen."""
    busy = monitor.driving(s) or monitor.dig(s, "charge", "batteryState", "status") == "CHARGING" or is_active(s.get("climate") or {})
    if hass.settings()["autolock"] and monitor.lock(s) == "UNLOCKED":  # en bil som glömts öppen ska inte läsas tätt hela natten
        busy = busy or time.time() - (store.load("seen.json", {}).get("since") or time.time()) < 3600
    return BUSY if busy else GENTLE

async def read(car, ha, gentle=False):
    """En bakgrundsavläsning. on_status sköter journal, larm och entiteter. gentle=True lämnar Lynks egen app inloggad."""
    if gentle and car.api is None:
        return
    try:
        if not gentle:
            await car.status()
        elif await car.peek() is None:
            store.save("poll.json", {**store.load("poll.json", {}), "paused": datetime.now(UTC).isoformat(timespec="seconds")})
            return
        if store.load("poll.json", {}).get("error"):
            note("Kontakten med Lynk & Co är tillbaka")
        store.save("poll.json", {"error": None})
    except Exception as e:
        kind = type(e).__name__
        if store.load("poll.json", {}).get("error") != kind:  # bara när felet är nytt
            store.save("poll.json", {"error": kind})
            note(f"Bakgrundsavläsning misslyckades: {kind}")
            if kind in ("NotLoggedIn", "LynkCoAuthError"):
                await ha.notify("Inloggningen hos Lynk & Co gäller inte längre. Logga in igen under Profil.")

async def plug_reminder(car, ha, now):
    want = hass.settings()["plug_time"]
    local = now.astimezone(TZ)
    day = local.date().isoformat()
    if not want or store.load("plug.json", {}).get("day") == day:
        return
    h, m = map(int, want.split(":"))
    at = local.replace(hour=h, minute=m, second=0, microsecond=0)
    if not at <= local < at + timedelta(minutes=15):
        return
    store.save("plug.json", {"day": day})
    s = await car.status()
    if monitor.driving(s) or monitor.dig(s, "charge", "batteryState", "status") != "DISCONNECTED":
        return
    soc = monitor.pct(monitor.dig(s, "charge", "batteryState", "stateOfCharge"))
    await ha.notify("Bilen är inte inkopplad" + (f" ({soc} % i batteriet)." if soc is not None else "."))

async def run(car, ha, tasks):
    background = set()
    polled, published, looked = time.monotonic(), float("-inf"), float("-inf")
    guard, charging = set(), set()
    while True:
        try:
            await run_jobs(car, ha, tasks)
            wish = hass.settings()
            every = wish["poll"] or (pace_of(store.load("last.json", {})) if wish["gentle"] else 0)
            if every and time.monotonic() - polled >= every * 60 and not background:
                polled = time.monotonic()
                spawn(background, read(car, ha, gentle=not wish["poll"]))
            if vakt.load()["on"] and time.monotonic() - looked >= vakt.EVERY - 5 and not guard:
                looked = time.monotonic()
                spawn(guard, vakt.look(car, ha, note))
            await live.expire(ha)
            if not charging:
                spawn(charging, charge.tick(car, ha, note))
            if time.time() - store.load("battery.json", {}).get("at", 0) >= battery.EVERY:
                await battery.check(ha, wish["phase"])
            if time.monotonic() - published >= REPUBLISH:  # entiteterna försvinner när HA startas om
                published = time.monotonic()
                spawn(background, ha.publish(store.load("last.json", None)))
        except Exception:
            log.exception("schemaläggaren")
        try:
            await plug_reminder(car, ha, datetime.now(UTC))
        except Exception as e:
            note(f"Påminnelsen om laddkabeln misslyckades: {type(e).__name__}")
        await asyncio.sleep(20)
