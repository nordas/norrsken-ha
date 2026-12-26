"""Kopplingen till Home Assistant: notiser, utetemperatur, laddmätare och bilens entiteter.
Som tillägg sköts kopplingen av Supervisor. Fristående anges HA_URL och HA_TOKEN. Utan HA är alla anrop tysta."""
import asyncio, logging, os, re, secrets, time
import aiohttp
import monitor, store, vakt

BASE = "http://supervisor/core/api"
TIMEOUT = aiohttp.ClientTimeout(total=15)
log = logging.getLogger("ha")

DEFAULTS = {"notify": "", "poll": 0, "alerts": True, "plug_time": "", "outdoor": "", "meter": "sensor.apparat_bil", "old_trust": False, "buttons": False, "gentle": True, "key": False, "key_user": "", "autolock": False, "live": True, "results": True, "phase": "sensor.p1_meter_effekt_fas_3", "price": "sensor.elpris_totalt"}
POLLS = (0, 15, 30, 60, 120)

def page(env=os.environ):
    """Appens sida inne i Home Assistant. Tillägget heter som sin dator, med streck i stället för understreck."""
    name = env.get("HOSTNAME", "")
    return f"/app/{name.replace('-', '_')}" if re.fullmatch(r"[a-z0-9]+-minlynk", name) else ""

def connection(env=os.environ):
    """(token, basadress). Tom token betyder att appen körs utan Home Assistant."""
    if env.get("SUPERVISOR_TOKEN"):
        return env["SUPERVISOR_TOKEN"], BASE
    if env.get("HA_URL") and env.get("HA_TOKEN"):
        return env["HA_TOKEN"], env["HA_URL"].rstrip("/") + "/api"
    return "", BASE

def settings():
    return {**DEFAULTS, **store.load("settings.json", {})}

def check_settings(b):
    s = {k: b.get(k, v) for k, v in settings().items()}
    ok = (all(isinstance(s[k], str) for k in ("notify", "plug_time", "outdoor", "meter", "phase", "price"))
          and re.fullmatch(r"[a-z0-9_]*", s["notify"])
          and type(s["poll"]) is int and s["poll"] in POLLS
          and isinstance(s["alerts"], bool) and isinstance(s["old_trust"], bool)
          and isinstance(s["buttons"], bool) and isinstance(s["gentle"], bool) and isinstance(s["key"], bool) and isinstance(s["results"], bool) and isinstance(s["autolock"], bool) and isinstance(s["live"], bool)
          and re.fullmatch(r"(([01]\d|2[0-3]):[0-5]\d)?", s["plug_time"])
          and re.fullmatch(r"([a-z_]+\.[a-z0-9_]+)?", s["outdoor"])
          and all(re.fullmatch(r"(sensor\.[a-z0-9_]+)?", s[k]) for k in ("meter", "phase", "price")))
    if not ok:
        raise ValueError("inställningar")
    return s

def number(state):
    try:
        return float((state or {}).get("state"))
    except (TypeError, ValueError):
        return None

# Skript som Min Lynk lägger upp i Home Assistant. Alla konton där kan köra dem, därför finns varken upplåsning eller motorstart med.
EVENT = "min_lynk_kommando"
SCRIPTS = {"las_av": ("Läs av bilen", "mdi:refresh"), "las": ("Lås bilen", "mdi:car-door-lock"),
           "varm": ("Värm bilen", "mdi:car-defrost-front"), "varm_stopp": ("Stoppa värmen i bilen", "mdi:fan-off"),
           "blinka": ("Blinka med bilen", "mdi:car-light-high")}

# Bilnyckel skickar en notis till den valda telefonen, och där krävs att telefonen är upplåst.
# Lås upp bilen lyder bara den som slog på nyckeln: händelsen från Home Assistant säger vem som körde skriptet.
KEY = {"nyckel": ("Bilnyckel", "mdi:car-key"), "las_upp": ("Lås upp bilen", "mdi:car-door-lock-open"), "ga": ("Lås bilen när jag går", "mdi:walk")}
TAPPED = "mobile_app_notification_action"
ACTIONS = {"unlock": {"title": "Lås upp", "authenticationRequired": True}, "lock": {"title": "Lås"},
           "find": {"title": "Blinka och tuta", "authenticationRequired": True}}

