'use strict';
/*
 * "Spela på hubben": plays on a Google Cast screen (Nest Hub, Chromecast) that Home Assistant knows. Home Assistant
 * does the casting (media_player.play_media); the screen fetches the picture from this server, made for it (see
 * hubArgs in ffmpeg.js). Reached through the Supervisor (homeassistant_api in config.yaml).
 */
const HA = () => process.env.NSK_HA_API || (process.env.SUPERVISOR_TOKEN ? 'http://supervisor/core/api' : '');
const enabled = () => !!HA();

async function api(method, path, body, ms = 15000, plain = false) {
  const r = await fetch(HA() + path, {
    method, signal: AbortSignal.timeout(ms),
    headers: { Authorization: 'Bearer ' + (process.env.SUPERVISOR_TOKEN || ''), 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const t = await r.text();
  if (!r.ok) throw new Error('Home Assistant svarade ' + r.status);
  if (plain) return t; // (a template's answer with one screen in it is valid JSON by accident)
  try { return JSON.parse(t); } catch (_) { return t; }
}

// one line per cast device: speakers have no screen, a Nest Hub's panel is 1024 × 600 (it takes 720p at most)
const TPL = "{% for e in integration_entities('cast') if e.startswith('media_player.') %}{{ [e, states(e), device_attr(e,'model') or '', state_attr(e,'friendly_name') or e] | tojson }}\n{% endfor %}";
const SPEAKER = /mini|audio|group|speaker|google home$|nest wifi/i;
let list = [], listAt = 0;
function parse(text) {
  const out = [];
  for (const line of String(text || '').split('\n')) {
    let x; try { x = JSON.parse(line); } catch (_) { continue; }
    if (!Array.isArray(x) || !/^media_player\.\w+$/.test(x[0]) || x[1] === 'unavailable' || SPEAKER.test(x[2])) continue;
    const hub = /nest hub|home hub/i.test(x[2]);
    out.push({ id: x[0], name: /^NestHub/i.test(x[3]) ? 'Nest Hub' : String(x[3]), height: hub ? 576 : 1080 });
  }
  return out;
}
/** The screens that are on the network now (asked at most every 20 s). */
async function devices(fresh) {
  if (!enabled()) return [];
  if (!fresh && Date.now() - listAt < 20e3) return list;
  list = parse(await api('POST', '/template', { template: TPL }, 8000, true));
  listAt = Date.now();
  return list;
}
const service = (name, data) => api('POST', '/services/media_player/' + name, data, 30000);
const state = (id) => api('GET', '/states/' + id, null, 8000);

/** Where the screen is in what it plays, in seconds (Home Assistant only writes it down now and then). */
function position(st, now = Date.now()) {
  const a = (st && st.attributes) || {};
  if (typeof a.media_position !== 'number') return null;
  const at = Date.parse(a.media_position_updated_at || '');
  return a.media_position + (st.state === 'playing' && at ? Math.max(0, (now - at) / 1000) : 0);
}
const RECEIVER = 'CC1AD845'; // Google's own player, which play_media starts
/** Is the screen playing this very thing (its address holds the name)? */
const onAir = (st, name) => {
  const a = (st && st.attributes) || {};
  return !!st && ['playing', 'paused', 'buffering'].includes(st.state) && (!a.app_id || a.app_id === RECEIVER) && (!a.media_content_id || String(a.media_content_id).includes(name));
};

module.exports = { enabled, devices, service, state, position, onAir, _parse: parse };
