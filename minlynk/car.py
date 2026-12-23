import asyncio, logging, time
from datetime import datetime, timezone
from lynk.api import LynkCoAPI
from lynk.legacy import Legacy
import store

OLD_WAIT = 20  # sekunder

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

    async def status(self, force_old=False):
        async with self.lock:
            await self._claim()
            calls = {"charge": self.api.get_charge_state, "climate": self.api.get_climate_state,
                     "fuel": self.api.get_fuel_state, "doors": self.api.get_doors_windows,
                     "vehicle": self.api.get_vehicle_data, "meta": self.api.get_vehicle_metadata,
                     "location": self.api.get_location}
            *res, old = await asyncio.gather(*(f(self.vin) for f in calls.values()), self._old(force_old), return_exceptions=True)
        if all(isinstance(v, Exception) for v in res):
            raise res[0]
        s = {k: (None if isinstance(v, Exception) else v) for k, v in zip(calls, res)}
        s["_at"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
        s["old"] = old if isinstance(old, dict) else None
        s["_old_error"] = self.old.error if self.old else None
        s["_missing"] = [k for k, v in zip(calls, res) if isinstance(v, Exception)]
        store.save("last.json", s)
        if self.on_status:
            try:
                await self.on_status(s)
            except Exception:  # journal och larm får inte stoppa visningen
                logging.getLogger("bil").exception("tolkning av status")
        return s

    async def _old(self, force):
        if not self.old:
            return None
        try:  # den nya tjänstens värden ska inte vänta på en seg äldre tjänst
            return await asyncio.wait_for(self.old.read(self.vin, force), OLD_WAIT)
        except TimeoutError:
            self.old.error, self.old.failed = "Lynks äldre tjänst svarade inte i tid.", time.monotonic()
            return None

    async def old_command(self, name, *args):
        """Kommando via Lynks äldre tjänst (förvärmning med tid och nivå, motorstart)."""
        async with self.lock:
            await self._claim()
            await getattr(self.old, name)(self.vin, *args)

    async def locate(self):
        async with self.lock:
            await self._claim()
            await self.api.request_location(self.vin)

    async def set_limit(self, percent, wait=30):
        """Skickar laddgränsen och läser tillbaka den. Returnerar värdet bilen rapporterar."""
        async with self.lock:
            await self._claim()
            await self.api.set_charge_limit(self.vin, percent)
        await asyncio.sleep(wait)
        async with self.lock:
            await self._claim()
            state = await self.api.get_charge_state(self.vin)
        return ((state.get("batteryState") or {}).get("chargeLimit") or {}).get("value")

    async def heat(self, on, zones):
        """Säten, ratt och vindruta. Lynk vill ha zonerna med versaler."""
        await self.command("start_heaters" if on else "stop_heaters", [z.upper() for z in zones])

    async def command(self, name, *args):
        async with self.lock:
            await self._claim()
            await getattr(self.api, name)(self.vin, *args)

    async def vehicle_data(self):
        async with self.lock:
            await self._claim()
            return await self.api.get_vehicle_data(self.vin)

    async def climate(self):
        async with self.lock:
            await self._claim()
            return await self.api.get_climate_state(self.vin)

    async def start(self, temp):
        async with self.lock:
            await self._claim()
            await self.api.start_conditioning(self.vin, temp)

    async def stop(self):
        async with self.lock:
            await self._claim()
            await self.api.stop_conditioning(self.vin)

def is_active(climate):
    return str((climate or {}).get("status") or "").upper().startswith("ACTIVE")

def is_driving(climate):
    return str((climate or {}).get("status") or "").upper().startswith("DRIVE")
