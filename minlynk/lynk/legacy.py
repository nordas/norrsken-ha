"""Lynks äldre fordonstjänst, som 01 före 2025 byggdes för. Den har däcktryck, 12 V, service och lampor, som den nya saknar.

Samma inloggning som i api.py: validate-session lämnar en egen nyckel (cccToken) till den äldre tjänsten.
Adresser och meddelanden är hämtade från TobiasLaross/Hass-Lynk-Co och Donkie/Hass-Lynk-Co. Till skillnad från dem
kontrolleras servrarnas certifikat här, eftersom nyckeln kan låsa upp bilen. Går ett certifikat inte att verifiera på vanligt sätt
kan ägaren välja att lita på just det (inställningen old_trust). Då sparas dess fingeravtryck, och bara det godtas sedan."""
import asyncio, hashlib, re, ssl, time, uuid
from urllib.parse import urlsplit
import aiohttp
from .api import _decode_jwt_claims
from .const import IAM_BASE
import store

DATA = "https://vehicle-data-tls.aion.connectedcar.cloud/api/v1/vds/vehicles"
CONTROL = "https://remote-vehicle-control-tls.aion.connectedcar.cloud/api/v1/rvc/vehicles"
DRIVERS = "https://delegated-driver-tls.aion.connectedcar.cloud/delegated-driver/api/delegateddriver/v1/vehicle"
OLD_IAM = "https://iam-service-prod.westeurope.cloudapp.azure.com/validate-session"
TIMEOUT = aiohttp.ClientTimeout(total=15)
PAUSE = 3600  # sekunder innan en tjänst som inte svarat provas igen vid vanlig avläsning

ONCE = {"dayofweek": ["ONCE"], "startTimeOfDay": "00:00", "timerId": "1", "ventilationItems": ["ALL"], "scheduledTime": 10}

class LegacyError(Exception):
    """Felet är skrivet för att visas för användaren."""

async def fingerprint(host, port=443):
    """Certifikatets fingeravtryck. Inget skickas till servern, varken nyckel eller chassinummer."""
    ctx = ssl.create_default_context()
    ctx.check_hostname, ctx.verify_mode = False, ssl.CERT_NONE
    _, w = await asyncio.wait_for(asyncio.open_connection(host, port, ssl=ctx), 15)
    try:
        return hashlib.sha256(w.get_extra_info("ssl_object").getpeercert(True)).hexdigest()
    finally:
        w.close()

def explain(e):
    if isinstance(e, LegacyError):
        return str(e)
    if isinstance(e, aiohttp.ClientConnectorCertificateError):
        why = getattr(e.certificate_error, "verify_message", "") or type(e.certificate_error).__name__
        return f"Den äldre tjänstens certifikat kunde inte verifieras ({e.host.split('.')[0]}: {why})."
    if isinstance(e, aiohttp.ServerFingerprintMismatch):
        return "Den äldre tjänsten har bytt certifikat. Slå av och på den under Profil om du vill lita på det nya."
    if isinstance(e, aiohttp.ClientResponseError):
        return f"Den äldre tjänsten nekade ({e.status})."
    return f"Den äldre tjänsten svarar inte ({type(e).__name__})."

def clean(v):
    """ENGINE_OIL_LEVEL_STATUS_NORMAL blir NORMAL, så att värdena går att jämföra och översätta."""
    if isinstance(v, dict):
        return {k: clean(x) for k, x in v.items()}
    if isinstance(v, list):
        return [clean(x) for x in v]
    return re.sub(r"^[A-Z0-9_]*?_STATUS_(?=[A-Z])", "", v) if isinstance(v, str) else v

def readable(record):
    """12 V-spänningen kommer i tiondels volt från 2022 års bil (142 = 14,2 V)."""
    b = record.get("battery")
    if isinstance(b, dict) and isinstance(b.get("voltage"), (int, float)) and 60 < b["voltage"] < 200:
        b["voltage"] = b["voltage"] / 10
    if isinstance(b, dict) and b.get("chargeLevel") == 0 and isinstance(b.get("voltage"), (int, float)) and b["voltage"] > 11:
        b["chargeLevel"] = None  # 0 % går inte ihop med spänningen: bilen mäter inte nivån
        for k in ("health", "powerLevel", "energyLevel"):
            if b.get(k) in (0, "0"):
                b[k] = None
    fuel = record.get("fuel")
    if isinstance(fuel, dict):
        for k in ("averageConsumption", "averageConsumptionLatestDrivingCycle"):
            if isinstance(fuel.get(k), (int, float)) and 0 < fuel[k] < .5:
                fuel[k] = round(fuel[k] * 100, 1)  # 2022 års bil lämnar liter per km
    return record

