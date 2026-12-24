/* Norrsken previews: after a short dwell the billboard, the focused card or the detail page starts playing, like the big streaming apps. */
(function () {
  'use strict';
  var NS = window.NS;
  var h = NS.h;

  var VOD_SECONDS = 45; // how long a film/series preview runs before the artwork comes back

  function mode() { return (NS.status && NS.status.previews) || 'sound'; }

  /** Attach a source to a <video>; returns a teardown function. */
  function attach(v, src, at, fail) {
    var hls = null, mp = null;
    if (src.kind === 'hls' && window.Hls && window.Hls.isSupported()) {
      hls = new window.Hls({ enableWorker: true, maxBufferLength: 12, backBufferLength: 0, capLevelToPlayerSize: true, startPosition: at > 0 ? at : -1, startLevel: -1, manifestLoadingMaxRetry: src.direct ? 0 : 2 });
      hls.on(window.Hls.Events.ERROR, function (e, d) { if (d && d.fatal) { if (src.direct) NS.directBad.hls = true; fail(); } });
      hls.loadSource(src.url);
      hls.attachMedia(v);
    } else if (src.kind === 'ts' && window.mpegts && window.mpegts.isSupported()) {
      mp = window.mpegts.createPlayer({ type: 'mpegts', isLive: true, url: src.url }, { enableWorker: true, liveBufferLatencyChasing: false, autoCleanupSourceBuffer: true });
      mp.on(window.mpegts.Events.ERROR, function () { if (src.direct) NS.directBad.ts = true; fail(); });
      mp.attachMediaElement(v);
      mp.load();
    } else if (src.kind === 'remux') {
      var u = NS.remuxUrl(src.url, at, 0);
      if (window.Hls && window.Hls.isSupported()) {
        hls = new window.Hls({ enableWorker: true, startPosition: 0, maxBufferLength: 12, manifestLoadingTimeOut: 30000, liveSyncDurationCount: 9999 });
        hls.on(window.Hls.Events.ERROR, function (e, d) { if (d && d.fatal) fail(); });
        hls.loadSource(u); hls.attachMedia(v);
      } else v.src = u;
    } else {
      v.src = src.url;
      if (at > 0) v.addEventListener('loadedmetadata', function once() { v.removeEventListener('loadedmetadata', once); try { v.currentTime = at; } catch (e) { /* ignore */ } });
    }
    return function () {
      if (hls) { try { hls.destroy(); } catch (e) { /* ignore */ } }
      if (mp) { try { mp.pause(); mp.unload(); mp.detachMediaElement(); mp.destroy(); } catch (e) { /* ignore */ } }
      try { v.pause(); } catch (e) { /* ignore */ }
      v.removeAttribute('src');
      try { v.load(); } catch (e) { /* ignore */ }
    };
  }

  /** What to actually play for an item: a series plays its next/first episode. */
  function resolve(it) {
    if (it.t === 'live' || it.t === 'movie' || it.t === 'episode') {
      var info = it.t === 'movie' ? NS.infoFor(it).catch(function () { return it; }) : Promise.resolve(it);
      return info.then(function (d) { return { type: it.t, id: it.id, ext: d.ext || it.ext, dur: d.dur || it.dur || 0, pos: it.pos || 0 }; });
    }
    if (it.t === 'series') {
      return NS.infoFor(it).then(function (s) {
        if (!s.seasons || !s.seasons.length || !s.seasons[0].eps.length) return null;
        var e = s.seasons[0].eps[0];
        return { type: 'episode', id: e.id, ext: e.ext, dur: e.dur || 0, pos: 0 };
      });
    }
    return Promise.resolve(null);
  }

  /** Where in the film to start: a bit in, past intros and logos. */
  function startAt(t, dur, pos) {
    if (t.type === 'live') return 0;
    if (pos > 30) return pos; // continue watching: preview from where you left off
    if (!dur) return 0;
    if (dur < 240) return Math.min(dur * 0.1, 10);
    return Math.max(60, Math.min(dur * 0.15, 900));
  }

  var cur = null;
  NS.preview = {
    lastStop: 0,

    /**
     * Start a preview of `it` inside `host` after `delay` ms.
     * opts: { delay, before (element to insert in front of), onStart(), onEnd() }
     */
    start: function (it, host, opts) {
      this.stop();
      if (!it || !host || mode() === 'off' || it.t === 'ext') return;
      opts = opts || {};
      var self = this;
      var job = cur = { it: it, host: host, opts: opts, stopped: false };
      job.timer = setTimeout(function () {
        if (job.stopped) return;
        resolve(it).then(function (t) {
          if (job.stopped || !t) return null;
          job.target = t;
          return NS.api.stream(t.type, t.id, t.ext, true); // a preview never ends a paused channel
        }).then(function (res) {
          if (job.stopped || !res || !res.sources || !res.sources.length) return;
          self._play(job, res);
        }).catch(function () { /* no preview */ });
      }, opts.delay === undefined ? 2000 : opts.delay);
    },

    _play: function (job, res) {
      var t = job.target;
      var v = h('video', { class: 'pv', playsinline: true, preload: 'auto' });
      v.muted = mode() !== 'sound';
      v.autoplay = true;
      if (job.opts.before && job.opts.before.parentNode === job.host) job.host.insertBefore(v, job.opts.before);
      else job.host.appendChild(v);
      job.video = v;
      this._alive(job, true);
      job.alive = setInterval(function () { NS.preview._alive(job, true); }, 3000);
      // the server already orders sources best-first; fall back in order
      var list = NS.usableSources(res.sources);
      var i = 0;
      var at = startAt(t, t.dur, t.pos);
      var self = this;
      var next = function () {
        if (job.stopped) return;
        if (job.teardown) job.teardown();
        if (i >= list.length) { self.stop(); return; }
        var src = list[i++];
        job.teardown = attach(v, src, at, function () { if (cur === job && !job.on) setTimeout(next, 0); });
        var p = v.play();
        if (p && p.catch) p.catch(function () { v.muted = true; var p2 = v.play(); if (p2 && p2.catch) p2.catch(function () { /* give up quietly */ }); });
      };
      v.addEventListener('error', next);
      v.addEventListener('playing', function () {
        if (job.stopped || job.on) return;
        job.on = true;
        v.classList.add('on');
        job.host.classList.add('pvon');
        if (job.opts.onStart) job.opts.onStart();
        if (t.type !== 'live') job.end = setTimeout(function () { if (cur === job) self.stop(); }, VOD_SECONDS * 1000);
      });
      v.addEventListener('ended', function () { if (cur === job) self.stop(); });
      // nothing within 8 s: give up so the TV is not left fetching in the background
      job.guard = setTimeout(function () { if (!job.on && cur === job) self.stop(); }, 8000);
      next();
    },

    /** Straight from the provider the server can't see a preview: say so while it goes on (one connection). Its answer may be that another
     *  device plays something real now: then the preview ends. */
    _alive: function (job, on) { NS.api.post('api/watching', { pv: on, dev: NS.dev }).then(function (r) { if (on && r && r.stop && cur === job) NS.preview.stop(); }).catch(function () {}); },

    stop: function () {
      var job = cur;
      cur = null;
      if (!job) return;
      job.stopped = true;
      clearTimeout(job.timer); clearTimeout(job.end); clearTimeout(job.guard);
      if (job.video) {
        clearInterval(job.alive);
        this._alive(job, false);
        var v = job.video;
        var td = job.teardown;
        v.classList.remove('on');
        job.host.classList.remove('pvon');
        this.lastStop = Date.now();
        // let the artwork fade back in, then free the stream
        setTimeout(function () { if (td) td(); v.remove(); }, 450);
        if (td) { try { v.pause(); } catch (e) { /* ignore */ } }
        if (job.opts.onEnd) job.opts.onEnd();
      }
    },

    active: function () { return !!(cur && cur.on); },

    /** Some providers allow only one stream: give the old preview connection a moment to close. */
    settle: function () {
      var wait = 1200 - (Date.now() - this.lastStop);
      return new Promise(function (ok) { setTimeout(ok, wait > 0 ? wait : 0); });
    }
  };
})();

