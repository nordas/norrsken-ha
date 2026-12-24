/* Norrsken core: helpers, api, keys, router. Plain ES2017 for older TV browsers. */
(function () {
  'use strict';
  var NS = window.NS = window.NS || {};

  /* ---------------------------------------------------------------- dom */
  NS.h = function (tag, attrs, kids) {
    var el = document.createElement(tag);
    if (attrs) {
      for (var k in attrs) {
        if (!Object.prototype.hasOwnProperty.call(attrs, k)) continue;
        var v = attrs[k];
        if (v === null || v === undefined || v === false) continue;
        if (k === 'class') el.className = v;
        else if (k === 'text') el.textContent = v;
        else if (k === 'html') el.innerHTML = v;
        else if (k === 'style') el.style.cssText = v;
        else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
        else el.setAttribute(k, v === true ? '' : v);
      }
    }
    if (kids) {
      if (!Array.isArray(kids)) kids = [kids];
      for (var i = 0; i < kids.length; i++) {
        var c = kids[i];
        if (c === null || c === undefined || c === false) continue;
        el.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
      }
    }
    return el;
  };
  NS.esc = function (s) {
    return String(s === undefined || s === null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };
  NS.img = function (src, cls, onerr) {
    var im = document.createElement('img');
    if (cls) im.className = cls;
    im.decoding = 'async';
    im.alt = '';
    im.onerror = function () { im.remove(); if (onerr) onerr(); };
    if (src) im.src = src; else setTimeout(function () { im.onerror(); }, 0);
    return im;
  };

  /* ---------------------------------------------------------------- icons */
  var P = {
    search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/>',
    home: '<path d="M3.5 10.5L12 3.5l8.5 7V20a.5.5 0 0 1-.5.5h-5.5v-6h-5v6H4a.5.5 0 0 1-.5-.5z"/>',
    live: '<rect x="2.5" y="6" width="19" height="13" rx="2.5"/><path d="M8 2.5l4 3.5 4-3.5"/>',
    film: '<rect x="3" y="3.5" width="18" height="17" rx="2"/><path d="M7.5 3.5v17M16.5 3.5v17M3 8h4.5M3 12h4.5M3 16h4.5M16.5 8H21M16.5 12H21M16.5 16H21"/>',
    series: '<rect x="3" y="7.5" width="18" height="13" rx="2"/><path d="M6 4.5h12M8.5 1.5h7"/>',
    list: '<path d="M6.5 3.5h11v17.5l-5.5-4-5.5 4z"/>',
    settings: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2.2"/><circle cx="9" cy="17" r="2.2"/>',
    play: '<path d="M7 4.5v15l12.5-7.5z"/>',
    pause: '<path d="M7 4.5h3.5v15H7zM13.5 4.5H17v15h-3.5z"/>',
    mute: '<path d="M4 9.5v5h3.6L12.5 19V5L7.6 9.5H4z"/><path d="M20.6 9.4l-1.2-1.2-2 2-2-2-1.2 1.2 2 2-2 2 1.2 1.2 2-2 2 2 1.2-1.2-2-2z"/>',
    audio: '<path d="M4 9.5v5h3.6L12.5 19V5L7.6 9.5H4z"/><path d="M15.5 8.6a5 5 0 0 1 0 6.8l-1.1-1.2a3.4 3.4 0 0 0 0-4.4zM18.3 6a8.6 8.6 0 0 1 0 12l-1.1-1.2a7 7 0 0 0 0-9.6z"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    restart: '<path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3M4.5 4v4h4"/>',
    star: '<path d="M12 3.5l2.6 5.6 6 .7-4.5 4.1 1.2 6-5.3-3-5.3 3 1.2-6-4.5-4.1 6-.7z"/>',
    sub: '<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M7 13h4M13 13h4M7 16h7"/>',
    next: '<path d="M4.5 5v14l10.5-7zM16.5 5h3v14h-3z"/>',
    back: '<path d="M15 5l-7 7 7 7"/>',
    down: '<path d="M6 9.5l6 6 6-6"/>',
    left: '<path d="M14.5 6l-6 6 6 6"/>',
    right: '<path d="M9.5 6l6 6-6 6"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.5"/>',
    pen: '<path d="M4 20l1-4.5L16.5 4a2 2 0 0 1 2.8 0l.7.7a2 2 0 0 1 0 2.8L8.5 19z"/><path d="M14.5 6l3.5 3.5"/>',
    smile: '<circle cx="12" cy="12" r="9"/><path d="M8.5 14.5c1 1.4 2.2 2 3.5 2s2.5-.6 3.5-2M9 9.6v.4M15 9.6v.4"/>',
    user: '<circle cx="12" cy="8" r="4"/><path d="M4 20.5c1.5-4 4.5-6 8-6s6.5 2 8 6"/>',
    refresh: '<path d="M20 12a8 8 0 1 1-2.4-5.7M20 4v4.5h-4.5"/>',
    phone: '<rect x="7" y="2.5" width="10" height="19" rx="2"/><path d="M11 18.5h2"/>',
    power: '<path d="M12 3v8M6.3 6.5a8 8 0 1 0 11.4 0"/>',
    del: '<path d="M9 5h11v14H9l-6-7z"/><path d="M12.5 9.5l5 5M17.5 9.5l-5 5"/>',
    space: '<path d="M4 10v4h16v-4"/>',
    episodes: '<path d="M4 6h16M4 12h16M4 18h10"/>',
    guide: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M9 9v11M15 9v11"/>',
    chans: '<rect x="3" y="5" width="18" height="12" rx="2"/><path d="M8 21h8M9 2l3 3 3-3"/>',
    rw: '<path d="M11 6l-6 6 6 6M19 6l-6 6 6 6"/>',
    ff: '<path d="M13 6l6 6-6 6M5 6l6 6-6 6"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    fs: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
    up: '<path d="M6 14.5l6-6 6 6"/>',
    cast: '<path d="M3 8V6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-5"/><path d="M3 12a8 8 0 0 1 8 8M3 16a4 4 0 0 1 4 4M3 19.8v.2"/>',
    airplay: '<path d="M5 17H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-1"/><path d="M12 15l5 6H7z"/>',
    thumb: '<path d="M7 11v9H4v-9z"/><path d="M7 11l4-8a2 2 0 0 1 2 2v4h5.5a2 2 0 0 1 2 2.3l-1.2 7A2 2 0 0 1 17.3 20H7"/>',
    thumbdown: '<path d="M7 13V4H4v9z"/><path d="M7 13l4 8a2 2 0 0 0 2-2v-4h5.5a2 2 0 0 0 2-2.3l-1.2-7A2 2 0 0 0 17.3 4H7"/>',
    bell: '<path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z"/><path d="M10 20.5a2 2 0 0 0 4 0"/>',
    belloff: '<path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z"/><path d="M10 20.5a2 2 0 0 0 4 0"/><path d="M4 4l16 16"/>',
    lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
    archive: '<path d="M4 12a8 8 0 1 0 2.4-5.7"/><path d="M4 4v4h4"/><path d="M12 8v4l3 2"/>',
        more: '<circle cx="5" cy="12" r="1.6" fill="currentColor"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/><circle cx="19" cy="12" r="1.6" fill="currentColor"/>',
    download: '<circle cx="12" cy="12" r="9"/><path d="M12 7.5v7M8.8 11.8l3.2 3.2 3.2-3.2"/>',
    trash: '<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 13h9l1-13M10 11v6M14 11v6"/>',
    save: '<path d="M12 4v11M7.5 10.5L12 15l4.5-4.5M5 19.5h14"/>',
    link: '<path d="M14 4h6v6M20 4l-9 9"/><path d="M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4"/>',
    aurora: '<path d="M3 17c3-8 6-11 9-11s6 3 9 11" stroke-width="2.4"/><path d="M6 19c2-5 4-7 6-7s4 2 6 7" stroke-width="1.6"/>'
  };
  var FILLED = { play: 1, pause: 1, next: 1, star: 1 };
  NS.icon = function (name, extra) {
    var s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('viewBox', '0 0 24 24');
    s.setAttribute('class', 'i' + (FILLED[name] ? ' fill' : '') + (extra ? ' ' + extra : ''));
    s.innerHTML = P[name] || '';
    return s;
  };

  /* ---------------------------------------------------------------- formatting */
  function pad(n) { return n < 10 ? '0' + n : '' + n; }
  NS.fmtTime = function (sec) {
    sec = Math.max(0, Math.floor(sec || 0));
    var h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    return h ? h + ':' + pad(m) + ':' + pad(s) : m + ':' + pad(s);
  };
  NS.fmtClock = function (ms) { var d = new Date(ms); return pad(d.getHours()) + ':' + pad(d.getMinutes()); };
  NS.fmtDur = function (sec) {
    var m = Math.max(1, Math.round((sec || 0) / 60));
    if (m < 60) return m + ' min';
    return Math.floor(m / 60) + ' h ' + (m % 60 ? (m % 60) + ' min' : '');
  };
  NS.left = function (pos, dur) {
    var m = Math.max(1, Math.round((dur - pos) / 60));
    return m >= 60 ? Math.floor(m / 60) + ' h ' + (m % 60) + ' min kvar' : m + ' min kvar';
  };
  NS.epCode = function (it) { return 'S' + (it.se || 1) + ':A' + (it.ep || 1); };
  NS.hue = function (str) {
    var h = 0, s = String(str || '');
    for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
    return Math.abs(h) % 360;
  };
  NS.fallbackBg = function (str) {
    var h = NS.hue(str);
    return 'linear-gradient(150deg, hsl(' + h + ',42%,30%) 0%, hsl(' + ((h + 50) % 360) + ',48%,14%) 100%)';
  };
  NS.debounce = function (fn, ms) {
    var t;
    return function () { var a = arguments, self = this; clearTimeout(t); t = setTimeout(function () { fn.apply(self, a); }, ms); };
  };
  NS.store = {
    get: function (k, d) { try { var v = localStorage.getItem('nsk.' + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
    set: function (k, v) { try { localStorage.setItem('nsk.' + k, JSON.stringify(v)); } catch (e) { /* storage unavailable */ } }
  };

  /* ---------------------------------------------------------------- api */
  function req(method, path, body, timeout) {
    if (NS.mock) return NS.mock(method, path, body);
    return new Promise(function (resolve, reject) {
      var ctl = window.AbortController ? new AbortController() : null;
      var t = setTimeout(function () { if (ctl) ctl.abort(); reject(new Error('Servern svarar inte')); }, timeout || 20000);
      fetch(path, {
        method: method, cache: 'no-store', signal: ctl ? ctl.signal : undefined,
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined
      }).then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (j) {
          clearTimeout(t);
          if (!r.ok) { var e = new Error(j.error || ('Fel ' + r.status)); e.status = r.status; e.data = j; reject(e); } else resolve(j);
        });
      }).catch(function (e) { clearTimeout(t); reject(e.name === 'AbortError' ? new Error('Servern svarar inte') : e); });
    });
  }
  // this page's own name, new each time: the server tells two devices on the same channel apart by it
  NS.streamN = 0;
  NS.dev = (Math.random().toString(36) + Math.random().toString(36)).replace(/[^a-z0-9]/g, '').slice(0, 16);
  function q(path) {
    var id = NS.profile ? NS.profile.id : '';
    var pt = id ? NS.store.get('pt.' + id, '') : '';
    return path + (path.indexOf('?') < 0 ? '?' : '&') + 'profile=' + encodeURIComponent(id) + (pt ? '&pt=' + pt : '') + '&dev=' + NS.dev;
  }
  /** The profile (and PIN token) as a query string, for POSTs that start playback. */
  NS.pq = function () { return q(''); };
  /** The N of the start animation: the same shape and the same northern-lights colours. */
  var nN = 0;
  NS.nMark = function () {
    var id = 'nG' + (++nN);
    return NS.h('span', { class: 'n-aurora', 'aria-hidden': 'true', html: '<svg viewBox="4 2 92 116"><defs><linearGradient id="' + id + '" x1="0" y1="1" x2="1" y2="0"><stop offset="0" stop-color="#4ff0b4"/><stop offset=".55" stop-color="#5fd0ff"/><stop offset="1" stop-color="#8f7bff"/></linearGradient></defs><path d="M16 106V14L84 106V14" fill="none" stroke="url(#' + id + ')" stroke-width="19" stroke-linecap="round" stroke-linejoin="round"/></svg>' });
  };
  NS.api = {
    get: function (p, t) { return req('GET', q(p), null, t); },
    post: function (p, b, t) { return req('POST', p, b, t); },
    status: function () { return req('GET', 'api/status'); },
    page: function (p) { return NS.api.get('api/page/' + p); },
    list: function (type, cat, offset, limit) { return NS.api.get('api/list?type=' + type + '&cat=' + encodeURIComponent(cat) + '&offset=' + (offset || 0) + '&limit=' + (limit || 40)); },
    info: function (type, id) { return NS.api.get('api/info/' + type + '/' + encodeURIComponent(id)); },
    item: function (type, id) { return NS.api.get('api/item/' + type + '/' + encodeURIComponent(id)); },
    search: function (s) { return NS.api.get('api/search?q=' + encodeURIComponent(s)); },
    cats: function (type) { return NS.api.get('api/cats/' + type); },
    stream: function (type, id, ext, pv, n) { return NS.api.get('api/stream/' + type + '/' + encodeURIComponent(id) + '?caps=' + NS.caps + (ext ? '&ext=' + ext : '') + (pv ? '&pv=1' : '') + (n ? '&n=' + n : ''), 20000); },
    probe: function (t) { return req('GET', 'api/probe?t=' + t, null, 30000); },
    guide: function (id, h, back) { return NS.api.get('api/epg/channel/' + encodeURIComponent(id) + '?hours=' + (h || 6) + (back ? '&back=' + back : '')); },
    state: function () { return req('GET', 'api/state/' + NS.profile.id); },
    myList: function (item, on) { return req('POST', 'api/state/' + NS.profile.id + '/mylist', { item: item, on: on }); },
    progress: function (item, pos, dur) { return req('POST', 'api/state/' + NS.profile.id + '/progress', { item: item, pos: pos, dur: dur }); },
    recent: function (item) { return req('POST', 'api/state/' + NS.profile.id + '/recent', { item: item }); }
  };

  /** The address other devices on the network use (not the Home Assistant ingress address). */
  NS.lanUrl = function () {
    var u = NS.status && NS.status.urls && NS.status.urls[0];
    if (u && !/\/\/(172\.(1[6-9]|2\d|3[01])|127\.)/.test(u)) return u.replace(/\/$/, '');
    return location.origin;
  };

  /** Codecs this TV/browser can decode; the server converts anything else when remuxing. */
  NS.caps = (function () {
    var out = [];
    try {
      var v = document.createElement('video');
      var ms = window.MediaSource;
      var ok = function (t) { return !!(v.canPlayType(t) || (ms && ms.isTypeSupported && ms.isTypeSupported(t))); };
      if (ok('audio/mp4; codecs="ac-3"')) out.push('ac3');
      if (ok('audio/mp4; codecs="ec-3"')) out.push('eac3');
      if (ok('audio/mp4; codecs="opus"')) out.push('opus');
      // HEVC (4K): many browsers answer "no" but decode it fine (patched Macs, some TVs). So it is tried untouched
      // first; only if that really fails is it remembered on this device and converted instead.
      var hevcSays = ok('video/mp4; codecs="hvc1.1.6.L120.90"') || ok('video/mp4; codecs="hev1.1.6.L120.90"') || ok('video/mp4; codecs="hvc1.1.6.L150.B0"') || ok('video/mp4; codecs="hvc1"');
      var hevcBad = false;
      try { hevcBad = localStorage.getItem('nsk.hevcBad') === 'true'; } catch (e) { /* ignore */ }
      if (hevcSays || !hevcBad) { out.push('hevc'); out.push('hevc10'); }
      if (ok('audio/mp4; codecs="flac"')) out.push('flac');
      if (ok('video/mp4; codecs="vp09.00.10.08"')) out.push('vp9');
      if (ok('video/mp4; codecs="av01.0.05M.08"')) out.push('av1');
    } catch (e) { /* assume basics */ }
    return out.join(',');
  })();
  /**
   * iPhone/iPad, live TV: Safari's own HLS player instead of hls.js (films: see Player.iosOwn). AirPlay to a TV (other than an Apple TV) only works when
   * the video already plays a plain address the TV can fetch: switching away from hls.js once AirPlay is on ends the
   * AirPlay session on those TVs. "hls.js" can still be chosen in the player settings.
   */
  NS.iosNative = function (v) {
    var ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    if (!ios || NS.store.get('engine', '') === 'hlsjs') return false;
    try { return !!(v || document.createElement('video')).canPlayType('application/vnd.apple.mpegurl'); } catch (e) { return false; }
  };
  /*
   * Live channels that go through the server (its memory, nothing recorded) instead of straight from the provider:
   * the Viaplay and V Sport channels from the start (they send in bursts and stall), and any channel that stalled
   * twice in a few minutes (remembered on this screen). "Direkt från leverantören" in the player settings turns it off.
   */
  var STEADY_RE = /viaplay|viapaly|viasat|(^|[\s\]])v ?sport|(^|[\s\]])v film/i;
  NS.steadyLive = function (it) {
    if (!it) return false;
    if (NS.store.get('steadyIds', []).indexOf(String(it.id)) >= 0) return true;
    if (NS.store.get('steadyOff', false)) return false;
    // Safari on a Mac stalled about once a minute playing channels straight from the provider (the log): every
    // channel through the server there, as on iPhone and iPad
    var ua = navigator.userAgent;
    if (/Macintosh/.test(ua) && /Safari/.test(ua) && !/Chrome|Chromium|Edg\//.test(ua)) return true;
    return STEADY_RE.test(String(it.n || ''));
  };
  NS.steadyLearn = function (it) {
    var ids = NS.store.get('steadyIds', []).filter(function (x) { return x !== String(it.id); });
    ids.unshift(String(it.id));
    NS.store.set('steadyIds', ids.slice(0, 200));
  };
  NS.remuxUrl = function (base, at, a, safe) { return base + '&ss=' + Math.floor(at || 0) + '&a=' + (a || 0) + '&caps=' + (safe ? '' : NS.caps) + (safe ? '&safe=1' : ''); };

  /* ---------------------------------------------------------------- direct playback */
  /** Kinds of direct (TV → provider) playback that failed this session; those go via the server instead. */
  NS.directBad = {};
  NS.usableSources = function (list) {
    var probe = document.createElement('video');
    var out = list.filter(function (s) {
      if (s.direct && NS.directBad[s.kind]) return false;
      if (s.needs && !probe.canPlayType(s.needs)) return false;
      return true;
    });
    // iPhone, iPad and Safari never play these files as they are: trying one last would only hide why the conversion failed
    if (NS.iosNative() && out.some(function (s) { return s.kind === 'remux'; })) out = out.filter(function (s) { return s.kind !== 'file' || !/\.(mkv|avi|wmv|flv)(\?|$)/i.test(s.url); });
    return out.length ? out : list;
  };

  /* ---------------------------------------------------------------- profile state cache */
  NS.state = { myList: {}, progress: {}, dirty: false };
  NS.loadState = function () {
    var who = NS.profile && NS.profile.id;
    return NS.api.state().then(function (s) {
      if ((NS.profile && NS.profile.id) !== who) return; // a slow answer for the profile before
      NS.state.myList = {};
      (s.myList || []).forEach(function (k) { NS.state.myList[k] = true; });
      NS.state.progress = s.progress || {};
      NS.state.seen = s.seen || {};
      NS.state.reminders = s.reminders || [];
      NS.state.likes = s.likes || {};
      NS.state.prefs = s.prefs || {};
    }).catch(function () { /* offline */ });
  };
  /** A played-back programme from a channel's archive, played like a film with its own timeline. */
  NS.catchupItem = function (ch, prog, list) {
    return { t: 'catchup', id: ch.id, k: 'cu:' + ch.id, n: prog.t, sn: ch.n, img: ch.img, ch: ch, chList: list || [ch],
      cu: { start: Math.floor(prog.s / 1000), dur: Math.ceil((prog.e - prog.s) / 60000) }, dur: Math.round((prog.e - prog.s) / 1000) };
  };
  NS.inList = function (k) { return !!NS.state.myList[k]; };
  NS.toggleList = function (item) {
    var on = !NS.inList(item.k);
    if (on) NS.state.myList[item.k] = true; else delete NS.state.myList[item.k];
    NS.state.dirty = true;
    var live = item.t === 'live';
    NS.toast(on ? (live ? 'Tillagd i favoriter' : 'Tillagd i Min lista') : (live ? 'Borttagen från favoriter' : 'Borttagen från Min lista'), on ? 'check' : 'list');
    return NS.api.myList(item, on).then(function () { return on; });
  };

  /* ---------------------------------------------------------------- EPG cache */
  var epg = {};
  var epgWaiting = {};
  var epgQueue = [];
  var epgTimer = null;
  NS.epgFor = function (id) {
    var e = epg[id];
    if (!e) return null;
    var now = Date.now();
    if (e.data && e.data.now && e.data.now.e <= now && e.data.next && e.data.next.s <= now) {
      return { now: e.data.next, next: null };
    }
    return e.data;
  };
  /** Queue now/next lookups; listeners get a 'nsk-epg' event with the ids that arrived. */
  NS.needEpg = function (ids) {
    var now = Date.now();
    ids.forEach(function (id) {
      var e = epg[id];
      var stale = !e || now - e.at > 120000 || (e.data && e.data.now && e.data.now.e < now);
      if (stale && !epgWaiting[id]) { epgWaiting[id] = true; epgQueue.push(id); }
    });
    if (!epgTimer && epgQueue.length) epgTimer = setTimeout(flushEpg, 60);
  };
  function flushEpg() {
    epgTimer = null;
    var ids = epgQueue.splice(0, 60);
    if (!ids.length) return;
    NS.api.get('api/epg/now?ids=' + ids.join(','), 15000).then(function (res) {
      var now = Date.now();
      ids.forEach(function (id) { epg[id] = { at: now, data: res[id] || null }; delete epgWaiting[id]; });
      var ev;
      try { ev = new CustomEvent('nsk-epg', { detail: ids }); } catch (e) { ev = document.createEvent('CustomEvent'); ev.initCustomEvent('nsk-epg', false, false, ids); }
      document.dispatchEvent(ev);
    }).catch(function () { ids.forEach(function (id) { delete epgWaiting[id]; }); });
    if (epgQueue.length) epgTimer = setTimeout(flushEpg, 60);
  }

  /* ---------------------------------------------------------------- keys */
  NS.keyAction = function (e) {
    var k = e.keyCode, key = e.key;
    switch (k) {
      case 37: return 'left';
      case 38: return 'up';
      case 39: return 'right';
      case 40: return 'down';
      case 13: return 'ok';
      case 8: case 461: case 10009: case 27: return 'back';
      case 415: return 'play';
      case 19: return 'pause';
      case 179: case 32: return 'playpause';
      case 413: return 'stop';
      case 417: return 'ff';
      case 412: return 'rw';
      case 33: case 427: return 'chup';
      case 34: case 428: return 'chdn';
      case 403: case 93: return 'red';
      case 404: return 'green';
      case 405: return 'yellow';
      case 406: return 'blue';
      case 457: return 'info';
    }
    if (k >= 48 && k <= 57) return 'num' + (k - 48);
    if (k >= 96 && k <= 105) return 'num' + (k - 96);
    switch (key) {
      case 'MediaPlayPause': return 'playpause';
      case 'MediaPlay': return 'play';
      case 'MediaPause': return 'pause';
      case 'MediaStop': return 'stop';
      case 'MediaFastForward': case 'MediaTrackNext': return 'ff';
      case 'MediaRewind': case 'MediaTrackPrevious': return 'rw';
      case 'GoBack': case 'BrowserBack': return 'back';
    }
    if (key && key.length === 1 && /[a-zåäöéü]/i.test(key)) return 'char:' + key.toLowerCase();
    if (key && key.length === 1 && /[\-:&']/.test(key)) return 'char:' + key;
    return null;
  };

  var lastKey = 0;
  function dispatch(a, e) {
    if (NS.dialog && NS.dialog.onKey(a, e)) return;
    var top = NS.router.top();
    if (top && top.onKey) top.onKey(a, e);
  }
  /* Holding OK opens the options menu (like a long press on the phone). Only once we know this device sends
     key-up events; until then OK reacts on key-down as before. */
  var sawOkUp = false, okTimer = null, okLong = false;
  document.addEventListener('keydown', function (e) {
    var a = NS.keyAction(e);
    if (!a) return;
    var tgt = e.target;
    if (tgt && (tgt.tagName === 'INPUT' || tgt.tagName === 'TEXTAREA')) return;
    e.preventDefault();
    var now = Date.now();
    if (a === 'ok' && sawOkUp && !NS.touch) {
      if (e.repeat || okTimer) return;
      okLong = false;
      okTimer = setTimeout(function () {
        okTimer = null; okLong = true;
        var top = NS.router.top();
        // in the player and in dialogs a long press is just OK
        dispatch(NS.dialog || (top && top.video) ? 'ok' : 'red', e);
      }, 600);
      return;
    }
    if (e.repeat && now - lastKey < 70) return; // keep held arrows smooth on slow TVs
    lastKey = now;
    dispatch(a, e);
  }, true);
  document.addEventListener('keyup', function (e) {
    if (NS.keyAction(e) !== 'ok') return;
    var first = !sawOkUp;
    sawOkUp = true;
    if (first) return;
    if (okTimer) { clearTimeout(okTimer); okTimer = null; if (!okLong) dispatch('ok', e); }
    okLong = false;
  }, true);

  /*
   * The mouse wheel / trackpad on a computer (the iMac): moves through the menus as the arrow keys do – up and down
   * between rows, sideways along a row. Not in the player (it has its own) and not on phones (they scroll natively).
   */
  var wheelAt = 0, wheelY = 0, wheelX = 0;
  document.addEventListener('wheel', function (e) {
    if (NS.touch) return;
    var top = NS.router.top();
    if (!top || top.video) return;
    var t = e.target;
    if (t && t.closest && t.closest('textarea, select, .scrollable')) return; // a list that scrolls by itself
    e.preventDefault();
    wheelY += e.deltaY; wheelX += e.deltaX;
    var now = Date.now();
    if (now - wheelAt < 130) return; // one step per notch, not a flood from a trackpad
    var a = null;
    if (Math.abs(wheelX) > 30 && Math.abs(wheelX) > Math.abs(wheelY)) a = wheelX > 0 ? 'right' : 'left';
    else if (Math.abs(wheelY) > 30) a = wheelY > 0 ? 'down' : 'up';
    if (!a) return;
    wheelAt = now; wheelY = 0; wheelX = 0;
    dispatch(a, e);
  }, { passive: false });

  /* ---------------------------------------------------------------- router */
  NS.router = {
    stack: [],
    root: null,
    top: function () { return this.stack[this.stack.length - 1]; },
    push: function (s) {
      var t = this.top();
      if (t) { if (t.deactivate) t.deactivate(); t.el.classList.add('hidden'); }
      this.stack.push(s);
      this.root.appendChild(s.el);
      if (s.activate) s.activate(true);
    },
    pop: function () {
      var s = this.stack.pop();
      if (s) { if (s.destroy) s.destroy(); s.el.remove(); }
      var t = this.top();
      if (t) { t.el.classList.remove('hidden'); if (t.activate) t.activate(false); }
    },
    replace: function (s) {
      var old = this.stack.pop();
      if (old) { if (old.destroy) old.destroy(); old.el.remove(); }
      this.push(s);
    },
    reset: function (s) {
      while (this.stack.length) { var x = this.stack.pop(); if (x.destroy) x.destroy(); x.el.remove(); }
      this.push(s);
    }
  };

  /* ---------------------------------------------------------------- toast & dialog */
  var toastEl, toastT;
  NS.toast = function (msg, icon) {
    if (!toastEl) { toastEl = NS.h('div', { class: 'toast' }); document.getElementById('app').appendChild(toastEl); }
    toastEl.innerHTML = '';
    if (icon) toastEl.appendChild(NS.icon(icon));
    toastEl.appendChild(document.createTextNode(msg));
    toastEl.classList.add('on');
    clearTimeout(toastT);
    toastT = setTimeout(function () { toastEl.classList.remove('on'); }, 2600);
  };

  /** Modal with buttons. opts: { title, text, buttons: [{label, icon, value}], focus, cancel } → Promise(value) */
  /** Same "watched" rule as the server: films with long end credits count as seen. */
  NS.isDone = function (pos, dur, t) {
    if (!(dur > 0)) return false;
    var credits = t === 'episode' ? 120 : dur > 3600 ? 420 : 180;
    return pos / dur >= 0.92 || (dur - pos <= credits && pos / dur > 0.6);
  };
  /** Per-profile key for settings remembered on this device. */
  NS.pkey = function (k) { return k + '.' + (NS.profile ? NS.profile.id : ''); };

  /* ---------------------------------------------------------------- languages & per-profile choices */
  var LANG = [
    ['sv', 'Svenska', /^(sv|swe|sve|svenska|swedish)\b/i], ['en', 'Engelska', /^(en|eng|engelska|english)\b/i],
    ['no', 'Norska', /^(no|nor|nob|nno|norska|norwegian|norsk)\b/i], ['da', 'Danska', /^(da|dan|danska|danish|dansk)\b/i],
    ['fi', 'Finska', /^(fi|fin|finska|finnish|suomi)\b/i], ['de', 'Tyska', /^(de|ger|deu|tyska|german|deutsch)\b/i],
    ['fr', 'Franska', /^(fr|fre|fra|franska|french)\b/i], ['es', 'Spanska', /^(es|spa|spanska|spanish)\b/i],
    ['it', 'Italienska', /^(it|ita|italienska|italian)\b/i], ['ja', 'Japanska', /^(ja|jpn|japanska|japanese)\b/i]
  ];
  /** 'swe', 'sv-SE', 'Svenska', 'Swedish' → 'sv' (unknown → lower-case text). */
  NS.langCode = function (s) {
    s = String(s || '').trim();
    if (!s) return '';
    for (var i = 0; i < LANG.length; i++) if (LANG[i][2].test(s)) return LANG[i][0];
    return s.toLowerCase().split(/[-_\s]/)[0];
  };
  NS.langName = function (c) { for (var i = 0; i < LANG.length; i++) if (LANG[i][0] === c) return LANG[i][1]; return c ? c.toUpperCase() : ''; };
  /**
   * The profile's choices, kept on the server so they follow the profile to every screen:
   * sub = subtitle language ('' = off; Swedish unless the profile chose something else), audio = sound language, team = favourite team.
   */
  NS.pref = function (k) {
    var p = NS.state.prefs || {};
    if (k === 'sub') return p.sub === undefined || p.sub === null ? 'sv' : p.sub;
    return p[k] === undefined ? (k === 'team' ? 'lulea' : '') : p[k];
  };
  /** The profile's favourite teams (ids): several; an older profile has one. */
  NS.prefTeams = function () {
    var p = NS.state.prefs || {};
    if (Array.isArray(p.teams)) return p.teams.slice();
    var t = NS.pref('team');
    return t && t !== 'none' ? [t] : [];
  };
  NS.teamNames = function () {
    var n = NS.prefTeams().map(NS.teamName);
    return !n.length ? 'Inga' : n.length <= 2 ? n.join(', ') : n[0] + ' + ' + (n.length - 1) + ' till';
  };
  /* favourite team and subtitle language: shared pickers for the TV settings and the phone's "Jag" page */
  NS.teams = [];
  NS.loadTeams = function () {
    if (NS.teams.length) return Promise.resolve(NS.teams);
    return NS.api.get('api/sport').then(function (r) { NS.teams = r.teams || []; return NS.teams; }).catch(function () { return []; });
  };
  NS.teamName = function (id) {
    if (id === 'none') return 'Inget';
    var t = NS.teams.find(function (x) { return x.id === id; });
    return t ? t.name : id === 'lulea' ? 'Luleå Hockey' : id;
  };
  /**
   * Favourite teams: pick as many as you like. The list stays open (a tick on the chosen ones) until "Klar".
   * Resolves true when the choice changed.
   */
  NS.pickTeam = function () {
    var before = NS.prefTeams().join(',');
    return NS.loadTeams().then(function (teams) {
      var sel = NS.prefTeams();
      var groups = [];
      teams.forEach(function (t) { if (groups.indexOf(t.group) < 0) groups.push(t.group); });
      var count = function (g) { return teams.filter(function (t) { return t.group === g && sel.indexOf(t.id) >= 0; }).length; };
      // first the leagues (and what is chosen, a press removes it), then the teams of one league
      var top = function (focus) {
        var items = [{ label: 'Klar' + (sel.length ? ' – ' + sel.length + (sel.length === 1 ? ' vald' : ' valda') : ''), value: '__done', icon: 'check', on: !focus }];
        if (sel.length) items.push({ label: 'Dina lag', head: true });
        sel.forEach(function (id) { items.push({ label: NS.teamName(id), value: 'x:' + id, icon: 'x', on: focus === 'x:' + id }); });
        items.push({ label: 'Lägg till lag', head: true });
        groups.forEach(function (g) { var n = count(g); items.push({ label: g + (n ? '  ·  ' + n + (n === 1 ? ' vald' : ' valda') : ''), value: 'g:' + g, icon: 'right', on: focus === 'g:' + g }); });
        return NS.menu('Favoritlag', items, 'Välj ett eller flera. Lagens alla matcher visas på startsidan – liga, cuper och Europa.').then(function (v) {
          if (v === undefined) return 'cancel'; // "Avbryt": nothing is changed
          if (v === '__done') return;
          if (v.indexOf('x:') === 0) { sel.splice(sel.indexOf(v.slice(2)), 1); return top(); }
          return league(v.slice(2));
        });
      };
      var league = function (g, last) {
        var items = [{ label: 'Tillbaka', value: '__back', icon: 'left', on: !last }];
        teams.filter(function (t) { return t.group === g; }).forEach(function (t) {
          var on = sel.indexOf(t.id) >= 0;
          items.push({ label: t.name, value: t.id, icon: 'check', on: t.id === last, sel: on });
        });
        return NS.menu(g, items, 'Tryck på ett lag för att välja eller ta bort det.').then(function (v) {
          if (v === undefined || v === '__back') return top('g:' + g);
          var i = sel.indexOf(v);
          if (i >= 0) sel.splice(i, 1); else if (sel.length < 12) sel.push(v); else NS.toast('Högst 12 lag', 'info');
          return league(g, v);
        });
      };
      return top().then(function (how) {
        if (how === 'cancel' || sel.join(',') === before) return false;
        NS.state.prefs = NS.state.prefs || {};
        NS.state.prefs.team = sel[0] || 'none';
        return NS.setPref('teams', sel).then(function () { NS.toast(sel.length ? 'Favoritlag: ' + NS.teamNames() : 'Inga favoritlag', 'check'); return true; });
      });
    });
  };
  /** A team's round badge: the club's abbreviation in its colours, or the user's own crest picture. */
  /** A flag as the emoji the system draws ("BA" → 🇧🇦; "GB-ENG" → England's), or '' when there is none. */
  NS.flagEmoji = function (code) {
    var c = String(code || '').toUpperCase();
    if (/^GB-[A-Z]{3}$/.test(c)) return String.fromCodePoint(0x1F3F4) + c.replace('-', '').toLowerCase().split('').map(function (x) { return String.fromCodePoint(0xE0000 + x.charCodeAt(0)); }).join('') + String.fromCodePoint(0xE007F);
    if (!/^[A-Z]{2}$/.test(c)) return '';
    return String.fromCodePoint(0x1F1E6 + c.charCodeAt(0) - 65, 0x1F1E6 + c.charCodeAt(1) - 65);
  };
  /** Can this screen draw this emoji? (A TV without a colour emoji font draws a box or two letters instead.) */
  NS.canDraw = function (e) {
    try {
      var c = document.createElement('canvas'); c.width = c.height = 16;
      var x = c.getContext('2d'); x.font = '14px sans-serif'; x.textBaseline = 'top'; x.fillText(e, 0, 0);
      var d = x.getImageData(0, 0, 16, 16).data, colour = 0;
      for (var i = 0; i < d.length; i += 4) if (d[i + 3] > 0 && (Math.abs(d[i] - d[i + 1]) > 30 || Math.abs(d[i + 1] - d[i + 2]) > 30)) colour++;
      return colour > 4;
    } catch (err) { return false; }
  };
  var once = function (e) { var v; return function () { return v === undefined ? (v = NS.canDraw(e)) : v; }; };
  NS.canFlags = once(String.fromCodePoint(0x1F1F8, 0x1F1EA));
  NS.canEmoji = once(String.fromCodePoint(0x1F98A));
  NS.teamBadge = function (t, cls) {
    var c1 = (t.col && t.col[0]) || '#444', c2 = (t.col && t.col[1]) || '#fff';
    var ini = t.ab || String(t.n || '').slice(0, 3).toUpperCase();
    // no crest uploaded: a badge in the club's colours, lit from above like enamel, a thin ring in its second colour
    var st = 'background:linear-gradient(160deg,rgba(255,255,255,.28),rgba(255,255,255,0) 52%,rgba(0,0,0,.18)),' + c1 + ';box-shadow:inset 0 0 0 .1em ' + c2 + ',inset 0 0 0 .16em rgba(0,0,0,.25),0 .12em .4em rgba(0,0,0,.45);text-shadow:0 .04em .12em rgba(0,0,0,.45);letter-spacing:.02em'
    var plain = function () { return NS.h('span', { class: cls + (ini.length > 3 ? ' sm' : ''), style: st, text: ini }); };
    // a country without a crest of its own: its flag, round, filling the badge
    var flag = function () { var e = t.flag && NS.canFlags() ? NS.flagEmoji(t.flag) : ''; return e ? NS.h('span', { class: cls + ' flag', title: t.n || '' }, NS.h('span', { class: 'fl', text: e })) : plain(); };
    var b = t.img ? NS.h('span', { class: cls + ' img' }, NS.pic(t.img, '', function () { var r = flag(); b.className = r.className; b.innerHTML = r.innerHTML; b.style.cssText = r.style.cssText; }))
      : flag();
    return b;
  };
  NS.pickSubLang = function () {
    var cur = NS.pref('sub');
    var items = ['sv', 'en', 'no', 'da', 'fi'].map(function (c) { return { label: NS.langName(c), value: c, icon: c === cur ? 'check' : null, on: c === cur }; });
    items.push({ label: 'Av', value: '', icon: cur === '' ? 'check' : null, on: cur === '' });
    return NS.menu('Undertexter som förval', items, 'Väljs automatiskt när filmen eller serien har det språket.').then(function (v) {
      if (v === undefined || v === cur) return false;
      return NS.setPref('sub', v).then(function () { NS.toast('Undertexter: ' + (v ? NS.langName(v) : 'av'), 'sub'); return true; });
    });
  };
  /* streaming services (Netflix, Max, Disney+, Prime Video): what's on them, via the server */
  NS.svc = { enabled: false, info: {} };
  NS.loadServices = function () {
    return NS.api.get('api/services').then(function (r) { NS.svc = r; return r; }).catch(function () { return NS.svc; });
  };
  NS.svcName = function (k) { var i = NS.svc.info && NS.svc.info[k]; return i ? i.name : k; };
  NS.svcNames = function (list) {
    var n = (list || []).map(NS.svcName);
    return n.length <= 1 ? n.join('') : n.slice(0, -1).join(', ') + ' och ' + n[n.length - 1];
  };
  /** Small coloured service labels ("Netflix", "HBO Max") for cards and details. */
  NS.svcChips = function (list, cls) {
    return NS.h('div', { class: 'svc-chips' + (cls ? ' ' + cls : '') }, (list || []).map(function (k) {
      var i = (NS.svc.info && NS.svc.info[k]) || { name: k, color: '#555' };
      return NS.h('span', { class: 'svc svc-' + k, style: 'background:' + i.color, text: i.name });
    }));
  };
  /** "Idag 19:00", "Imorgon 16:00", "lör 14/11 13:30": when a match starts. */
  NS.matchWhen = function (s) {
    var d = new Date(s), n = new Date();
    var day0 = function (x) { return new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime(); };
    var diff = Math.round((day0(d) - day0(n)) / 86400e3);
    var day = diff <= 0 ? 'Idag' : diff === 1 ? 'Imorgon' : ['sön', 'mån', 'tis', 'ons', 'tors', 'fre', 'lör'][d.getDay()] + ' ' + d.getDate() + '/' + (d.getMonth() + 1);
    return day + ' ' + NS.fmtClock(s);
  };
  /** Identity of a favourite-team match as shown (a change means the billboard should be redrawn). */
  NS.sportKey = function (m) { return m && m.ch ? m.ch.id + '|' + m.s + '|' + m.state : ''; };
  NS.setPref = function (k, v) {
    NS.state.prefs = NS.state.prefs || {};
    if (NS.state.prefs[k] === v) return Promise.resolve();
    NS.state.prefs[k] = v;
    var b = {}; b[k] = v;
    return req('POST', 'api/state/' + NS.profile.id + '/prefs', b).catch(function () { /* offline: kept for this session */ });
  };

  NS.forget = function (item) {
    delete NS.state.progress[item.k];
    NS.state.dirty = true;
    return NS.api.post('api/state/' + NS.profile.id + '/forget', { k: item.k });
  };
  /** Of several versions of a title, the best this device can show (4K only when it decodes HEVC). */
  NS.bestVersion = function (vs) {
    if (!vs || !vs.length) return null;
    var hevc = String(NS.caps || '').indexOf('hevc') >= 0;
    // a phone shows nothing of 4K and the files are 3–4 times bigger (they stutter over the provider): 1080p first
    var phone = document.documentElement.classList.contains('m');
    for (var i = 0; i < vs.length; i++) if ((hevc && !phone) || vs[i].q !== '4K') return vs[i];
    return vs[0];
  };
  NS.versionLabel = function (v) { return (v.q || 'Standard') + (v.cat ? '  ·  ' + v.cat : ''); };
  /* ---------------------------------------------------------------- reminders for programmes that haven't started */
  NS.reminders = function () { return (NS.state.reminders || []).filter(function (r) { return r.s > Date.now() - 10 * 60e3; }); };
  function saveReminders(list) {
    NS.state.reminders = list;
    if (NS.profile) NS.api.post('api/state/' + NS.profile.id + '/reminders', { list: list }).catch(function () {});
  }
  NS.hasReminder = function (chId, s) { return NS.reminders().some(function (r) { return r.ch.id === chId && r.s === s; }); };
  NS.toggleReminder = function (ch, p) {
    var list = NS.reminders();
    var on = !list.some(function (r) { return r.ch.id === ch.id && r.s === p.s; });
    if (on) list.push({ ch: { t: 'live', id: ch.id, k: ch.k, n: ch.n, img: ch.img, num: ch.num, cat: ch.cat, arc: ch.arc }, s: p.s, t: p.t });
    else list = list.filter(function (r) { return !(r.ch.id === ch.id && r.s === p.s); });
    saveReminders(list);
    NS.toast(on ? 'Påminnelse ' + NS.fmtClock(p.s) + ': ' + p.t : 'Påminnelsen är borttagen', on ? 'check' : 'x');
    return on;
  };
  NS.checkReminders = function () {
    if (!NS.profile || NS.dialog) return;
    var now = Date.now();
    var list = NS.reminders();
    var due = list.filter(function (r) { return !r.done && r.s <= now + 60e3 && r.s > now - 5 * 60e3; })[0];
    if (!due) return;
    due.done = true;
    saveReminders(list);
    var top = NS.router.top();
    if (top && top.item && top.item.t === 'live' && top.item.id === due.ch.id) return;
    NS.confirm({ title: due.t, text: (due.s > now ? 'Börjar ' + NS.fmtClock(due.s) : 'Har börjat') + ' på ' + due.ch.n + '.', buttons: [{ label: 'Byt kanal', icon: 'play', value: 'go' }, { label: 'Inte nu', value: '' }], cancel: '' })
      .then(function (v) { if (v === 'go') { if (top && top.item && top.item.t === 'live' && top.tune) top.tune(due.ch); else NS.playItem(due.ch, { list: [due.ch] }); } });
  };
  /**
   * A favourite team's match is about to start: say so by itself, once per match and screen ("Titta" switches to it).
   * No reminder has to be set. During a film or another channel it is only a short notice, never a question.
   */
  var matchList = [], matchAt = 0;
  NS.checkMatches = function () {
    if (!NS.profile || !NS.prefTeams().length) return;
    var now = Date.now();
    if (now - matchAt > 10 * 60e3) {
      matchAt = now;
      NS.api.get('api/sport').then(function (r) { matchList = r.upcoming || []; }).catch(function () {});
    }
    if (NS.dialog) return;
    var seen = NS.store.get(NS.pkey('matchSeen'), {});
    var due = matchList.filter(function (m) { return m.s <= now + 2 * 60e3 && m.s > now - 10 * 60e3 && !seen[m.ch.id + '|' + m.s] && !NS.hasReminder(m.ch.id, m.s); })[0];
    if (!due) return;
    Object.keys(seen).forEach(function (k) { if (+k.split('|')[1] < now - 86400e3) delete seen[k]; });
    seen[due.ch.id + '|' + due.s] = 1;
    NS.store.set(NS.pkey('matchSeen'), seen);
    var top = NS.router.top();
    var playing = top && top.item && top.video;
    if (playing && top.item.t === 'live' && (due.chans || [due.ch]).some(function (c) { return c.id === top.item.id; })) return; // already there
    var text = (due.s > now ? 'Börjar ' + NS.fmtClock(due.s) : 'Har börjat') + ' på ' + (due.chName || due.ch.n);
    if (playing) { NS.toast(due.title + ' – ' + text.charAt(0).toLowerCase() + text.slice(1), 'live'); return; }
    NS.confirm({ title: due.title, text: [due.label, text].filter(Boolean).join(' · ') + '.', buttons: [{ label: 'Titta', icon: 'play', value: 'go' }, { label: 'Inte nu', value: '' }], cancel: '' })
      .then(function (v) { if (v === 'go') NS.playItem(due.ch, { list: due.chans || [due.ch], cat: due.ch.cat }); });
  };
  /** "I dag", "I går", "I morgon" or "lör 18 okt". */
  NS.dayLabel = function (t) {
    var d = new Date(t); d.setHours(0, 0, 0, 0);
    var n = new Date(); n.setHours(0, 0, 0, 0);
    var k = Math.round((d - n) / 86400e3);
    if (k === 0) return 'i dag';
    if (k === -1) return 'i går';
    if (k === 1) return 'i morgon';
    return d.toLocaleDateString('sv-SE', { weekday: 'short', day: 'numeric', month: 'short' });
  };
  /** Playback diagnostics into the add-on log (so buffering on a phone or TV can be seen from Home Assistant). */
  var diagN = 0, diagT = 0;
  NS.diag = function (msg) {
    var now = Date.now();
    if (now - diagT > 60000) { diagN = 0; diagT = now; }
    if (++diagN > 30) return;
    var dev = /iPhone|iPad/.test(navigator.userAgent) ? 'iPhone/iPad' : /Android/.test(navigator.userAgent) ? 'Android' : /Macintosh/.test(navigator.userAgent) ? (/Chrome/.test(navigator.userAgent) ? 'Mac Chrome' : 'Mac Safari') : /Titan|SmartTV|Web0S|Tizen|TV/i.test(navigator.userAgent) ? 'TV' : 'webbläsare';
    if (NS.bootVersion) dev += ' ' + NS.bootVersion; // which app version the device runs (it may be an old page)
    try { NS.api.post('api/diag', { d: dev, m: String(msg).slice(0, 300) }).catch(function () {}); } catch (e) { /* ignore */ }
  };
  /* ---------------------------------------------------------------- thumbs up/down (feeds "Föreslaget för dig") */
  NS.likeOf = function (k) { return (NS.state.likes || {})[k] || 0; };
  NS.rate = function (item) {
    var k = item.t === 'episode' && item.sid ? 's:' + item.sid : item.k;
    var cur = NS.likeOf(k);
    return NS.menu('Vad tycker du om ' + (item.t === 'episode' ? item.sn || item.n : item.n) + '?', [
      { label: cur === 1 ? 'Gillar (vald)' : 'Gillar', icon: 'thumb', value: 1 },
      { label: cur === -1 ? 'Inte för mig (vald)' : 'Inte för mig', icon: 'thumbdown', value: -1 },
      cur ? { label: 'Ta bort betyget', icon: 'x', value: 0 } : null
    ].filter(Boolean), 'Används för att föreslå filmer och serier till dig.').then(function (v) {
      if (v === undefined) return false;
      NS.state.likes = NS.state.likes || {};
      if (v) NS.state.likes[k] = v; else delete NS.state.likes[k];
      NS.state.dirty = true;
      NS.toast(v === 1 ? 'Kul! Vi föreslår mer i samma stil' : v === -1 ? 'Okej, vi visar mindre sådant' : 'Betyget är borttaget', v === -1 ? 'thumbdown' : 'thumb');
      return NS.api.post('api/state/' + NS.profile.id + '/like', { k: k, v: v }).then(function () { return true; });
    });
  };
  NS.isSeen = function (k) { return !!(NS.state.seen && NS.state.seen[k]); };
  NS.markSeen = function (item, on) {
    on = on !== false;
    NS.state.seen = NS.state.seen || {};
    if (on) { NS.state.seen[item.k] = Date.now(); delete NS.state.progress[item.k]; } else delete NS.state.seen[item.k];
    NS.state.dirty = true;
    return NS.api.post('api/state/' + NS.profile.id + '/seen', { item: item, on: on });
  };
  NS.markSeason = function (eps, on) {
    NS.state.seen = NS.state.seen || {};
    eps.forEach(function (e) { if (on !== false) { NS.state.seen[e.k] = Date.now(); delete NS.state.progress[e.k]; } else delete NS.state.seen[e.k]; });
    NS.state.dirty = true;
    return NS.api.post('api/state/' + NS.profile.id + '/seen', { keys: eps.map(function (e) { return e.k; }), on: on !== false });
  };

  /**
   * Vertical options menu. items: [{label, icon, value}] → Promise(value | undefined)
   */
  NS.menu = function (title, items, sub, thumb) {
    return new Promise(function (resolve) {
      var idx = 0;
      var els = items.map(function (it, i) {
        if (it.head) return NS.h('div', { class: 'mi-head', text: it.label });
        return NS.h('div', { class: 'btn mi-row' + (it.sel ? ' sel' : '') + (it.sel === false ? ' unsel' : ''), onclick: function () { idx = i; close(it.value); } }, [it.icon ? NS.icon(it.icon) : null, it.label]);
      });
      var el = NS.h('div', { class: 'dialog' }, NS.h('div', { class: 'box menu-box' }, [
        NS.h('div', { class: 'menu-head' }, [thumb ? NS.pic(thumb, 'menu-thumb') : null, NS.h('div', {}, [NS.h('h2', { text: title }), sub ? NS.h('p', { text: sub }) : null])]),
        NS.h('div', { class: 'menu-list' }, els),
        NS.h('div', { class: 'menu-cancel', onclick: function () { close(undefined); }, text: 'Avbryt' })
      ]));
      el.addEventListener('click', function (e) { if (e.target === el) close(undefined); });
      function paint() {
        els.forEach(function (b, i) { b.classList.toggle('focus', i === idx); });
        // long lists (teams, languages) scroll with the focus
        try { if (els[idx] && els[idx].scrollIntoView) els[idx].scrollIntoView({ block: 'nearest' }); } catch (e) { /* ignore */ }
      }
      var cur = items.findIndex(function (it) { return it.on; });
      if (cur >= 0) idx = cur;
      function close(v) { el.remove(); NS.dialog = null; resolve(v); }
      NS.dialog = {
        onKey: function (a) {
          var step = function (d) { var j = idx + d; while (items[j] && items[j].head) j += d; if (items[j]) idx = j; };
          if (a === 'up') step(-1);
          else if (a === 'down') step(1);
          else if (a === 'ok') { close(items[idx].value); return true; }
          else if (a === 'back' || a === 'left') { close(undefined); return true; }
          paint();
          return true;
        }
      };
      paint();
      document.getElementById('app').appendChild(el);
      paint(); // again once it is on the page: a long list scrolls to the chosen row
    });
  };

  /** Ask for a profile's 4-digit PIN (number keys, on-screen digits or the phone keyboard). Resolves true when correct. */
  /** Does switching to `to` need a PIN? Its own lock, or leaving a kids profile when a parent has a PIN. */
  NS.pinNeeded = function (to, from) {
    if (from && from.id === to.id) return false;
    if (to.hasPin) return true;
    return !!(from && from.kids && !to.kids && NS.status && NS.status.parentPin);
  };
  NS.askPin = function (prof, from) {
    return new Promise(function (resolve) {
      var code = '';
      var dots = NS.h('div', { class: 'pin-dots' });
      var parent = !prof.hasPin;
      var msg = NS.h('p', { class: 'pin-msg', text: parent ? 'Ange en förälders PIN-kod för att lämna barnprofilen' : 'Ange PIN-koden för ' + prof.name });
      var keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'del', '0', 'x'];
      var ki = 0;
      var kEls = keys.map(function (k, i) {
        return NS.h('div', { class: 'btn pin-key', onclick: function () { ki = i; press(k); } }, k === 'del' ? NS.icon('del') : k === 'x' ? NS.icon('x') : k);
      });
      var hidden = NS.h('input', { type: 'tel', inputmode: 'numeric', maxlength: '4', class: 'pin-input', autocomplete: 'off' });
      var el = NS.h('div', { class: 'dialog' }, NS.h('div', { class: 'box pin-box' }, [NS.h('h2', { text: prof.name }), msg, dots, NS.h('div', { class: 'pin-grid' }, kEls), hidden]));
      function paint() {
        dots.innerHTML = '';
        for (var i = 0; i < 4; i++) dots.appendChild(NS.h('i', { class: i < code.length ? 'on' : '' }));
        kEls.forEach(function (b, i) { b.classList.toggle('focus', i === ki); });
      }
      function close(v) { el.remove(); NS.dialog = null; resolve(v); }
      function check() {
        NS.api.post('api/profile/' + prof.id + '/unlock', { pin: code, from: from ? from.id : '' }).then(function (r) { if (r && r.token) NS.store.set('pt.' + prof.id, r.token); close(true); })
          .catch(function () { code = ''; hidden.value = ''; msg.textContent = 'Fel PIN-kod. Försök igen.'; el.querySelector('.pin-box').classList.add('shake'); setTimeout(function () { var b = el.querySelector('.pin-box'); if (b) b.classList.remove('shake'); }, 400); paint(); });
      }
      function press(k) {
        if (k === 'x') return close(false);
        if (k === 'del') code = code.slice(0, -1);
        else if (code.length < 4) code += k;
        paint();
        if (code.length === 4) check();
      }
      hidden.addEventListener('input', function () { code = hidden.value.replace(/\D/g, '').slice(0, 4); paint(); if (code.length === 4) check(); });
      NS.dialog = {
        onKey: function (a) {
          if (a.indexOf('num') === 0) press(a.slice(3));
          else if (a === 'back') { if (code) press('del'); else close(false); }
          else if (a === 'left' && ki % 3) ki--;
          else if (a === 'right' && ki % 3 < 2) ki++;
          else if (a === 'up' && ki > 2) ki -= 3;
          else if (a === 'down' && ki < 9) ki += 3;
          else if (a === 'ok') press(keys[ki]);
          paint();
          return true;
        }
      };
      paint();
      document.getElementById('app').appendChild(el);
      if (NS.touch) setTimeout(function () { hidden.focus(); }, 100);
    });
  };

  NS.confirm = function (opts) {
    return new Promise(function (resolve) {
      var idx = opts.focus || 0;
      var btns = opts.buttons.map(function (b, i) {
        return NS.h('div', { class: 'btn', onclick: function () { idx = i; close(b.value); } }, [b.icon ? NS.icon(b.icon) : null, b.label]);
      });
      var el = NS.h('div', { class: 'dialog' }, NS.h('div', { class: 'box' }, [
        NS.h('h2', { text: opts.title }), opts.text ? NS.h('p', { text: opts.text }) : null, opts.body || null, NS.h('div', { class: 'btns' }, btns)
      ]));
      function paint() { btns.forEach(function (b, i) { b.classList.toggle('focus', i === idx); }); }
      function close(v) { el.remove(); NS.dialog = null; resolve(v); }
      NS.dialog = {
        onKey: function (a) {
          if (a === 'left' && idx > 0) idx--;
          else if (a === 'right' && idx < btns.length - 1) idx++;
          else if (a === 'ok') close(opts.buttons[idx].value);
          else if (a === 'back') close(opts.cancel);
          paint();
          return true;
        }
      };
      paint();
      document.getElementById('app').appendChild(el);
    });
  };

  NS.exitApp = function () {
    NS.confirm({ title: 'Vill du avsluta?', buttons: [{ label: 'Avsluta', icon: 'power', value: true }, { label: 'Stanna kvar', value: false }], focus: 1, cancel: false })
      .then(function (yes) {
        if (!yes) return;
        try { if (window.SmartTvA_API && window.SmartTvA_API.exit) { window.SmartTvA_API.exit(); return; } } catch (e) { /* not on TV */ }
        try { window.close(); } catch (e) { /* ignore */ }
        setTimeout(function () { NS.toast('Stäng fliken för att avsluta'); }, 300);
      });
  };

  /* clock */
  NS.clock = function (el) {
    function tick() { el.textContent = NS.fmtClock(Date.now()); }
    tick();
    return setInterval(tick, 15000);
  };
})();
