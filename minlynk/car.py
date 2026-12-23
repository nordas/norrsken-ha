import asyncio, logging, time
from datetime import datetime, timezone
from lynk.api import LynkCoAPI
from lynk.legacy import Legacy
import aiohttp
import store

OLD_WAIT = 20  # sekunder
CLAIM_FOR = 600  # så länge räknas sessionen som vår innan den kontrolleras igen

class NotLoggedIn(Exception):
    pass

class Car:
    """Kontot har bara en session. Vi tar den först när den behövs; bakgrundsavläsning är avstängd som standard."""

    def __init__(self, session, on_status=None):
        self.session = session
        self.on_status = on_status  # anropas efter varje lyckad avläsning
        self.lock = asyncio.Lock()
        self.load()

    def load(self):
        t = store.load("tokens.json", None)
        self.vin, self.api, self.old = None, None, None
        self.claimed, self.known_lock = None, (0, None)
        if t:
            self.device = t["device"]
            self.api = LynkCoAPI(self.session, t["access"], t["refresh"], self.device, self._save)
            self.old = Legacy(self.session, self.api)

    def _save(self, access, refresh):
        store.save("tokens.json", {"access": access, "refresh": refresh, "device": self.device})

    async def _claim(self):
        if self.api is None:
            raise NotLoggedIn
        try:
            ok = await self.api.validate_session()
        except Exception:
            ok = False
        if not ok:  # utgången token ger 401 här
            await self.api.refresh_tokens()
            if not await self.api.validate_session():
                raise RuntimeError("Lynk & Co godkände inte sessionen")
        if not self.vin:
            cars = await self.api.get_vehicles()
            if not cars:
                raise RuntimeError("Inga bilar på kontot")
            # Lynk lägger uppgifterna under "vehicle"
            self.vin = next((v for c in cars if (v := (c.get("vehicle") or c).get("vin"))), None)
            if not self.vin:
                raise RuntimeError("Lynk & Co lämnade inget chassinummer")

    async def _ready(self, force=False):
        """Ett kommando ska inte vänta på en ny kontroll av sessionen när den nyss var vår."""
        if not force and self.vin and self.claimed is not None and time.monotonic() - self.claimed < CLAIM_FOR:
            return
        async with self.lock:
            await self._claim()
            self.claimed = time.monotonic()

    async def _call(self, f):
        """Kör anropet direkt. Har en annan enhet tagit sessionen tas den tillbaka och anropet görs om en gång."""
        await self._ready()
        try:
            return await f()
        except aiohttp.ClientResponseError as e:
            if e.status not in (401, 403):
                raise
        await self._ready(force=True)
        return await f()

    def lock_seen(self, status):
        """Låsets läge har lästs separat. Spara det, så att en äldre avläsning som är på väg in inte skriver över det."""
        self.known_lock = (time.monotonic(), status)
        s = store.load("last.json", {})
        if s:
            s["vehicle"] = {**(s.get("vehicle") or {}), "centralLock": {**((s.get("vehicle") or {}).get("centralLock") or {}), "status": status}}
            store.save("last.json", s)
        return s

    async def status(self, force_old=False, quick=False):
        """quick=True svarar så fort den nya tjänsten har svarat. Den äldres värden fylls på i last.json när de kommer."""
        began = time.monotonic()
        await self._ready(force=True)
        calls = {"charge": self.api.get_charge_state, "climate": self.api.get_climate_state,
                 "fuel": self.api.get_fuel_state, "doors": self.api.get_doors_windows,
                 "vehicle": self.api.get_vehicle_data, "meta": self.api.get_vehicle_metadata,
                 "location": self.api.get_location}
        reading = asyncio.create_task(self._old(force_old))
        try:
            res = await asyncio.gather(*(f(self.vin) for f in calls.values()), return_exceptions=True)
            if all(isinstance(v, Exception) for v in res):
                raise res[0]
            if not quick:
                await reading
        except BaseException:
            reading.cancel()
            raise
        s = {k: (None if isinstance(v, Exception) else v) for k, v in zip(calls, res)}
        if self.known_lock[0] > began and isinstance(s["vehicle"], dict):
            s["vehicle"] = {**s["vehicle"], "centralLock": {**(s["vehicle"].get("centralLock") or {}), "status": self.known_lock[1]}}
        s["_at"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
        if reading.done():
            s["old"], s["_old_error"] = reading.result(), self.old.error if self.old else None
        else:  # visa de senast kända så länge
            before = store.load("last.json", {})
            s["old"], s["_old_error"], s["_old_pending"] = before.get("old"), before.get("_old_error"), True
            self.filling = asyncio.create_task(self._fill(reading, s["_at"]))
        s["_missing"] = [k for k, v in zip(calls, res) if isinstance(v, Exception)]
        store.save("last.json", s)
        if not s.get("_old_pending"):
            await self._tell(s)
        return s

    async def _tell(self, s):
        if self.on_status:
            try:
                await self.on_status(s)
            except Exception:  # journal och larm får inte stoppa visningen
                logging.getLogger("bil").exception("tolkning av status")

    async def _fill(self, reading, at):
        """Lägger in den äldre tjänstens värden i avläsningen som redan har visats."""
        old = await reading
        s = store.load("last.json", {})
        if s.get("_at") != at:
            return  # en nyare avläsning har hunnit före
        s.pop("_old_pending", None)
        s["old"], s["_old_error"] = old, self.old.error if self.old else None
        store.save("last.json", s)
        await self._tell(s)

    async def _old(self, force):
        if not self.old:
            return None
        try:  # den nya tjänstens värden ska inte vänta på en seg äldre tjänst
            return await asyncio.wait_for(self.old.read(self.vin, force), OLD_WAIT)
        except TimeoutError:
            self.old.error, self.old.failed = "Lynks äldre tjänst svarade inte i tid.", time.monotonic()
        except Exception:  # ett fel där får inte dölja resten av bilen
            logging.getLogger("bil").exception("äldre tjänsten")
            self.old.error = "Den äldre tjänstens svar gick inte att läsa."
        return None

    async def old_command(self, name, *args):
        """Kommando via Lynks äldre tjänst (förvärmning med tid och nivå, motorstart)."""
        await self._call(lambda: getattr(self.old, name)(self.vin, *args))

    async def locate(self):
        await self._call(lambda: self.api.request_location(self.vin))

    async def set_limit(self, percent, wait=30):
        """Skickar laddgränsen och läser tillbaka den. Returnerar värdet bilen rapporterar."""
        await self._call(lambda: self.api.set_charge_limit(self.vin, percent))
        await asyncio.sleep(wait)
        state = await self._call(lambda: self.api.get_charge_state(self.vin))
        return ((state.get("batteryState") or {}).get("chargeLimit") or {}).get("value")

    async def heat(self, on, zones):
        """Säten, ratt och vindruta. Lynk vill ha zonerna med versaler."""
        await self.command("start_heaters" if on else "stop_heaters", [z.upper() for z in zones])

    async def command(self, name, *args):
        await self._call(lambda: getattr(self.api, name)(self.vin, *args))

    async def vehicle_data(self):
        return await self._call(lambda: self.api.get_vehicle_data(self.vin))

    async def climate(self):
        return await self._call(lambda: self.api.get_climate_state(self.vin))

    async def start(self, temp):
        await self._call(lambda: self.api.start_conditioning(self.vin, temp))

    async def stop(self):
        await self._call(lambda: self.api.stop_conditioning(self.vin))

def is_active(climate):
    return str((climate or {}).get("status") or "").upper().startswith("ACTIVE")

def is_driving(climate):
    return str((climate or {}).get("status") or "").upper().startswith("DRIVE")