/*
 * "Ready before Play": while a title's page is open the server reads the file, and when it has to be converted for this
 * screen the first minutes are made already. Ends when the page closes. Never when something else uses the connection
 * (the server decides).
 */
(function () {
  'use strict';
  var NS = window.NS, on = false, timer = null;
  NS.warm = function (it, pos) {
    if (!it || (it.t !== 'movie' && it.t !== 'episode')) return;
    clearTimeout(timer);
    NS.warmKeep = false;
    timer = setTimeout(function () { // not for a page only passed by
      on = true;
      var id = it.vid || it.id, ext = it.ext;
      NS.api.post('api/prepare/' + it.t + '/' + encodeURIComponent(id) + NS.pq() + '&warm=1&ss=' + Math.floor(pos || 0) + '&caps=' + NS.caps + (ext ? '&ext=' + encodeURIComponent(ext) : ''), {}).catch(function () {});
    }, 500);
  };
  /** The page closed (played: the player takes over what is ready). */
  NS.cool = function (played) {
    clearTimeout(timer);
    if (on && !played) NS.api.post('api/prepare/stop' + NS.pq(), {}).catch(function () {});
    on = false;
    NS.warmKeep = false;
  };
  // the page or the app closed: the connection is free at once
  window.addEventListener('pagehide', function () { if (on && navigator.sendBeacon) navigator.sendBeacon('api/prepare/stop' + NS.pq()); on = false; });
})();
