'use strict';
const fs = require('fs');
const path = require('path');
const vault = require('./vault');

const DEFAULT_CONFIG = {
  configured: false,
  source: 'xtream',
  xtream: { server: '', username: '', password: '' },
  m3u: { url: '', epgUrl: '' },
  profiles: [
    { id: 'p1', name: 'Jag', color: '#35d0a0', kids: false },
    { id: 'p2', name: 'Barn', color: '#f5b942', kids: true },
  ],
  options: {
    appName: 'Norrsken',
    hideAdult: true,
    cleanNames: true,
    liveFormat: 'hls', // hls | ts
    audioMode: 'auto', // auto | eac3 | ac3 | aac | copy
    maxRes: 'orig', // orig | 1080 (only when the picture must be converted)
    previews: 'sound', // sound | muted | off
    directPlay: 'auto', // auto: TV fetches from provider directly, falls back to proxy | off: always via server
    userAgent: '',
    epgUrl: '',
    kidsPattern: '',
    pauseMode: 'auto', // auto: archive when the channel has one, else record to disk | archive: archive only | off
    pauseMax: 60, // minutes a paused live channel is recorded at most
    tmdbKey: '', // themoviedb.org key: what is on Netflix, Max, Disney+ and Prime Video
    services: ['netflix', 'max', 'disney', 'prime'],
  },
  hidden: { live: [], movie: [], series: [] },
};

// saved files that are copied, and how often at most (ms): the settings every time, the watching state (saved every few
// seconds while something plays) once an hour
const KEEP_COPY = { 'config.json': 0, 'state.json': 3600e3 };

function clone(o) { return JSON.parse(JSON.stringify(o)); }

function merge(base, over) {
  if (!over || typeof over !== 'object' || Array.isArray(over)) return over === undefined ? base : over;
  const out = Array.isArray(base) ? [] : { ...base };
  for (const k of Object.keys(over)) {
    const b = base ? base[k] : undefined;
    out[k] = b && typeof b === 'object' && !Array.isArray(b) ? merge(b, over[k]) : over[k];
  }
  return out;
}

class Store {
  constructor(dir) {
    this.dir = dir;
    fs.mkdirSync(dir, { recursive: true });
    this.config = merge(clone(DEFAULT_CONFIG), this.read('config.json') || {});
    // the provider's account is encrypted on disk with the key in Home Assistant's secrets.yaml (see vault.js)
    const v = vault.openConfig(this.config);
    this.locked = v.locked;
    if (v.locked) console.error('[nyckel] Leverantörens uppgifter är krypterade men nyckeln i secrets.yaml saknas eller har ändrats: lägg tillbaka raden ' + vault.KEY_NAME + ', eller skriv in uppgifterna igen under /setup');
    if (v.plain) { this.saveConfig(); console.log('[nyckel] Leverantörens uppgifter är nu krypterade med nyckeln i secrets.yaml'); }
    this.state = this.read('state.json') || { profiles: {} };
    if (!this.state.profiles) this.state.profiles = {};
    this._stateTimer = null;
  }

  file(name) { return path.join(this.dir, name); }

  /**
   * A saved file. Cut off or damaged (a power cut): its copy (.bak) instead of starting over with nothing.
   * null when there is none (the first start).
   */
  read(name) {
    const f = this.file(name);
    const load = (p) => { const o = JSON.parse(fs.readFileSync(p, 'utf8')); if (!o || typeof o !== 'object') throw new Error('tom'); return o; };
    try { return load(f); } catch (e) {
      if (!(name in KEEP_COPY) || (e.code === 'ENOENT' && !fs.existsSync(f + '.bak'))) return null;
      try { const o = load(f + '.bak'); console.error('[lagring]', name, 'gick inte att läsa – använder säkerhetskopian'); return o; } catch (_) {
        console.error('[lagring]', name, 'gick inte att läsa, och det finns ingen hel säkerhetskopia'); return null;
      }
    }
  }

  write(name, obj) {
    const f = this.file(name);
    const text = JSON.stringify(obj);
    const every = KEEP_COPY[name];
    if (every === undefined) { this.put(f, text, false); return; } // a cache: fetched again when it is lost
    this.put(f, text, true);
    let at = 0;
    try { at = fs.statSync(f + '.bak').mtimeMs; } catch (_) { /* no copy yet */ }
    // the copy has the same content as the file (never an older config: it could hold the account unencrypted)
    if (Math.abs(Date.now() - at) >= every) try { this.put(f + '.bak', text, true); } catch (e) {
      console.error('[lagring] säkerhetskopian:', e.message);
      if (!every) try { fs.rmSync(f + '.bak', { force: true }); } catch (_) { /* nothing more to do */ }
    }
  }

  /** The whole file or none of it: written beside, on the disk (sync) before it takes the old one's place. */
  put(f, text, sync) {
    const tmp = f + '.' + process.pid + '.tmp';
    try {
      const fd = fs.openSync(tmp, 'w');
      try { fs.writeFileSync(fd, text); if (sync) fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      fs.renameSync(tmp, f);
    } catch (e) { fs.rmSync(tmp, { force: true }); throw e; } // (a full disk: no half-written file left behind)
  }

  saveConfig() {
    this.write('config.json', vault.sealConfig(this.config));
    if (this.locked && !vault.FIELDS.some(p => vault.isSealed(p.reduce((x, k) => (x ? x[k] : undefined), this.config)))) this.locked = false;
  }

  saveState() {
    clearTimeout(this._stateTimer);
    this._stateTimer = setTimeout(() => {
      try { this.write('state.json', this.state); } catch (e) { console.error('state save failed', e.message); }
    }, 800);
  }

  flush() {
    clearTimeout(this._stateTimer);
    try { this.write('state.json', this.state); } catch (_) { /* ignore */ }
  }

  profile(id) {
    return this.config.profiles.find(p => p.id === id) || this.config.profiles[0] || { id: 'p1', name: 'Jag', kids: false };
  }

  profileState(id) {
    let s = this.state.profiles[id];
    if (!s) s = this.state.profiles[id] = { myList: [], progress: {}, recent: [] };
    if (!s.myList) s.myList = [];
    if (!s.progress) s.progress = {};
    if (!s.recent) s.recent = [];
    return s;
  }

  readCache(name) { return this.read('cache-' + name + '.json'); }
  writeCache(name, obj) {
    try { this.write('cache-' + name + '.json', obj); } catch (e) { console.error('cache write failed', e.message); }
  }
}

module.exports = { Store, DEFAULT_CONFIG, merge, clone };