class Legacy:
    def __init__(self, session, api):
        self.session, self.api = session, api
        self.token, self.user, self.failed, self.error = None, None, 0, None

    async def _call(self, method, url, headers, body=None):
        host = urlsplit(url).netloc
        try:
            return await self._send(method, url, headers, body, self._trust(host))
        except aiohttp.ClientConnectorCertificateError:
            if not store.load("settings.json", {}).get("old_trust"):
                raise
        name, _, port = host.partition(":")
        store.save("pins.json", {**store.load("pins.json", {}), host: await fingerprint(name, int(port or 443))})
        return await self._send(method, url, headers, body, self._trust(host))

    def _trust(self, host):
        pin = store.load("pins.json", {}).get(host)
        return aiohttp.Fingerprint(bytes.fromhex(pin)) if pin else True

    async def _send(self, method, url, headers, body, trust):
        async with self.session.request(method, url, headers=headers, json=body, timeout=TIMEOUT, ssl=trust) as r:
            r.raise_for_status()
            try:
                return await r.json(content_type=None)
            except ValueError:
                return None

    async def _key(self):
        if self.token:
            try:
                if _decode_jwt_claims(self.token).get("exp", 0) > time.time() + 60:
                    return self.token
            except Exception:
                pass  # går inte att läsa: hämta en ny
        body = {"deviceUuid": self.api.device_id, "isLogin": True}
        got, error = None, None
        url = f"{IAM_BASE}/validate-session"
        for u, h in ((url, self.api._build_headers(url)),
                     (OLD_IAM, {"X-Auth-Token": self.api.access_token, "api-version": "1", "Accept": "application/json"})):
            try:
                got = (await self._call("POST", u, h, body) or {}).get("cccToken")
            except (aiohttp.ClientError, asyncio.TimeoutError) as e:
                error = e
            if got:
                self.token = got
                return got
        if error:
            raise error
        raise LegacyError("Lynk & Co lämnade ingen nyckel till den äldre tjänsten.")

    async def _auth(self, method, url, body=None, extra=None):
        for attempt in (1, 2):
            headers = {"Authorization": f"Bearer {await self._key()}", "Accept": "application/json", **(extra or {})}
            try:
                return await self._call(method, url, headers, body)
            except aiohttp.ClientResponseError as e:
                if e.status != 401 or attempt == 2:
                    raise
                self.token = None

    async def read(self, vin, force=False):
        """{"record", "shadow"} eller None. Kastar aldrig: orsaken finns i self.error."""
        if self.error and not force and time.monotonic() - self.failed < PAUSE:
            return None
        try:
            await self._key()
            res = await asyncio.gather(*(self._auth("GET", f"{DATA}/{vin}/data/{k}") for k in ("record", "shadow")),
                                       return_exceptions=True)
            out = {k: readable(clean(v)) for k, v in zip(("record", "shadow"), res) if isinstance(v, dict) and v}
            if not out:
                raise next((e for e in res if isinstance(e, Exception)), LegacyError("Den äldre tjänsten har inga uppgifter om bilen."))
        except Exception as e:
            self.error, self.failed = explain(e), time.monotonic()
            return None
        self.error = None
        return out

    def held(self):
        """Headers with the key at hand while it is valid, else None. Fetching a new key would log Lynk's own app out."""
        if not self.token or _decode_jwt_claims(self.token).get("exp", 0) < time.time() + 60:
            return None
        return {"Authorization": f"Bearer {self.token}", "Accept": "application/json"}

    async def glance(self, vin):
        """Same as read(), but only with a key that is still valid. None otherwise."""
        try:
            if not (headers := self.held()):
                return None
            res = await asyncio.gather(*(self._call("GET", f"{DATA}/{vin}/data/{k}", headers) for k in ("record", "shadow")))
            out = {k: readable(clean(v)) for k, v in zip(("record", "shadow"), res) if isinstance(v, dict) and v}
            return out if len(out) == 2 else None
        except Exception:
            return None

    async def alarm(self, vin):
        """The car's own alarm state, only with a key that is still valid: fetching a new one would log Lynk's own app out."""
        try:
            if not (headers := self.held()):
                return None
            data = await self._call("GET", f"{DATA}/{vin}/data/shadow", headers)
            return ((data or {}).get("vls") or {}).get("alarmStatusData")
        except Exception:
            return None

    async def _command(self, vin, what, body):
        try:
            if not self.user:
                drivers = (await self._auth("GET", f"{DRIVERS}/{vin}/drivers") or {}).get("drivers") or []
                if not drivers:
                    raise LegacyError("Den äldre tjänsten hittar ingen förare för bilen.")
                self.user = drivers[0]["userId"]
            await self._auth("POST", f"{CONTROL}/{vin}/remotecontrol/{what}", body,
                             {"userId": self.user, "X-B3-TraceId": uuid.uuid4().hex})
        except Exception as e:
            raise LegacyError(explain(e)) from e

    async def climate_start(self, vin, level="HIGH", minutes=30, extra=True):
        """extra=False skickar en tom värmelista. Obeprövat: tanken är att bakruta och säten då förblir av."""
        await self._command(vin, "climate", {**ONCE, "command": "START", "climateLevel": level, "heatItems": ["ALL"] if extra else [],
                                             "durationInSeconds": minutes * 60})

    async def climate_stop(self, vin):
        await self._command(vin, "climate", {**ONCE, "command": "STOP", "durationInSeconds": 1})

    async def engine_start(self, vin, minutes=10):
        await self._command(vin, "engine", {"command": "START", "durationInSeconds": minutes * 60})

    async def engine_stop(self, vin):
        await self._command(vin, "engine", {"command": "STOP", "durationInSeconds": 1800})