class HA:
    retry = 5  # sekunder mellan försöken att lyssna

    def __init__(self, session, token=None, base=BASE):
        self.session = session
        self.token, self.base = connection() if token is None else (token, base)
        self.tasks, self.asked = set(), {}
        self.forget()

    def forget(self):
        """Glömmer sparad utetemperatur, t.ex. när sensorn bytts."""
        self._outdoor = (None, None)

    async def _call(self, method, path, body=None):
        if not self.token:
            return None
        try:
            async with self.session.request(method, f"{self.base}/{path}", json=body, timeout=TIMEOUT,
                                            headers={"Authorization": f"Bearer {self.token}"}) as r:
                if r.status == 404:
                    return None
                r.raise_for_status()
                return await r.json(content_type=None)
        except (aiohttp.ClientError, TimeoutError, ValueError) as e:
            log.warning("Home Assistant %s: %s", path.split("/")[0], type(e).__name__)
            return None

    async def state(self, entity):
        return await self._call("GET", f"states/{entity}") if entity else None

    async def notifiers(self):
        for d in await self._call("GET", "services") or []:
            if d.get("domain") == "notify":
                return sorted(k for k in d.get("services", {}) if k != "send_message")
        return []

    async def phones(self):
        """Telefonernas riktiga namn i Home Assistant och vems de är: {"mobile_app_…": "iPhone O.N (Oskar)"}."""
        template = ("{% set o = namespace(x=[]) %}{% for d in integration_entities('mobile_app') | map('device_id') | reject('none') | unique %}"
                    "{% set u = namespace(x=[]) %}{% for p in states.person if p.attributes.device_trackers | default([]) | select('in', device_entities(d)) | list %}{% set u.x = u.x + [p.name] %}{% endfor %}"
                    "{% set o.x = o.x + [[device_attr(d, 'name'), device_attr(d, 'name_by_user'), u.x]] %}{% endfor %}{{ o.x | to_json }}")
        out = {}
        for name, own, people in await self._call("POST", "template", {"template": template}) or []:
            label = (own or name or "") + (f" ({' och '.join(people[:2])})" if people else "")
            for n in filter(None, (name, own)):
                out["mobile_app_" + re.sub(r"[^a-z0-9]+", "_", n.lower()).strip("_")] = label
        return out

    async def history(self, entity, start):
        """Värdena sedan start, i tidsordning."""
        got = await self._call("GET", f"history/period/{start}?filter_entity_id={entity}&end_time=2100-01-01T00:00:00Z&minimal_response&no_attributes&significant_changes_only=0")
        return got[0] if got else []

    async def notify(self, text, data=None):
        """Notis till vald telefon, annars i Home Assistants egen notislista. True om den gick fram till HA."""
        body = {"title": "Min Lynk", "message": text}
        target = settings()["notify"]
        if page():  # ett tryck på notisen öppnar appen
            data = {"url": page(), "clickAction": page(), **(data or {})}
        if target and await self._call("POST", f"services/notify/{target}", {**body, **({"data": data} if data else {})}) is not None:
            return True
        return await self._call("POST", "services/persistent_notification/create",
                                {**body, "notification_id": "min_lynk"}) is not None

    async def live(self, tag, card, quiet=False):
        """Startar eller uppdaterar en ruta på låsskärmen. card=None tar bort den. True när Home Assistant tog emot."""
        target = settings()["notify"]
        if not target.startswith("mobile_app_"):
            return card is None
        if card is None:
            body = {"message": "clear_notification", "data": {"tag": tag}}
        else:
            data = {"tag": tag, "live_update": True, "critical_text": card["short"], "notification_icon": card["icon"], "notification_icon_color": card["color"],
                    "silent": quiet, "alert_once": True}
            if "progress" in card:
                data |= {"progress": card["progress"], "progress_max": 100, "progress_bar_color": card["color"]}
            if page():
                data |= {"url": page(), "clickAction": page()}
            body = {"title": card["title"], "message": card["text"], "data": data}
        return await self._call("POST", f"services/notify/{target}", body) is not None

    async def ask(self, text, actions, minutes=5):
        """Notis med knappar. Varje knapp har en hemlig engångskod, så att bara den som fick notisen kan trycka."""
        now, group = time.monotonic(), secrets.token_urlsafe(8)
        self.asked = {k: v for k, v in self.asked.items() if v[1] > now}
        codes = {name: "MINLYNK_" + secrets.token_urlsafe(24) for name in actions}
        self.asked.update({code: (name, now + minutes * 60, group) for name, code in codes.items()})
        return await self.notify(text, {"actions": [{"action": code, **ACTIONS[name]} for name, code in codes.items()],
                                        "push": {"interruption-level": "time-sensitive"}, "tag": "min_lynk_fraga"})

    def answer(self, code):
        """Vilken knapp koden hör till, en gång. None när den är okänd, använd eller för gammal."""
        name, until, group = self.asked.get(code, (None, 0, None))
        if name:
            self.asked = {k: v for k, v in self.asked.items() if v[2] != group}
        return name if until > time.monotonic() else None

    async def outdoor(self):
        """Utetemperatur från vald sensor, annars från första väderentiteten. Sparas i 10 minuter."""
        at, value = self._outdoor
        if at is not None and time.monotonic() - at < 600:
            return value
        chosen = await self.state(settings()["outdoor"])
        value = number(chosen)
        if value is None and chosen:
            value = (chosen.get("attributes") or {}).get("temperature")
        if value is None:
            for s in await self._call("GET", "states") or []:
                t = (s.get("attributes") or {}).get("temperature")
                if s.get("entity_id", "").startswith("weather.") and isinstance(t, (int, float)):
                    value = t
                    break
        value = value if isinstance(value, (int, float)) else None
        self._outdoor = (time.monotonic(), value)
        return value

    async def meter(self):
        """Laddning hemma från elmätaren: effekt nu samt energi och kostnad den här månaden."""
        prefix = settings()["meter"]
        if not prefix or not self.token:
            return None
        out = {k: number(await self.state(f"{prefix}_{name}"))
               for k, name in (("w", "effekt"), ("kwh", "energi_manad"), ("kr", "kostnad_manad"))}
        return out if any(v is not None for v in out.values()) else None

    async def app_update(self):
        """Tilläggets uppdateringsentitet, eller None när appen inte är installerad som tillägg."""
        for s in await self._call("GET", "states") or []:
            a = s.get("attributes") or {}
            if s.get("entity_id", "").startswith("update.") and a.get("title") == "Min Lynk":
                return {"entity": s["entity_id"], "installed": a.get("installed_version"), "latest": a.get("latest_version"),
                        "available": s.get("state") == "on", "busy": bool(a.get("in_progress"))}
        return None

    async def install_update(self, entity):
        """HA svarar först när uppdateringen är klar, och då har den här processen redan bytts ut."""
        await self._call("POST", "services/update/install", {"entity_id": entity})

    async def set_buttons(self, on, scripts=None):
        """Lägger upp eller tar bort skripten. Sant när Home Assistant tog emot alla."""
        ok = True
        for name, (alias, icon) in (scripts or SCRIPTS).items():
            path = f"config/script/config/min_lynk_{name}"
            if on:
                body = {"alias": alias, "icon": icon, "mode": "single", "description": "Skapat av Min Lynk.",
                        "sequence": [{"event": EVENT, "event_data": {"kommando": name}}]}
                if name == "varm":
                    body["sequence"][0]["event_data"]["temperatur"] = "{{ temperatur | default(21) | int(21) }}"
                    body["fields"] = {"temperatur": {"name": "Temperatur", "description": "Önskad temperatur i kupén.", "default": 21,
                                                     "selector": {"number": {"min": 15, "max": 28, "unit_of_measurement": "°C"}}}}
                ok = await self._call("POST", path, body) is not None and ok
            else:
                await self._call("DELETE", path)
        return ok

    async def listen(self, handle):
        """Tar emot skriptens händelser och tryck på notisernas knappar. Ansluter igen om kontakten bryts."""
        url = self.base.removesuffix("/api") + ("/websocket" if self.base == BASE else "/api/websocket")
        if settings()["buttons"]:  # en ny version kan ha ändrat skripten
            await self.set_buttons(True)
        if settings()["key"]:
            await self.set_buttons(True, KEY)
        while self.token:
            if settings()["buttons"] or settings()["key"] or self.asked or vakt.load()["on"]:
                try:
                    async with self.session.ws_connect(url, heartbeat=30) as ws:
                        await ws.receive_json(timeout=15)
                        await ws.send_json({"type": "auth", "access_token": self.token})
                        if (await ws.receive_json(timeout=15)).get("type") != "auth_ok":
                            raise ValueError("nyckeln godkändes inte")
                        await ws.send_json({"id": 1, "type": "subscribe_events", "event_type": EVENT})
                        await ws.send_json({"id": 2, "type": "subscribe_events", "event_type": TAPPED})
                        async for m in ws:
                            if m.type != aiohttp.WSMsgType.TEXT:
                                continue
                            event = m.json().get("event") or {}
                            data = event.get("data") or {}
                            if event.get("event_type") == TAPPED:
                                if name := self.answer(data.get("action")):
                                    await handle("tryck_" + name, {})
                                continue
                            name = data.get("kommando")
                            if name in SCRIPTS and settings()["buttons"] or name in KEY and settings()["key"]:
                                await handle(name, {**data, "user": (event.get("context") or {}).get("user_id")})
                except (aiohttp.ClientError, TimeoutError, ValueError, TypeError) as e:
                    log.warning("händelser: %s", type(e).__name__)
            await asyncio.sleep(self.retry)

    async def publish(self, s):
        if not self.token or not s:
            return
        for entity, value, attrs in monitor.entities(s):
            await self._call("POST", f"states/{entity}", {"state": value, "attributes": attrs})
        if log := store.load("log.json", []):
            await self._call("POST", "states/sensor.min_lynk_handelse", {"state": log[0]["text"][:250], "attributes": {
                "friendly_name": "Lynk Senaste händelse", "icon": "mdi:history", "tid": log[0]["at"],
                "tidigare": [f"{x['at']} {x['text']}" for x in log[1:11]]}})
