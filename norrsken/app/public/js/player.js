/* Norrsken player: live TV with zapping/channel list, VOD with scrubbing, tracks, subtitles and next episode. */
(function () {
  'use strict';
  var NS = window.NS;
  var h = NS.h;

  var SNAP = ['k', 't', 'id', 'n', 'img', 'bd', 'num', 'cat', 'epg', 'y', 'r', 'sid', 'sn', 'se', 'ep', 'ext', 'dur', 'g'];
  function snap(it) { var o = {}; SNAP.forEach(function (k) { if (it[k] !== undefined && it[k] !== null && it[k] !== '') o[k] = it[k]; }); return o; }

  function parseVttTime(s) {
    var m = /(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{3})/.exec(s);
    if (!m) return NaN;
    return (+(m[1] || 0)) * 3600 + (+m[2]) * 60 + (+m[3]) + (+m[4]) / 1000;
  }

  NS.introCache = NS.introCache || {};

  /** "4K", "1080p" … from the picture size. */
  function resLabel(w, hh) {
    w = w || 0; hh = hh || 0;
    if (!w && !hh) return '';
    if (w >= 3800 || hh >= 2000) return '4K';
    if (w >= 2500 || hh >= 1400) return '1440p';
    if (w >= 1800 || hh >= 1000) return '1080p';
    if (w >= 1200 || hh >= 700) return '720p';
    return (hh || Math.round(w * 9 / 16)) + 'p';
  }
  /** "Dolby Digital Plus 5.1", "AAC stereo" … */
  function audioLabel(codec, ch) {
    var names = { ac3: 'Dolby Digital', eac3: 'Dolby Digital Plus', truehd: 'Dolby TrueHD', mlp: 'Dolby TrueHD', dts: 'DTS', aac: 'AAC', mp3: 'MP3', mp2: 'MPEG-ljud', opus: 'Opus', flac: 'FLAC', vorbis: 'Vorbis', alac: 'ALAC' };
    var n = names[codec] || (codec ? String(codec).toUpperCase() : '');
    var c = ch >= 8 ? '7.1' : ch >= 6 ? '5.1' : ch === 2 ? 'stereo' : ch === 1 ? 'mono' : '';
    return [n, c].filter(Boolean).join(' ');
  }
  /** What a source is, in words, for the player choice. */
  function srcLabel(x) {
    if (x.kind === 'remux') return 'Anpassad av servern';
    if (x.kind === 'ts') return x.direct ? 'Reserv, direkt' : 'Reserv, via servern';
    return x.direct ? 'Direkt från leverantören' : 'Via servern';
  }
  /** One line on when to pick it. */
  function srcNote(x) {
    if (x.kind === 'remux') return 'för filer skärmen inte spelar själv';
    if (x.kind === 'ts') return 'MPEG-TS · om bilden hackar eller fryser';
    return x.direct ? 'snabbast' : 'stabilast';
  }
  var SUB_SIZES = [['s', 'Liten'], ['m', 'Normal'], ['l', 'Stor'], ['xl', 'Extra stor']];

  function Player(opts) {
    var self = this;
    this.o = opts;
    this.item = opts.item;
    this.live = this.item.t === 'live';
    // a match recording (the whole match, on the server): play it from its start or at its live edge
    // (sec/at: how long it is and when it started, so the seek bar spans the whole recording and the clock is right)
    if (opts.rec && this.live) {
      var rsec = +opts.rec.sec || 0;
      this.tshift = { mode: 'rec', match: true, chId: this.item.id, id: opts.rec.id, url: opts.rec.url, at: Date.now() - rsec * 1000, sec: rsec, playing: true, pos: 0, edge: !!opts.rec.edge, done: opts.rec.recording === false };
      this.matchPoll(this.tshift);
    }
    this.list = opts.list && opts.list.length ? opts.list.slice() : [this.item];
    this.cat = opts.cat || this.item.cat || null;
    this.series = opts.series || null;
    this.start = opts.start || 0;
    this.offset = 0;
    this.audioIdx = 0;
    this.sub = null; // { kind:'hls'|'ff', i }
    this.zone = 'bar';
    this.panel = null;
    this.timers = [];

    var el = this.el = h('div', { class: 'screen player' });
    var v = this.video = h('video', { playsinline: true, preload: 'auto' });
    v.autoplay = true;
    el.appendChild(v);
    this.spin = h('div', { class: 'spinner spin' });
    this.bigIcon = h('div', { class: 'big-icon' }, NS.icon('pause'));
    el.appendChild(h('div', { class: 'center' }, [this.spin, this.bigIcon]));
    el.classList.add('buffering');

    // OSD
    this.osd = h('div', { class: 'osd' });
    this.osd.appendChild(h('div', { class: 'top' }));
    this.osd.appendChild(h('div', { class: 'bottom' }));
    this.ttl = h('div', { class: 'ttl' });
    this.osd.appendChild(this.ttl);
    this.clockEl = h('div', { class: 'clock', style: 'top:7.4rem;right:12rem' });
    this.osd.appendChild(this.clockEl);
    if (this.live) {
      this.chan = h('div', { class: 'chan' });
      this.osd.appendChild(this.chan);
      this.osd.appendChild(h('div', { class: 'hint', style: 'top:auto;bottom:3rem' }, [
        h('span', {}, [h('kbd', { text: 'OK' }), 'Kanallista']), h('span', {}, [h('kbd', { text: '▲▼' }), 'Byt kanal']), h('span', {}, [h('kbd', { text: '0–9' }), 'Kanalnummer']), h('span', {}, [h('kbd', { text: 'Info' }), 'Tv-guide']), h('span', {}, [h('kbd', { text: '▶' }), 'Ljud/text']), h('span', {}, [h('kbd', { style: 'color:#f5d33c', text: '●' }), 'Förra kanalen']),
        h('span', {}, [h('kbd', { style: 'color:#3ccf4e', text: '●' }), 'Favorit']), this.item.arc ? h('span', {}, [h('kbd', { style: 'color:#e5242b', text: '●' }), 'Starta om']) : null,
        h('span', {}, [h('kbd', { text: '⏯' }), 'Pausa'])]));
      // paused live TV / watching behind live: how far behind, and how to get back
      this.tsEl = h('div', { class: 'tshift' });
      this.osd.appendChild(this.tsEl);
      // a seek bar for the recording (TV4 Play style): drag to go back or forward inside what has been recorded
      this.lPlayed = h('div', { class: 'played' });
      this.lKnob = h('div', { class: 'knob' });
      this.lBubble = h('div', { class: 'bubble' });
      this.lbar = h('div', { class: 'bar tsbar' }, [h('div', { class: 'rail2' }, [this.lPlayed]), this.lKnob, this.lBubble]);
      this.ltA = h('span'); this.ltB = h('span');
      this.ltimes = h('div', { class: 'times tsbar' }, [this.ltA, this.ltB]);
      this.lLive = h('button', { class: 'tslive-pill', 'aria-label': 'Live', onclick: function (e) { e.stopPropagation(); if (self.tshift) self.goLive(); } }, [h('i'), 'Live']);
      this.lrow = h('div', { class: 'tsrow' }, [this.ltA, this.lbar, this.lLive]);
      this.osd.appendChild(this.lrow);
      // controls under the bar, like TV4 Play: pause, 10 s back and forward, sound and subtitles
      var lb = function (icon, label, fn) { return h('button', { class: 'btn', 'aria-label': label || icon, onclick: function (e) { e.stopPropagation(); fn(); self.showOsd(); } }, [NS.icon(icon), label || '']); };
      this.lPP = lb('pause', 'Pausa', function () { self.livePlayPause(); });
      this.lSubB = lb('sub', '', function () { self.openTracks(); });
      this.lAudB = lb('audio', '', function () { self.openTracks(); });
      this.lGo = h('button', { class: 'tsgo', onclick: function (e) { e.stopPropagation(); self.goLive(); } }, ['Titta live', h('span', { class: 'arr', text: ' →' })]);
      this.lctl = h('div', { class: 'lctl' }, [
        this.lPP,
        lb('rw', '10 s', function () { self.seekRec(self.recPos() - 10); }),
        lb('ff', '10 s', function () { self.seekRec(self.recPos() + 10); }),
        h('div', { class: 'lspace' }),
        this.lAudB,
        this.lSubB,
        this.lSetB = lb('settings', 'Inställningar', function () { self.openSettings(); }),
        this.lGo
      ]);
      this.osd.appendChild(this.lctl);
      this.lDrag = false;
      this.freezeEl = h('canvas', { class: 'freeze' });
      el.insertBefore(this.freezeEl, el.firstChild.nextSibling);
    } else {
      this.bar = h('div', { class: 'bar' });
      this.bufEl = h('div', { class: 'buf' });
      this.playedEl = h('div', { class: 'played' });
      this.bar.appendChild(h('div', { class: 'rail2' }, [this.bufEl, this.playedEl]));
      this.knob = h('div', { class: 'knob' });
      this.bubble = h('div', { class: 'bubble' });
      this.bar.appendChild(this.knob);
      this.bar.appendChild(this.bubble);
      this.osd.appendChild(this.bar);
      this.timesL = h('span');
      this.timesR = h('span');
      this.osd.appendChild(h('div', { class: 'times' }, [this.timesL, this.timesR]));
      this.obtns = h('div', { class: 'obtns' });
      this.osd.appendChild(this.obtns);
    }
    el.appendChild(this.osd);

    this.zapEl = h('div', { class: 'zap' });
    el.appendChild(this.zapEl);
    this.numEl = h('div', { class: 'numentry' });
    el.appendChild(this.numEl);
    this.nextEl = h('div', { class: 'nextup' });
    el.appendChild(this.nextEl);
    this.skipEl = h('div', { class: 'btn focus skip-intro', onclick: function (e) { e.stopPropagation(); self.skipIntro(); } }, [NS.icon('ff'), 'Hoppa över intro']);
    el.appendChild(this.skipEl);
    this.errEl = h('div', { class: 'perror' });
    el.appendChild(this.errEl);
    this.side = h('div', { class: 'panel-side' });
    el.appendChild(this.side);
    this.sideR = h('div', { class: 'panel-side right' });
    el.appendChild(this.sideR);

    if (NS.touch) this.touchUi();
    else if (window.matchMedia && matchMedia('(pointer: fine)').matches) this.mouseUi();

    // media events
    var on = function (ev, fn) { v.addEventListener(ev, fn); };
    on('playing', function () {
      // how long it took from choosing the channel/film to the picture (the log: what a slow start waited for)
      if (self.playT0) { var cs0 = self.sources && self.sources[self.si]; NS.diag('igång efter ' + ((Date.now() - self.playT0) / 1000).toFixed(1) + ' s: ' + (self.item && self.item.n || '') + ', ' + (self.tshift && self.tshift.match ? 'matchinspelningen' : self.tshift && self.tshift.ios ? 'via servern' : cs0 ? cs0.kind + (cs0.direct ? ' direkt' : ' via servern') : self.kind) + (self.si ? ', källa ' + (self.si + 1) : '')); self.playT0 = 0; }
      self.buffering(false); if (self.errShown) self.hideError(); self.played = true; self.lastMove = Date.now(); self.maybeBadge();
    });
    on('waiting', function () {
      self.buffering(true);
      var b = 0;
      try { var bb = v.buffered; for (var i = 0; i < bb.length; i++) if (v.currentTime >= bb.start(i) - 0.5 && v.currentTime <= bb.end(i)) b = bb.end(i) - v.currentTime; } catch (e) { /* ignore */ }
      var cs = self.sources && self.sources[self.si];
      NS.diag('buffrar vid ' + Math.round(self.cur()) + ' s, buffert framåt ' + b.toFixed(1) + ' s, motor ' + (self.hls ? (window.ManagedMediaSource && !window.MediaSource ? 'hls.js/MMS' : 'hls.js') : self.mp ? 'mpegts' : self.kind) +
        (self.tshift && self.tshift.match ? ', matchinspelningen' : self.relay() ? ', via servern' : cs ? ', ' + cs.kind + (cs.direct ? ' direkt' : ' via servern') : '') + (self.live && self.item ? ', ' + (self.item.n || '') : ''));
      self.liveStall();
    });
    on('stalled', function () { self.buffering(true); });
    on('canplay', function () { self.buffering(false); });
    on('pause', function () { self.renderButtons(); });
    on('play', function () { self.renderButtons(); });
    on('pause', function () { self.bigIcon.innerHTML = ''; self.bigIcon.appendChild(NS.icon('pause')); self.bigIcon.classList.add('on'); self.showOsd(true); });
    on('play', function () { self.bigIcon.classList.remove('on'); self.showOsd(); });
    on('timeupdate', function () {
      self.lastMove = Date.now();
      // some browsers never send "playing" after a short stall: if the picture moves, it isn't buffering
      if (v.currentTime !== self._lastCT && !v.paused) { self._lastCT = v.currentTime; self.buffering(false); }
      self.tick();
    });
    on('loadedmetadata', function () {
      if (self.kind === 'file' && self.pendingSeek > 0) { try { v.currentTime = self.pendingSeek; } catch (e) { /* ignore */ } self.pendingSeek = 0; }
      // the screen's own player may list the file's sound tracks (Safari, many TVs): offer them right away
      if (self.nativeAudio()) { self.autoTracks(); self.renderButtons(); }
    });
    try { if (v.audioTracks && v.audioTracks.addEventListener) v.audioTracks.addEventListener('addtrack', function () { if (self.nativeAudio()) { self.autoTracks(); if (!self.live) self.renderButtons(); self.paintTrackBtns(); } }); } catch (e) { /* ignore */ }
    on('ended', function () { self.onEnded(); });
    // a jump made in Safari's own controls or with the TV's remote (AirPlay), past what the server still has
    on('seeking', function () { if (self.kind === 'remux' && !self.live && self.rxGone(v.currentTime)) self.rxRestart(self.cur()); });
    on('error', function () {
      if (self.kind === 'hls' && self.hls) return; // hls.js reports its own errors
      if (self.live && self.airNative && self.airPause) { self.airLost(); return; }
      var rts = self.live && self.kind === 'native' && self.tshift;
      if (rts && rts.ios && !rts.mse && !self.played && self.relayMse(rts, 'fel ' + (v.error ? v.error.code : '?'))) return;
      if (rts && rts.url && !rts.match) { self.recLost(v.error && v.error.code === 4 ? 'Formatet stöds inte av den här skärmen' : ''); return; }
      var cs = self.sources && self.sources[self.si];
      var err = v.error;
      if (cs && cs.direct && !self.played && cs.kind === 'file' && err && err.code === 2) NS.directBad.file = true;
      // the file itself can't be decoded here (code 4): skip the other copies of the same file and go to the converter
      // the converter's output still can't be decoded (e.g. HEVC the hardware can't handle): convert everything to H.264/AAC
      if (cs && cs.kind === 'remux' && !self.safeMode && err && (err.code === 3 || err.code === 4)) {
        self.safeMode = true; console.log('[norrsken] retry with full conversion');
        if (self.media && /hevc|h265/i.test(self.media.v || '')) NS.store.set('hevcBad', true);
        self.startSource(self.played ? self.cur() : self.start); return;
      }
      if (cs && cs.kind === 'file' && err && err.code === 4 && self.sources) {
        var ri = -1;
        for (var k = self.si + 1; k < self.sources.length; k++) if (self.sources[k].kind === 'remux') { ri = k; break; }
        if (ri > 0) { var at = self.played ? self.cur() : self.start; self.si = ri; self.startSource(at); return; }
      }
      self.fail(err ? (err.code === 4 ? 'Formatet stöds inte av den här skärmen' : 'Mediafel ' + err.code) : 'Mediafel');
    });

    if (this.live) {
      this.lbar.addEventListener('pointerdown', function (e) {
        // no recording yet: pressing the bar pauses, the recording starts and the bar works from then on
        if (!self.tshift || self.tshift.mode !== 'rec') { self.livePlayPause(false); e.preventDefault(); return; }
        self.lDrag = true; self.lbar.classList.add('scrub'); self.showOsd(true);
        self.lPreview = self.lFrac(e) * self.recLen();
        self.lShow(self.lPreview);
        e.preventDefault();
      });
      this._lMove = function (e) { if (!self.lDrag) return; self.lPreview = self.lFrac(e) * self.recLen(); self.lShow(self.lPreview); };
      this._lUp = function () {
        if (!self.lDrag) return;
        self.lDrag = false; self.lbar.classList.remove('scrub');
        self.seekRec(self.lPreview);
        self.showOsd();
      };
      window.addEventListener('pointermove', this._lMove);
      window.addEventListener('pointerup', this._lUp);
    }
    this._epg = function () { if (self.live) { self.renderChan(); if (self.panel === 'channels') self.paintChannels(); } };
    document.addEventListener('nsk-epg', this._epg);
  }

  /* ------------------------------------------------------------ lifecycle */
  Player.prototype.activate = function (first) {
    var self = this;
    this.clk = NS.clock(this.clockEl);
    if (!first) {
      // paused live TV (recording or archive spot): come back still paused, with the frozen picture, and go on from there
      if (this.suspended && !this.skipResume && this.live && this.tshift) { this.suspended = false; if (this.freezeEl && this.freezeEl.width) this.freezeEl.classList.add('on'); this.buffering(false); this.paintTshift(); this.showOsd(true); }
      else if (this.suspended && !this.skipResume) { this.suspended = false; this.play(this.item, this.resumeAt || 0); }
      this.skipResume = false;
      return;
    }
    this.setSubSize(NS.store.get('subSize', 'm'), true);
    this.play(this.item, this.start);
    this.every(3000, function () { self.watchdog(); });
    this.every(1000, function () { if (self.infoOn) self.paintInfo(); });
    this.every(500, function () { if (self.cuSeek) self.cuCatch(); });
    this.every(15000, function () { self.saveProgress(); if (self.hls && self.airBase && !self.airNative) self.addAirSource(); });
    // tell the server something is playing (direct streams included): a match recording waits for it
    this.every(60000, function () { if (!self.live && self.played && !self.suspended && !self.video.paused) NS.api.post('api/watching', { dl: !!self.downloaded, dev: NS.dev }).then(function (r) { self.onWatching(r); }).catch(function () {}); });
    // watching the channel the favourite's match is about to start on: the server records it, and this player
    // switches to the recording's live edge (same picture, but "from the start" works and only one connection is used)
    // (on an account with one connection a device that plays straight from the provider asks more often: another one
    // may be waiting to share the channel)
    var wn = 0;
    if (this.live) this.every(2500, function () {
      var quick = ++wn % 6 > 0; // in between: only that question
      if (quick && (!self._oneConn || self.tshift)) return;
      if (!self.played || self.suspended || self.errShown || (self.tshift && !self.tshift.ios) || self.item.t === 'catchup' || self.airNative) return;
      self.askWatching(quick).then(function (r) { self.onWatching(r); }).catch(function () {});
    });
    if (this.live) this.every(30000, function () { NS.needEpg([self.item.id]); });
    if (this.live) this.every(1000, function () { if (self.tshift || self.livePausedAt) self.paintTshift(); self.paintLBar(); });
  };
  /**
   * The server's answer to "still watching": this channel's match is to be recorded (watch it through the recording),
   * or Luleå's match starts while something else plays (one provider connection: switch to the match).
   */
  Player.prototype.askWatching = function (quick) {
    return NS.api.post('api/watching', { ch: this.item.id, dev: NS.dev, direct: !this.tshift && !this.livePausedAt, quick: !!quick });
  };
  /**
   * A live channel straight from the provider stopped. Another device may have opened the same channel and the provider
   * let go of this one: then share its stream. Otherwise `then` (the next address, a reload …).
   */
  Player.prototype.shareOr = function (then) {
    var self = this, item = this.item, src = this.si;
    if (this.errShown) return;
    if (!this.live || this.tshift || this.share || !(this.played || this._oneConn) || item.t === 'catchup' || this._shareAsk) { then(); return; }
    this._shareAsk = true;
    var done = function (r) {
      self._shareAsk = false;
      if (self.item !== item || self.si !== src || self.suspended || self.dead || self.errShown) return;
      if (r && r.share) self.onWatching(r); else then();
    };
    this.askWatching(true).then(done, function () { done(null); });
  };
  /** Live leaves the server for the provider's own address – unless another device shares the stream: that would throw it out. */
  Player.prototype.goDirect = function (then, shared) {
    var self = this, item = this.item;
    var done = function (r) {
      if (self.item !== item || self.suspended || self.dead) return;
      if (r && r.share) { shared(); return; }
      self.share = false;
      self.iosLiveOff = true;
      then();
    };
    NS.api.post('api/watching', { ch: item.id, dev: NS.dev, ask: true, quick: true }).then(done, function () { done(null); });
  };
  Player.prototype.onWatching = function (r) {
    if (!r || this.suspended || this.dead || this.errShown) return; // an error on screen: this device is quiet until someone presses
    if (r.recNow && this.live && (!this.tshift || this.tshift.ios) && !this.airNative) {
      if (this._recNowAt && Date.now() - this._recNowAt < 120000) return; // once: never a loop of restarts
      this._recNowAt = Date.now();
      NS.toast('Matchen spelas in – du kan spola tillbaka till start', 'live');
      this.play(this.item, 0);
      return;
    }
    if (r.share && this.live && !this.tshift && !this.livePausedAt && !this.airNative && !this.share) {
      this.share = true;
      this.iosLiveOff = false;
      NS.diag('live: en enhet till tittar på kanalen, delar strömmen');
      NS.toast('En enhet till tittar på kanalen – ni delar strömmen', 'live');
      this.startSource(0);
      return;
    }
    if (r.matchOn && r.matchOn.ch && !(this.live && this.tshift && this.tshift.match)) {
      if (this._matchOnAt && Date.now() - this._matchOnAt < 10 * 60e3) return; // once: the viewer may have switched back on purpose
      this._matchOnAt = Date.now();
      NS.toast(r.matchOn.title + ' börjar – Norrsken spelar in matchen och byter dit', 'live');
      var ch = r.matchOn.ch;
      if (!this.live) { this.saveProgress(true); NS.router.pop(); NS.playItem(ch, { list: [ch] }); return; }
      this.play(ch, 0);
    }
  };
  Player.prototype.every = function (ms, fn) { this.timers.push(setInterval(fn, ms)); };
  Player.prototype.deactivate = function () {
    clearInterval(this.clk);
    // something opened on top (guide, another player): stop streaming so we don't hold a second provider connection.
    // Always cancel a request still in flight too, or it would start playing behind whatever is now on top.
    this.reqId = {};
    this.waitStart = false;
    this.airEnd();
    if (!this.suspended) this.resumeAt = this.live ? 0 : this.sources ? this.cur() : this.start;
    if (this.sources) this.saveProgress();
    if (this.relay()) this.endTshift(); // only live passed on: nothing to come back to, it starts again at the live end
    if (this.live && this.tshift) {
      // the recording goes on while the guide is open; remember where we were in it and keep the picture
      clearTimeout(this.lpT);
      var ts = this.tshift, v = this.video;
      if (ts.playing) { ts.pos = v.currentTime || 0; ts.playing = false; this.snapFrame(); }
    }
    this.teardown();
    this.suspended = true;
  };
  Player.prototype.destroy = function () {
    this.dead = true;
    this.reqId = {};
    this.saveProgress(true);
    // let the server stop converting right away (frees the provider connection for the next title)
    if (this.tok) { try { var u = 'rx/stop?t=' + encodeURIComponent(this.tok); if (navigator.sendBeacon) navigator.sendBeacon(u); else NS.api.post(u, {}); } catch (e) { /* ignore */ } }
    if (this.sn && !this.downloaded) NS.api.post('api/watching', { end: true, n: this.sn, dev: NS.dev }).catch(function () {}); // the connection is free for the others
    this.timers.forEach(clearInterval);
    clearInterval(this.stuckT);
    clearInterval(this.clk);
    clearTimeout(this.osdT); clearTimeout(this.scrubT); clearTimeout(this.numT); clearInterval(this.nextT); clearTimeout(this.zapT); clearTimeout(this.airT); clearTimeout(this.tvT);
    document.removeEventListener('nsk-epg', this._epg);
    if (this._winOff) this._winOff();
    if (this._lMove) { window.removeEventListener('pointermove', this._lMove); window.removeEventListener('pointerup', this._lUp); }
    if (this.tshift) this.endTshift();
    this.airEnd();
    this.stopSubs();
    this.teardown();
    if (this.chanRows) this.chanRows = null;
  };
  Player.prototype.exit = function () { NS.router.pop(); };

  /* ------------------------------------------------------------ loading */
  Player.prototype.play = function (item, start) {
    var self = this;
    if (this.tshift && (!this.tshift.match || item.id !== this.tshift.chId)) this.endTshift();
    // a match recording is on the server's disk (finished or still growing): a reload (stall, "Försök igen") plays it again from where it
    // was – it must not ask for the channel, which the provider's one connection may be busy with another match
    if (this.live && this.tshift && this.tshift.mode === 'rec' && this.tshift.match && this.tshift.url && item.id === this.tshift.chId) {
      this.hideError();
      this.buffering(true);
      this.startSource(this.tshift.pos || 0);
      return;
    }
    this.iosLiveOff = false;
    if (!this.item || this.item.id !== item.id) this.relayTries = []; // another channel starts with all its tries
    this.downloaded = false; // until the server says this one plays from its disk
    this.item = item;
    this.start = start || 0;
    this.offset = 0;
    this.cuOff = 0;
    this.probe = null;
    this.tok = '';
    this.audioIdx = 0;
    this.nextDismissed = false;
    this.introDone = false;
    this.badgeDone = false;
    this.hideNext();
    this.stopSubs();
    this.sub = null;
    this.hideError();
    this.buffering(true);
    this.playT0 = Date.now();
    this.dur = item.dur || 0;
    this.renderTitle();
    if (this.live) {
      this.renderChan();
      this.showOsd();
      NS.needEpg([item.id]);
      NS.api.recent(snap(item)).catch(function () {});
      NS.state.dirty = true;
      // zap through the whole category, not just the cards a row had loaded
      if (!this.fullList && item.cat) {
        this.fullList = true;
        NS.api.list('live', item.cat, 0, 3000).then(function (r) { if (r.items && r.items.length > self.list.length) { self.list = r.items; self.cat = item.cat; } }).catch(function () {});
      }
    } else {
      if (item.t === 'episode' && !this.series && item.sid) {
        NS.infoFor({ t: 'series', id: item.sid }).then(function (s) { self.series = s; self.renderButtons(); }).catch(function () {});
      }
      this.renderButtons();
      this.showOsd();
    }
    var req = this.reqId = {};
    var cu = item.t === 'catchup' ? item.cu : null;
    if (cu) {
      // timeshift works in whole minutes: start the archive at the minute we want and count from there
      var cap = this.cuMax();
      if (this.start > cap) this.start = cap;
      this.cuOff = Math.max(0, Math.floor(this.start / 60) * 60);
      this.cuSeek = this.start - this.cuOff; // the rest of the way, once enough has loaded
      this.start = 0;
      this._cuFresh = true;
    }
    // a film that exists in several qualities: play the best one this device can show (unless one was picked)
    var pick = item.t === 'movie' && !item.vid && NS.infoFor ? NS.infoFor(item).then(function (info) {
      var v = NS.bestVersion(info && info.versions);
      if (v && v.id !== item.id) { item.vid = v.id; item.ext = v.ext || item.ext; }
    }).catch(function () {}) : Promise.resolve();
    NS.preview.settle().then(function () { return pick; }).then(function () {
      if (req !== self.reqId) return null; // closed or changed meanwhile: nothing is asked for
      self.sn = ++NS.streamN; // which of this device's streams this player has: its goodbye frees only that one
      if (cu) return NS.api.get('api/stream/live/' + encodeURIComponent(item.id) + '?caps=' + NS.caps + '&n=' + self.sn + '&start=' + (cu.start + self.cuOff) + '&dur=' + Math.max(1, Math.ceil(cu.dur - self.cuOff / 60)), 20000);
      return NS.api.stream(item.t, item.vid || item.id, item.ext, false, self.sn);
    }).then(function (res) {
      if (req !== self.reqId) return;
      self.downloaded = !!res.downloaded;
      if (res.rec && self.live) {
        // the server says this channel's match is being recorded. Already on that recording ("Börja från start", or a
        // reload after a stall): stay where we are – replacing it sent "from the start" and every rewind to live.
        var had = self.tshift;
        var mid = function (u) { var m = /\/mrec\/([^/?]+)/.exec(u || ''); return m ? m[1] : ''; }; // the same match even after a new part
        if (had && had.match && had.url && (had.id === res.rec.id || (mid(had.url) && mid(had.url) === mid(res.rec.url)))) { self.startSource(had.pos || 0); return; }
        // otherwise: watch the recording at its live edge (one connection)
        var rs = +res.rec.sec || 0;
        self.tshift = { mode: 'rec', match: true, chId: item.id, id: res.rec.id, url: res.rec.url, at: Date.now() - rs * 1000, sec: rs, playing: true, pos: 0, edge: true };
        self.matchPoll(self.tshift);
        self.startSource(0);
        return;
      }
      self._oneConn = !!res.one;
      self.share = !!res.share; // another device watches this channel: both play the server's one stream of it
      self.sources = NS.usableSources(res.sources || []);
      self.downloaded = !!res.downloaded; // played from the server's disk: no provider connection
      self.media = res.media || null;
      self.safeMode = false;
      self.tok = res.t || '';
      // a downloaded file: the server read its sound tracks already (there is no token to ask with)
      if (!self.tok && res.probe) {
        self.probe = res.probe;
        if (res.probe.dur) self.dur = res.probe.dur;
        var pa0 = res.probe.audio || [];
        var def0 = pa0.find(function (a) { return a.def; }) || pa0[0];
        if (def0) self.audioIdx = def0.i; // the file's default track is what plays
      }
      self.si = 0;
      if (!self.sources.length) return self.fail('Ingen ström hittades');
      self.prepAir();
      var go = function () { if (req !== self.reqId) return; self.waitStart = false; self.startSource(self.start); };
      // converted playback: read the tracks first (the server already did, so it's instant), so the chosen
      // audio language goes into the first request instead of restarting the conversion a moment later
      self.waitStart = !!self.tok && self.sources[0].kind === 'remux';
      if (self.tok) {
        NS.api.probe(self.tok).then(function (p) {
          if (req !== self.reqId) return;
          self.probe = p;
          if (p.dur) self.dur = p.dur;
          // the file's default sound track (not always the first): what plays directly, and what the converter starts with
          var di = (p.audio || []).findIndex(function (a) { return a.def; });
          if (di > 0 && (self.waitStart || self.kind !== 'remux')) self.audioIdx = p.audio[di].i;
          self.autoTracks();
          self.renderButtons();
          if (self.waitStart) go();
        }).catch(function () { if (self.waitStart) go(); });
      }
      if (self.waitStart) setTimeout(function () { if (self.waitStart) go(); }, 4000);
      else go();
    }).catch(function (e) { if (req === self.reqId) { self.recBlock = e && e.status === 409 && /spelas in/.test(e.message || ''); self.fail(e.message); } });
  };

  /** hls.js or mpegts.js lets go of the video and closes its connection; the video element itself is left alone (AirPlay). */
  Player.prototype.dropEngine = function () {
    if (this.hls) { try { this.hls.destroy(); } catch (e) { /* ignore */ } this.hls = null; }
    if (this.mp) { try { this.mp.pause(); this.mp.unload(); this.mp.detachMediaElement(); this.mp.destroy(); } catch (e) { /* ignore */ } this.mp = null; }
  };
  Player.prototype.teardown = function () {
    var v = this.video;
    this.dropEngine();
    if (this.holdAt || this.live) { this.holdAt = 0; this.dryN = 0; v.playbackRate = 1; }
    try { v.pause(); } catch (e) { /* ignore */ }
    v.removeAttribute('src');
    // a left-over AirPlay <source> would otherwise be loaded by load() below: a second stream nobody watches
    [].slice.call(v.querySelectorAll('source')).forEach(function (s) { s.remove(); });
    try { v.load(); } catch (e) { /* ignore */ }
  };

  /**
   * Safari's own HLS player on iPhone/iPad: for live TV only (AirPlay to the TV needs it from the start there). Films,
   * series and the archive play in Norrsken's player (hls.js), which keeps far more ahead: Safari's own stalled on
   * converted films with nothing buffered while the server was well ahead. The AirPlay button ("Spela på tv") moves a
   * film to Safari's own player before the TV is picked.
   */
  Player.prototype.iosOwn = function () { return this.live && NS.iosNative(this.video); };
  /**
   * Live on iPhone/iPad passes through the server (so AirPlay to the TV gets the picture), but only through its memory:
   * nothing is recorded. To the viewer it is plain live TV – no "spelas in", no timeline. A pause starts a real pause
   * recording, as on every other screen.
   */
  Player.prototype.relay = function () { return this.relayOf(this.tshift); };

  /**
   * A live channel that stops again and again while playing straight from the provider (their sport channels send in
   * bursts): from the second stop within a few minutes it goes through the server instead – the server reads the
   * channel without pause and hands the screen a steady stream with picture in hand – and the channel is remembered.
   */
  Player.prototype.liveStall = function () {
    if (!this.live || !this.played || this.relay() || this.tshift || this.video.paused || !this.item || this.item.t === 'catchup') return;
    if (Date.now() - (this.srcStart || 0) < 8000) return; // starting up is not a stall
    var now = Date.now();
    this.stalls = (this.stalls || []).filter(function (t) { return now - t < 180e3; });
    this.stalls.push(now);
    if (this.stalls.length < 2 || NS.steadyLive(this.item)) return;
    NS.steadyLearn(this.item);
    this.stalls = [];
    NS.diag('stabil live: ' + (this.item.n || '') + ' hackade – spelas via servern från nu');
    NS.toast('Kanalen hackade – spelar den via servern för jämnare bild', 'info');
    this.startSource(0);
  };

  Player.prototype.startSource = function (at) {
    var self = this;
    // an error on the screen: nothing starts behind it, whoever asks ("Försök igen", another channel: hideError first)
    if (this.suspended || this.errShown) return;
    // iPhone/iPad and a live channel sent as MPEG-TS: play the server's HLS of it in Safari's own player from the
    // start, so AirPlay to a TV gets the picture without switching source (which ends AirPlay on those TVs)
    if (this.live && !this.tshift && this.item.t !== 'catchup' && !this.iosLiveOff && (this.share || this.onTv || NS.iosNative(this.video) || NS.steadyLive(this.item))) {
      // every live channel, also one the provider sends as HLS: handed the provider's own address over AirPlay the
      // Philips TV went on and straight off again (log 12 Nov); the server's recording is the form it plays
      var c0 = this.sources && this.sources[this.si];
      if (c0) { this.airEnd(); this.iosLive(); return; } // (what AirPlay had on the server for the channel before)
    }
    if (this.live && this.tshift && this.tshift.url) {
      var ts = this.tshift;
      if (ts.match) {
        if (ts.edge) { ts.edge = false; this.buffering(true); this.matchEdge(ts); return; }
        this.startRec(ts.playing ? this.video.currentTime || ts.pos || 0 : ts.pos || 0);
        return;
      }
      var at0 = (ts.playing && this.video.currentTime) || ts.pos || 0;
      ts.playing = true;
      this.startRec(at0); return;
    }
    if (this.item.t === 'catchup') {
      // the archive URL is fixed to its start time: a retry/reload asks for a new one at the current position
      // (moving on to the next source of the same request is fine; reloading the same one is not)
      if (!this._cuFresh && this.si === this._cuSi) {
        var pos = this.cur();
        if (this.cuMax() - pos < 60 && this.cuLiveNow()) { this.toLive(); return; }
        this.play(this.item, pos);
        return;
      }
      this._cuFresh = false;
    }
    if (this.onTv) this.airPick();
    if (this.item.t === 'catchup') this._cuSi = this.si;
    var src = this.sources[this.si];
    var v = this.video;
    this.airEnd(); // (also its stream on the server: this one takes over)
    this.airNative = !!this.onTv; // the next episode, another channel or sound track: the TV goes on getting a picture
    this.airUrl = ''; // a converted film sets its own below; a live channel uses the add-on's address of the channel
    clearTimeout(this.airT);
    this.teardown();
    this.kind = src.kind;
    this.netRetry = 0;
    this.mediaRetry = 0;
    this.played = false;
    this.srcStart = Date.now();
    this.lastMove = Date.now();
    this.pendingSeek = 0;
    at = at || 0;
    if (src.kind === 'hls') {
      // "Tv:ns egen spelare" chosen in the player settings: the screen's own HLS instead of hls.js
      var ownHls = (NS.store.get('engine', '') === 'native' || this.iosOwn() || this.airNative) && v.canPlayType('application/vnd.apple.mpegurl');
      if (window.Hls && window.Hls.isSupported() && !ownHls) {
        var hls = this.hls = new window.Hls({
          enableWorker: true, lowLatencyMode: false, backBufferLength: 30, maxBufferLength: 40, maxMaxBufferLength: 120,
          maxBufferHole: 1, liveSyncDurationCount: 4, liveMaxLatencyDurationCount: 12, startFragPrefetch: true,
          manifestLoadingTimeOut: 15000, fragLoadingTimeOut: 30000, abrEwmaDefaultEstimate: 4000000,
          manifestLoadingMaxRetry: src.direct ? 0 : 3, levelLoadingMaxRetry: 4, fragLoadingMaxRetry: 6,
          startPosition: !this.live && at > 0 ? at : -1, capLevelToPlayerSize: true
        });
        hls.on(window.Hls.Events.ERROR, function (ev, d) { self.onHlsError(d); });
        hls.on(window.Hls.Events.MANIFEST_PARSED, function () { self.playPromise(); });
        hls.on(window.Hls.Events.SUBTITLE_TRACKS_UPDATED, function () { self.autoTracks(); });
        hls.on(window.Hls.Events.AUDIO_TRACKS_UPDATED, function () { self.autoTracks(); });
        hls.on(window.Hls.Events.MEDIA_ATTACHED, function () { if (self.hls === hls) self.addAirSource(); });
        hls.loadSource(src.url);
        hls.attachMedia(v);
        return;
      }
      if (v.canPlayType('application/vnd.apple.mpegurl')) { this.kind = 'native'; this.pendingSeek = at; v.src = this.tvUrl(src.url); this.playPromise(); return; }
      return this.next('HLS stöds inte');
    }
    if (src.kind === 'ts') {
      if (window.mpegts && window.mpegts.isSupported()) {
        var mp = this.mp = window.mpegts.createPlayer({ type: 'mpegts', isLive: true, url: new URL(src.url, location.href).href }, { // absolute: the worker that fetches it has no page address to resolve "/px/…" against
          enableWorker: true, lazyLoad: false, enableStashBuffer: true, stashInitialSize: 1024 * 1024,
          liveBufferLatencyChasing: false, autoCleanupSourceBuffer: true, autoCleanupMaxBackwardDuration: 60, autoCleanupMinBackwardDuration: 30
        });
        mp.on(window.mpegts.Events.ERROR, function (t, d) { if (src.direct && !self.played) NS.directBad.ts = true; self.next('Strömfel: ' + (d || t)); });
        mp.attachMediaElement(v);
        mp.load();
        this.playPromise();
        return;
      }
      return this.next('MPEG-TS stöds inte');
    }
    if (src.kind === 'remux') {
      this.startRemux(at);
      if (this.sub && this.sub.kind === 'ff') this.startSubs(this.sub.i, at);
      return;
    }
    // the film's own subtitles come out of the server's conversion (one read of the file, one provider connection)
    if (this.sub && this.sub.kind === 'ff' && this.toRemux(at)) return;
    // plain file
    this.pendingSeek = at;
    v.src = this.tvUrl(src.url);
    this.playPromise();
  };
  /** While AirPlay is on: an address the TV can fetch itself (not Home Assistant's menu, which needs a login). */
  Player.prototype.tvUrl = function (u) { return this.airNative ? this.lanify(u) || u : u; };
  /** While AirPlay is on: the source a TV can fetch and play by itself – HLS from the server rather than a raw stream or file. */
  Player.prototype.airPick = function () {
    var self = this, now = (this.sources || [])[this.si], better = -1;
    if (!now || now.kind === 'remux' || now.kind === 'hls') return;
    ['remux', 'hls'].forEach(function (k) {
      for (var i = self.si + 1; better < 0 && i < self.sources.length; i++) if (self.sources[i].kind === k && !self.sources[i].direct) better = i;
    });
    if (better >= 0) this.si = better;
  };
  /** Play through the server's conversion from `at` (for the film's own subtitles). False when there is none. */
  Player.prototype.toRemux = function (at) {
    var ri = (this.sources || []).findIndex(function (s) { return s.kind === 'remux'; });
    if (ri < 0 || ri === this.si) return false;
    this.si = ri;
    this.startSource(at);
    return true;
  };

  /** Converted playback: an HLS stream from the server, starting at `at` seconds into the film. */
  Player.prototype.startRemux = function (at) {
    var self = this, v = this.video;
    var src = this.sources[this.si];
    this.offset = at || 0;
    this.rxFrom = 0; // the server keeps the film from here on (seconds after offset); what is older was removed
    var url = NS.remuxUrl(src.url, this.offset, this.audioIdx, this.safeMode);
    // during AirPlay Safari's own player keeps going (a new sound track or position too): hls.js would send only sound
    if (window.Hls && window.Hls.isSupported() && !this.airNative && !this.iosOwn()) {
      // 4K is uneven: action scenes need two to three times the average. hls.js stops filling at 60 MB by default,
      // only 10–20 s of 4K, so a slow stretch from the provider empties it. Phones and computers keep far more ahead
      // (the TV has less memory: it keeps the default).
      var bigBuf = document.documentElement.classList.contains('m') || !/Titan|SmartTV|Web0S|webOS|Tizen|VIDAA|\bTV\b/i.test(navigator.userAgent);
      var hls = this.hls = new window.Hls({
        enableWorker: true, startPosition: 0, maxBufferLength: bigBuf ? 120 : 60, maxMaxBufferLength: bigBuf ? 300 : 180, backBufferLength: bigBuf ? 90 : 30, // a short jump back never needs the server
        maxBufferSize: bigBuf ? (/iPhone|iPad/.test(navigator.userAgent) ? 200 : 400) * 1000 * 1000 : 60 * 1000 * 1000,
        manifestLoadingTimeOut: 60000, manifestLoadingMaxRetry: 1, levelLoadingTimeOut: 30000, fragLoadingTimeOut: 60000,
        liveSyncDurationCount: 9999, liveDurationInfinity: false
      });
      hls.on(window.Hls.Events.ERROR, function (ev, d) { self.onHlsError(d); });
      hls.on(window.Hls.Events.MANIFEST_PARSED, function () { self.playPromise(); });
      // how fast segments reach this device (the server side is measured in the add-on log)
      var fl = { n: 0, bytes: 0, ms: 0, slow: 0 };
      hls.on(window.Hls.Events.FRAG_LOADED, function (ev, d) {
        try {
          var st = d.frag.stats || d.stats || {};
          var ms = (st.loading && st.loading.end - st.loading.start) || (st.tload - st.trequest) || 0;
          var by = st.total || st.loaded || 0;
          fl.n++; fl.bytes += by; fl.ms += ms;
          if (ms > (d.frag.duration || 4) * 1000) fl.slow++;
          if (fl.n === 3 || fl.n % 20 === 0) NS.diag('bitar ' + fl.n + ': ' + (fl.bytes * 8 / Math.max(1, fl.ms) / 1000).toFixed(1) + ' Mbit/s till enheten, ' + fl.slow + ' långsammare än realtid, buffert ' + Math.round((function () { try { return v.buffered.end(v.buffered.length - 1) - v.currentTime; } catch (e) { return 0; } })()) + ' s');
        } catch (e) { /* ignore */ }
      });
      this.airUrl = url;
      // iPhone/iPad (ManagedMediaSource): hls.js clears all <source> children and turns remote playback off when it
      // attaches, so the plain HLS source for AirPlay has to be added after that, next to hls.js's own source
      hls.on(window.Hls.Events.MEDIA_ATTACHED, function () { if (self.hls === hls) self.addAirSource(); });
      hls.loadSource(url);
      hls.attachMedia(v);
      return;
    }
    v.src = this.tvUrl(url);
    this.airUrl = url;
    this.playPromise();
  };

  /**
   * The address an Apple TV gets for AirPlay. It fetches the stream itself, so: the add-on's own address (not the
   * provider's, which may refuse it), and the network address instead of Home Assistant's menu (needs a login).
   */
  Player.prototype.airSrc = function () {
    if (!this.live && this.airBase) {
      // a film: the best version (4K when there is one), with a picture and sound for a big screen
      var caps = 'hevc,hevc10,ac3,eac3' + (NS.store.get('airAudio', 'eac3') === 'flac' ? ',flac' : '');
      var u0 = this.airBase + '&ss=' + Math.floor(this.airBaseSame ? this.cur() : this.cur()) + '&a=' + (this.airBaseSame ? this.audioIdx || 0 : 0) + '&caps=' + caps;
      return this.lanify(u0);
    }
    var cur = this.sources && this.sources[this.si];
    var via = this.sources && this.sources.find(function (x) { return x.kind === 'hls' && !x.direct; });
    var src = this.airUrl || (via && via.url) || (cur && cur.url) || '';
    return this.lanify(src);
  };
  /** Home Assistant's menu (ingress) → the add-on's network address, which an Apple TV or a TV can reach. */
  Player.prototype.lanify = function (src) {
    if (/\/api\/hassio_ingress\//.test(src)) {
      var lan = NS.status && NS.status.lan;
      if (!lan) return '';
      src = src.replace(/^(https?:\/\/[^/]+)?\/api\/hassio_ingress\/[\w-]+/, lan);
    }
    return src ? new URL(src, location.href).href : '';
  };
  /** A film in Safari: find its best version ahead of time, so the AirPlay button can hand it over at once. */
  Player.prototype.prepAir = function () {
    var self = this, it = this.item;
    this.airBase = '';
    if (!window.WebKitPlaybackTargetAvailabilityEvent || this.live || (it.t !== 'movie' && it.t !== 'episode')) return;
    var useOwn = function () {
      var rx = (self.sources || []).find(function (x) { return x.kind === 'remux'; });
      if (rx && self.item === it) { self.airBase = rx.url; self.airBaseSame = true; self.airQ = it.q || ''; }
    };
    if (it.t !== 'movie') { useOwn(); return; }
    NS.api.info('movie', it.id).then(function (d) {
      var vs = (d && d.versions) || [];
      var best = vs[0];
      if (!best || best.id === it.id) { useOwn(); return; }
      return NS.api.get('api/stream/movie/' + encodeURIComponent(best.id) + '?caps=' + NS.caps + (best.ext ? '&ext=' + best.ext : '') + '&air=1', 20000).then(function (r) { // air=1: only the address, nothing is stopped
        var rx = (r.sources || []).find(function (x) { return x.kind === 'remux'; });
        if (!rx || self.item !== it) { useOwn(); return; }
        self.airBase = rx.url; self.airBaseSame = false; self.airQ = best.q || ''; self.airTok = r.t || '';
        if (self.hls) self.addAirSource();
      });
    }).catch(useOwn);
  };

  /** With hls.js in Safari: a plain HLS <source> after hls.js's own, which is what AirPlay (also the system's own button) hands to the Apple TV. */
  Player.prototype.addAirSource = function () {
    var v = this.video;
    if (!window.WebKitPlaybackTargetAvailabilityEvent || !this.hls) return;
    var src = this.airSrc();
    if (!src) return;
    try {
      v.disableRemotePlayback = false;
      v.setAttribute('x-webkit-airplay', 'allow');
      var el = v.querySelector('source.air') || document.createElement('source');
      el.className = 'air'; el.type = 'application/x-mpegURL'; el.src = src;
      if (!el.parentNode) v.appendChild(el);
    } catch (e) { /* ignore */ }
  };

  /**
   * AirPlay (iPhone/iPad/Mac Safari). Through hls.js (ManagedMediaSource) Safari only sends the sound, so switch
   * to Safari's own HLS player first: it hands the stream's address to the Apple TV, which then fetches the picture
   * itself. Back to hls.js when AirPlay ends (or if no Apple TV was picked).
   */
  Player.prototype.airplay = function () {
    var self = this, v = this.video;
    if (!v.webkitShowPlaybackTargetPicker) { NS.toast('AirPlay finns i Safari på iPhone, iPad och Mac', 'info'); return; }
    try {
      // live TV played through mpegts.js (Media Source) on the phone: AirPlay would get only the sound. Pick the TV
      // now (Safari wants the tap), and hand it the server's own HLS of the channel as soon as it is there.
      if (this.airNeedsHls()) { NS.diag('AirPlay: live via mpegts – byter till serverns HLS'); this._airLiveAt = 0; this.airLiveHls(); v.webkitShowPlaybackTargetPicker(); return; }
      if (!this.airToNative()) return;
      v.webkitShowPlaybackTargetPicker();
    } catch (e) { NS.toast('AirPlay gick inte att starta', 'info'); }
  };
  /**
   * Hand AirPlay a plain address the TV fetches itself: through hls.js (Media Source) Safari sends only the sound.
   * Used by the AirPlay button and when AirPlay is switched on elsewhere (the phone's control centre). False: no address.
   */
  Player.prototype.airToNative = function () {
    var self = this, v = this.video;
    var ss = Math.floor(this.cur()); // airSrc() starts the film's own address here
    var src = this.airSrc();
    // live at (or near) the end of a recording: the TV gets the edge playlist and starts there, instead of loading
    // the recording from its first piece and being told to seek
    var nearEnd = false;
    try { nearEnd = this.live && v.seekable.length > 0 && v.seekable.end(v.seekable.length - 1) - v.currentTime < 45; } catch (e) { /* ignore */ }
    // a recording (live, a paused channel, a match from its start): the TV always gets it as an ordinary live playlist
    // with the whole recording in it (live.m3u8) – the only form the Philips TV played (/airtest, 12 Nov). Behind
    // live, the TV is moved to our spot once it plays; its own remote can rewind all the way back.
    if (this.live) src = this.airList(src);
    if (!src) { NS.toast('AirPlay: öppna Norrsken på tv-adressen (http://…:8787), inte från Home Assistant-menyn', 'info'); return false; }
    // Safari already plays the recording itself (live on iPhone/iPad): give it the live playlist before the TV is picked
    if (this.live && !this.hls && !this.airNative && /\/live\.m3u8/.test(src) && v.currentSrc !== src) {
      var at0 = v.currentTime || 0;
      this.airNative = true;
      v.src = src;
      if (!nearEnd && at0 > 1) { var sk0 = function () { v.removeEventListener('loadedmetadata', sk0); try { v.currentTime = at0; } catch (e) { /* ignore */ } }; v.addEventListener('loadedmetadata', sk0); }
      this.playPromise();
      clearTimeout(this.airT);
      this.airT = setTimeout(function () { if (self.airNative && !v.webkitCurrentPlaybackTargetIsWireless) self.airBack(); }, 120000);
      return true;
    }
    if ((this.hls || (this.airBase && !this.live)) && !this.airNative) {
      var rel = this.airBase ? 0 : v.currentTime || 0; // the film's own address already starts at the spot
      if (this.airBase && this.tok) { try { var su = 'rx/stop?t=' + encodeURIComponent(this.tok); if (navigator.sendBeacon) navigator.sendBeacon(su); } catch (e) { /* ignore */ } }
      if (this.airBase && !this.airBaseSame && this.airQ) NS.toast('AirPlay i ' + this.airQ, 'info');
      if (this.hls) { try { this.hls.destroy(); } catch (e) { /* ignore */ } }
      this.hls = null;
      this.airNative = true;
      [].slice.call(v.querySelectorAll('source')).forEach(function (s) { s.remove(); });
      v.disableRemotePlayback = false;
      v.setAttribute('x-webkit-airplay', 'allow');
      v.src = src;
      if (this.airBase && !this.live) { this.kind = 'remux'; this.offset = ss; this.airWatch(ss); } // the time shown stays the film's
      var seek = function () { v.removeEventListener('loadedmetadata', seek); if (rel > 1 && !nearEnd && (!self.live || self.tshift)) { try { v.currentTime = rel; } catch (e) { /* ignore */ } } };
      v.addEventListener('loadedmetadata', seek);
      this.playPromise();
      clearTimeout(this.airT);
      this.airT = setTimeout(function () { if (self.airNative && !v.webkitCurrentPlaybackTargetIsWireless) self.airBack(); }, 120000);
    }
    return true;
  };
  /** A recording's playlist in the form an AirPlay TV plays (an ordinary live playlist; v: which viewer it is). */
  Player.prototype.airList = function (src) {
    if (!/\/(mrec|pause)\/[^/]+\/index\.m3u8/.test(src || '')) return src;
    return src.replace(/index\.m3u8(\?[^#]*)?/, function (m, qs) { var w = /[?&]v=(\w+)/.exec(qs || ''); return 'live.m3u8' + (w ? '?v=' + w[1] : ''); });
  };
  /**
   * AirPlay went on or off. "Off" can come for a moment while the TV loads something new (the next episode, another
   * channel, a TV that is not an Apple TV): it is over only when it is still off a while later.
   */
  Player.prototype.airState = function (on) {
    var self = this, v = this.video;
    clearTimeout(this.tvT);
    if (on) {
      this.onTv = true;
      clearTimeout(this.airT);
      if (this.errShown) return;
      if (this.airNeedsHls()) this.airLiveHls();
      else if (!this.airNative && this.hls) this.airToNative(); // also when AirPlay was started from the phone's control centre or Safari's own button
      else if (!this.airNative && this.live && this.tshift && this.tshift.url) { if (this.relay()) this.airNative = true; else this.airToNative(); } // a recording from its start is a form the TV does not play
      return;
    }
    if (!this.onTv && !this.airNative) return;
    var check = function () {
      if (v.webkitCurrentPlaybackTargetIsWireless || self.dead) return;
      if (!self.played && !self.errShown && Date.now() - (self.srcStart || 0) < 25000) { self.tvT = setTimeout(check, 3000); return; } // still loading
      self.onTv = false;
      if (self.airNative) self.airBack();
    };
    this.tvT = setTimeout(check, 8000);
  };
  /** Live TV the phone plays through Media Source (mpegts.js) or a raw stream the TV can't take over: needs an HLS. */
  Player.prototype.airNeedsHls = function () {
    if (!this.live || this.airNative || this.item.t === 'catchup' || (this.tshift && this.tshift.url)) return false;
    return !!this.mp || !!this.hls || this.kind !== 'native'; // (hls.js here: the provider's own list, which the Philips TV went off on)
  };
  /**
   * The channel as HLS from the server (its pause recording: fragmented MP4 the TV fetches itself; on the favourite's
   * match channel that is the match recording), played by Safari itself so AirPlay sends the picture too.
   */
  Player.prototype.airLiveHls = function () {
    var self = this, v = this.video, item = this.item;
    if (this.errShown || this._airLiveBusy || Date.now() - (this._airLiveAt || 0) < 60000) return; // once a minute: never a loop
    if (!this.lanify('/pause/x/live.m3u8')) { NS.toast('AirPlay: öppna Norrsken på tv-adressen (http://…:8787), inte från Home Assistant-menyn', 'info'); return; }
    this._airLiveBusy = true;
    this._airLiveAt = Date.now();
    // this screen's own connection to the channel closes before the server opens one: the account may allow only one
    var had = !!this.mp || !!this.hls;
    this.dropEngine();
    NS.api.post('api/pause/start' + NS.pq(), { id: item.id, live: true }).then(function (r) { // through memory only: nothing is recorded
      self._airLiveBusy = false;
      if (self.item !== item || self.airNative || self.suspended || self.dead || self.errShown) { if (!r.match) NS.api.post('api/pause/' + r.id + '/stop', {}).catch(function () {}); return; }
      self.dropEngine(); // (a watchdog may have started this screen's own again meanwhile)
      var src = self.airList(self.lanify(r.url)); // the ordinary live playlist: the form an AirPlay TV plays
      self.airNative = true;
      self.airPause = r.id;
      self.airUrl = r.url;
      [].slice.call(v.querySelectorAll('source')).forEach(function (x) { x.remove(); });
      v.disableRemotePlayback = false;
      v.setAttribute('x-webkit-airplay', 'allow');
      v.src = src;
      // the recording may be older than now (the match from its start): go to its live end
      var edge = function () { v.removeEventListener('loadedmetadata', edge); try { if (v.seekable.length && v.seekable.end(0) > 20) v.currentTime = v.seekable.end(0) - 8; } catch (e) { /* ignore */ } };
      v.addEventListener('loadedmetadata', edge);
      self.playPromise();
      NS.diag('AirPlay: live som HLS från servern (' + (r.max || '?') + ' min)');
      clearTimeout(self.airT);
      self.airT = setTimeout(function () { if (self.airNative && !v.webkitCurrentPlaybackTargetIsWireless) self.airBack(); }, 120000);
    }).catch(function (e) { self._airLiveBusy = false; NS.diag('AirPlay: kunde inte göra HLS av kanalen: ' + (e && e.message)); NS.toast('AirPlay: ' + ((e && e.message) || 'kanalen gick inte att skicka'), 'info'); if (had && self.item === item && !self.dead && !self.suspended && !self.mp && !self.hls) self.startSource(0); });
  };

  /**
   * 4K over AirPlay that can't keep up (the conversion on the server slower than the film, or the TV stopping to
   * load again and again): carry on in the version the phone played, from the same spot.
   */
  Player.prototype.airWatch = function (ss) {
    var self = this, v = this.video, t0 = Date.now();
    var big = !this.airBaseSame && this.airTok; // a bigger version than the phone's
    clearInterval(this.airWT);
    this.airStalls = [];
    if (!this._airWait) {
      this._airWait = function () {
        if (!self.airNative || !self.airWatching) return;
        var now = Date.now();
        self.airStalls = self.airStalls.filter(function (t) { return now - t < 60000; });
        self.airStalls.push(now);
      };
      v.addEventListener('waiting', this._airWait);
    }
    this.airWatching = !!big;
    if (!big) return;
    this.airWT = setInterval(function () {
      if (!self.airNative) { clearInterval(self.airWT); self.airWatching = false; return; }
      var el = Date.now() - t0;
      if (self.airStalls.length >= 3 && el > 15000) { self.airDown('stannar för att ladda'); return; }
      if (el < 20000) return;
      NS.api.get('rx/stat?t=' + encodeURIComponent(self.airTok)).then(function (st) {
        if (!self.airWatching) return;
        if (st && st.out > 20 && st.speed > 0 && st.speed < 1.1 && !st.done) self.airDown('servern får bara ' + st.speed.toFixed(2) + '× från leverantören');
        else if (el > 120000) { clearInterval(self.airWT); self.airWatching = false; } // two minutes fine: it keeps up
      }).catch(function () {});
    }, 5000);
  };
  Player.prototype.airDown = function (why) {
    var v = this.video;
    clearInterval(this.airWT);
    this.airWatching = false;
    var pos = Math.floor(this.cur());
    var rx = (this.sources || []).find(function (x) { return x.kind === 'remux'; });
    var file = (this.sources || []).find(function (x) { return x.kind === 'file' && !x.direct; }) || (this.sources || []).find(function (x) { return x.kind === 'file'; });
    var caps = 'hevc,hevc10,ac3,eac3' + (NS.store.get('airAudio', 'eac3') === 'flac' ? ',flac' : '');
    var url = rx ? this.lanify(rx.url + '&ss=' + pos + '&a=' + (this.audioIdx || 0) + '&caps=' + caps) : file ? this.lanify(file.url) : '';
    if (!url) return;
    try { var su = 'rx/stop?t=' + encodeURIComponent(this.airTok); if (navigator.sendBeacon) navigator.sendBeacon(su); } catch (e) { /* ignore */ }
    NS.diag('AirPlay: ' + (this.airQ || 'den större versionen') + ' hinner inte (' + why + '), fortsätter i mobilens version vid ' + pos + ' s');
    NS.toast((this.airQ || 'Den större versionen') + ' hinner inte laddas – AirPlay fortsätter i ' + (this.item.q || 'standardversionen'), 'info');
    this.airBase = '';
    v.src = url;
    if (rx) { this.kind = 'remux'; this.offset = pos; }
    else { this.kind = 'file'; this.offset = 0; var sk = function () { v.removeEventListener('loadedmetadata', sk); try { v.currentTime = pos; } catch (e) { /* ignore */ } }; v.addEventListener('loadedmetadata', sk); }
    this.playPromise();
  };
  /** AirPlay ended: back to hls.js on the phone, where it was. */
  Player.prototype.airBack = function () {
    if (!this.airNative || this.suspended || this.errShown) return;
    this.airNative = false;
    if (this.live && this.tshift) this.tshift.edge = true; // the TV had the sliding live playlist: back to live here
    this.airEnd();
    this.startSource(this.live ? 0 : this.cur());
  };
  /** Nothing of AirPlay is left that could start or hold a stream by itself: its timers, and its stream on the server. */
  Player.prototype.airEnd = function () {
    this.airNative = false;
    this.airWatching = false;
    clearInterval(this.airWT);
    clearTimeout(this.airT);
    if (this.airPause) { NS.api.post('api/pause/' + this.airPause + '/stop', {}).catch(function () {}); this.airPause = ''; }
  };
  /** The live stream made for AirPlay stopped: another device's turn, or back to playing here. */
  Player.prototype.airLost = function () {
    var self = this, id = this.airPause;
    if (this._airAsk) return;
    this._airAsk = true;
    var here = function () { self._airAsk = false; return self.airPause === id && !self.suspended && !self.dead; };
    NS.api.post('api/pause/' + id + '/alive', {}).then(function () { if (here()) self.airBack(); }).catch(function (e) {
      if (!here()) return;
      if (e && e.data && e.data.taken) self.takenOver(); else self.airBack();
    });
  };
  /** Another device took the provider's one connection: say so, and leave it to that device until someone presses here. */
  Player.prototype.takenOver = function () {
    NS.diag('live: en annan enhet tog över anslutningen');
    this.airEnd(); // nothing of ours is left on the server behind the message
    if (this.tshift) { clearInterval(this.tshift.aliveT); this.endTshift(); }
    this.livePausedAt = 0;
    this.taken = true;
    this.teardown();
    this.buffering(false); // (not fail(): that would try the channel's next address and take the connection back)
    this.showError('En annan enhet började spela, och leverantören skickar bara en ström åt gången');
  };

  Player.prototype.playPromise = function () {
    var self = this, v = this.video;
    var p = v.play();
    if (!p || !p.catch) return;
    p.catch(function (e) {
      if (!e || e.name !== 'NotAllowedError') return;
      // phones and some browsers refuse to start with sound unless you tapped right before: start muted instead
      v.muted = true;
      var p2 = v.play();
      if (p2 && p2.catch) p2.catch(function () { self.tapToPlay(); });
      self.unmuteHint();
    });
  };

  /** Shown when playback started muted: one tap turns the sound on. */
  Player.prototype.unmuteHint = function () {
    var self = this;
    if (this.unmuteEl) return;
    var b = this.unmuteEl = h('button', { class: 'btn focus unmute' }, [NS.icon('sub'), 'Tryck för ljud']);
    b.addEventListener('click', function (e) { e.stopPropagation(); self.video.muted = false; self.video.play(); b.remove(); self.unmuteEl = null; });
    this.el.appendChild(b);
  };

  /** The browser wouldn't start the video at all: show a big play button. */
  Player.prototype.tapToPlay = function () {
    var self = this;
    this.buffering(false);
    if (this.tapEl) return;
    var b = this.tapEl = h('button', { class: 'tap-play' }, NS.icon('play'));
    b.addEventListener('click', function (e) { e.stopPropagation(); self.video.muted = false; self.video.play(); b.remove(); self.tapEl = null; });
    this.el.appendChild(b);
  };

  Player.prototype.onHlsError = function (d) {
    NS.diag('hls-fel ' + d.type + '/' + d.details + (d.fatal ? ' (avbröt)' : '') + (d.response && d.response.code ? ' http ' + d.response.code : ''));
    // the server keeps only a few minutes of a converted film: a jump back past that starts the conversion there
    if (d && this.kind === 'remux' && d.response && d.response.code === 410) { this.rxRestart(this.cur()); return; }
    if (!d || !d.fatal) return;
    var self = this;
    var H = window.Hls;
    var src = this.sources && this.sources[this.si];
    if (src && src.direct && !this.played) { NS.directBad.hls = true; this.next('Direktuppspelning blockerad'); return; }
    if (src && src.kind === 'remux' && !this.safeMode && (d.type === H.ErrorTypes.MEDIA_ERROR || /manifest|buffer/i.test(d.details || ''))) {
      this.safeMode = true; console.log('[norrsken] conversion output not playable, retry fully converted');
      if (this.media && /hevc|h265/i.test(this.media.v || '')) NS.store.set('hevcBad', true);
      var at = this.played ? this.cur() : this.start;
      this.teardown(); this.kind = 'remux'; this.startRemux(at); return;
    }
    if (d.type === H.ErrorTypes.NETWORK_ERROR && this.netRetry < 3) {
      this.netRetry++;
      setTimeout(function () { if (self.hls) self.hls.startLoad(); }, 1000 * this.netRetry);
      return;
    }
    if (d.type === H.ErrorTypes.MEDIA_ERROR && this.mediaRetry < 2) {
      this.mediaRetry++;
      if (this.mediaRetry === 2) this.hls.swapAudioCodec();
      this.hls.recoverMediaError();
      return;
    }
    this.next('Strömmen gick inte att spela (' + d.details + ')');
  };

  /** The conversion again from `t` seconds into the film. */
  Player.prototype.rxRestart = function (t) {
    this.buffering(true);
    this.teardown();
    this.kind = 'remux';
    this.lastMove = Date.now();
    var air = '';
    if (this.airNative && this.airBase && !this.live) { this.offset = t; this.rxFrom = 0; air = this.airSrc(); } // AirPlay plays its own address (the best version)
    if (air) { this.video.src = air; this.playPromise(); } else this.startRemux(t);
    if (this.sub && this.sub.kind === 'ff') this.rebaseSubs(t);
  };
  /** Safari's own player (AirPlay) does not say why a piece is missing: ask the server what it still has. */
  Player.prototype.rxPoll = function () {
    if (this.kind !== 'remux' || this.hls || Date.now() - (this._rxAt || 0) < 9000) return;
    var self = this, url = this.video.currentSrc || this.video.src || '', m = /[?&]t=([^&]+)/.exec(url);
    if (!m) return;
    this._rxAt = Date.now();
    NS.api.get('rx/stat?t=' + m[1]).then(function (st) { if (st && st.from > 0 && url === (self.video.currentSrc || self.video.src || '')) self.rxFrom = st.from; }).catch(function () {});
  };

  /** Try the next source, or give up. */
  Player.prototype.next = function (why) {
    var self = this;
    this.lastErr = why;
    this.shareOr(function () { self.nextSource(why); });
  };
  Player.prototype.nextSource = function (why) {
    if (this.sources && this.si < this.sources.length - 1) {
      var at = this.live ? 0 : this.cur();
      this.si++;
      this.startSource(at);
      return;
    }
    this.fail(why);
  };
  Player.prototype.fail = function (why) {
    if (this.sources && this.si < this.sources.length - 1) return this.next(why);
    this.buffering(false);
    this.showError(why);
  };

  Player.prototype.watchdog = function () {
    var v = this.video;
    this.rxPoll();
    if (this.suspended || this.errShown || !this.sources || this.tapEl) return;
    // never got going on this source: try the next one instead of spinning forever
    // (live straight from the provider: 7 s, not 15 – a working channel shows a picture in a few seconds, and the
    // wait before the server took over was most of a slow start)
    var cs = this.sources && this.sources[this.si];
    var lim = this.kind === 'remux' ? 30000 : this.live && cs && cs.direct && !this.tshift ? 7000 : 15000;
    if (!this.played && Date.now() - (this.srcStart || 0) > lim) {
      console.log('[norrsken] source', this.si, this.kind, 'did not start, trying next');
      this.srcStart = Date.now();
      this.next('Strömmen startade inte');
      return;
    }
    if (v.paused) return;
    if (Date.now() - (this.lastMove || 0) > 25000) {
      // stuck: reload the current source once, then fall back
      if (!this.reloaded) { this.reloaded = true; this.startSource(this.live ? 0 : this.cur()); }
      else { this.reloaded = false; this.next('Strömmen har slutat svara'); }
    } else this.reloaded = false;
  };

  /* ------------------------------------------------------------ time */
  Player.prototype.cur = function () { return (this.kind === 'remux' ? this.offset : 0) + (this.cuOff || 0) + (this.video.currentTime || 0); };
  Player.prototype.duration = function () {
    if (this.item.t === 'catchup') return this.dur || 0;
    if (this.kind !== 'remux') { var d = this.video.duration; if (d && isFinite(d)) return d; }
    return this.dur || 0;
  };
  Player.prototype.seekTo = function (t) {
    this.seekAt = Date.now();
    var d = this.duration();
    t = Math.max(0, d ? Math.min(t, d - 2) : t);
    if (this.item.t === 'catchup') {
      // the archive can't be seeked inside one request: ask the provider for a new start time
      t = Math.min(t, this.cuMax());
      var rel0 = t - this.cuOff;
      var v0 = this.video, inB = false;
      try { for (var j = 0; j < v0.buffered.length; j++) if (rel0 >= v0.buffered.start(j) && rel0 <= v0.buffered.end(j) - 1) inB = true; } catch (e) { /* ignore */ }
      if (inB) { try { v0.currentTime = rel0; } catch (e) { /* ignore */ } } else this.play(this.item, t);
      this.tick();
      return;
    }
    if (this.kind === 'remux') {
      // inside what has already been converted: just move; further away: restart the conversion there
      var rel = t - this.offset;
      var v = this.video, inBuf = false;
      try { for (var i = 0; i < v.seekable.length; i++) if (rel >= v.seekable.start(i) && rel <= v.seekable.end(i) - 1) inBuf = true; } catch (e) { /* ignore */ }
      // also anywhere the server has already converted (it runs far ahead): no restart, no waiting
      if (!inBuf && this.hls && rel >= 0) {
        try {
          var lv = this.hls.levels[Math.max(0, this.hls.currentLevel)];
          if (lv && lv.details && rel < lv.details.totalduration - 2) inBuf = true;
        } catch (e) { /* ignore */ }
      }
      if (inBuf && rel >= 0 && !this.rxGone(rel)) { try { v.currentTime = rel; } catch (e) { /* ignore */ } }
      else this.rxRestart(t);
    } else {
      try { this.video.currentTime = t; } catch (e) { /* ignore */ }
      if (this.sub && this.sub.kind === 'ff' && (t < this.subFrom - 1 || t > this.subLast + 90)) this.startSubs(this.sub.i, t);
    }
    this.tick();
  };

  /** Is this spot (seconds after offset) neither on the device nor on the server any more? (Safari's own player) */
  Player.prototype.rxGone = function (rel) {
    if (this.hls || !this.rxFrom || rel >= this.rxFrom) return false;
    var b = this.video.buffered;
    try { for (var i = 0; i < b.length; i++) if (rel >= b.start(i) && rel <= b.end(i) - 0.5) return false; } catch (e) { /* ignore */ }
    return true;
  };

  Player.prototype.tick = function () {
    if (this.live) return;
    if (this.cuSeek) this.cuCatch();
    var d = this.duration();
    var c = this.scrubbing !== null && this.scrubbing !== undefined ? this.scrubbing : this.cur();
    var pct = d ? Math.min(100, c / d * 100) : 0;
    if (this.osdOn) {
      this.playedEl.style.width = pct + '%';
      this.knob.style.left = pct + '%';
      this.bubble.style.left = pct + '%'; this.bubble.style.setProperty('--p', pct + '%');
      this.bubble.textContent = NS.fmtTime(c);
      this.timesL.textContent = NS.fmtTime(c);
      this.timesR.textContent = d ? '−' + NS.fmtTime(d - c) : '';
      var v = this.video;
      try {
        if (v.buffered.length && d) {
          var end = (this.kind === 'remux' ? this.offset : 0) + v.buffered.end(v.buffered.length - 1);
          this.bufEl.style.width = Math.min(100, end / d * 100) + '%';
        }
      } catch (e) { /* ignore */ }
    }
    // next episode prompt
    if (d > 60 && this.nextEp() && !this.nextDismissed && !this.nextOn && d - this.cur() <= Math.max(25, Math.min(d * 0.04, 90)) && !this.video.paused) this.showNext();
    this.introTick();
  };

  Player.prototype.saveProgress = function (final) {
    if (this.live || !this.sources || this.item.t === 'catchup') return;
    var d = this.duration();
    var c = this.cur();
    if (!d || c < 5) return;
    var it = this.item;
    NS.state.progress[it.k] = { pos: c, dur: d, ts: Date.now() };
    NS.state.dirty = true;
    var s = snap(Object.assign({}, it, { dur: Math.round(d) }));
    NS.api.progress(s, c, d).catch(function () {});
    if (final && d && c / d >= 0.95) delete NS.state.progress[it.k];
  };

  Player.prototype.onEnded = function () {
    if (this.live && this.relay()) { this.recLost(); return; }
    if (this.live && this.tshift) { this.goLive(); return; }
    if (this.live) { var me = this; this.shareOr(function () { me.startSource(0); }); return; }
    if (this.item.t === 'catchup') { this.cuEnded(); return; }
    this.saveProgress(true);
    if (this.nextEp()) this.playNext();
    else this.exit();
  };

  /* ------------------------------------------------------------ episodes */
  Player.prototype.allEps = function () {
    var s = this.series;
    if (!s || !s.seasons) return [];
    var out = [];
    s.seasons.forEach(function (x) { out.push.apply(out, x.eps); });
    return out;
  };
  Player.prototype.nextEp = function () {
    if (this.item.t !== 'episode') return null;
    var all = this.allEps();
    var id = this.item.id;
    var i = all.findIndex(function (e) { return e.id === id; });
    return i >= 0 ? all[i + 1] || null : null;
  };
  Player.prototype.playNext = function (byUser) {
    var self = this;
    var nx = this.nextEp();
    if (!nx) return;
    this.autoCount = byUser ? 0 : (this.autoCount || 0) + 1;
    if (this.autoCount >= 3) {
      // three episodes in a row without touching anything: check that someone is still watching
      this.autoCount = 0;
      this.video.pause();
      this.hideNext();
      NS.confirm({ title: 'Tittar du fortfarande?', text: 'Nästa: ' + NS.epCode(nx) + ' ' + nx.n, buttons: [{ label: 'Fortsätt titta', icon: 'play', value: true }, { label: 'Avsluta', value: false }], cancel: false })
        .then(function (yes) { if (yes) self.playNext(true); else self.exit(); });
      return;
    }
    var c = this.cur(), d = this.duration();
    if (d) NS.api.progress(snap(Object.assign({}, this.item, { dur: Math.round(d) })), Math.max(c, d), d).catch(function () {});
    delete NS.state.progress[this.item.k];
    NS.state.dirty = true;
    var s = this.series;
    this.play(Object.assign({}, nx, { sn: s.n, bd: s.bd }), 0);
  };
  Player.prototype.showNext = function () {
    var self = this;
    var nx = this.nextEp();
    if (!nx) return;
    this.nextOn = true;
    var left = 10;
    var bar = h('i', { style: 'width:0%' });
    var btn = h('div', { class: 'btn focus cd', onclick: function () { self.playNext(true); } }, [NS.icon('play'), 'Spela nu', bar]);
    var credits = h('div', { class: 'btn', onclick: function () { self.nextDismissed = true; self.hideNext(); } }, 'Titta på eftertexterna');
    this.nextBtns = [btn, credits];
    this.nextI = 0;
    this.nextEl.innerHTML = '';
    this.nextEl.appendChild(h('div', { class: 'nl', text: 'Nästa avsnitt' }));
    this.nextEl.appendChild(h('div', { class: 'nt', text: NS.epCode(nx) + '  ' + nx.n }));
    this.nextEl.appendChild(h('div', { class: 'btns' }, [btn, credits]));
    this.nextEl.classList.add('on');
    clearInterval(this.nextT);
    this.nextT = setInterval(function () {
      if (self.video.paused) return; // the countdown waits while paused
      left -= 0.25;
      bar.style.width = Math.min(100, (10 - left) * 10) + '%';
      if (left <= 0) { clearInterval(self.nextT); self.playNext(false); }
    }, 250);
  };
  Player.prototype.hideNext = function () {
    clearInterval(this.nextT);
    this.nextOn = false;
    if (this.nextEl) this.nextEl.classList.remove('on');
  };

  /* ------------------------------------------------------------ OSD */
  Player.prototype.buffering = function (on) {
    var self = this;
    clearTimeout(this.bufT);
    if (on && !this._buffering && this.played) this.noteStall();
    this._buffering = !!on;
    clearTimeout(this.askT);
    if (on) this.askT = setTimeout(function () { if (self.relay()) self.relayAlive(self.tshift); }, 3000); // still loading: is it there at all?
    if (on) this.bufT = setTimeout(function () { self.el.classList.add('buffering'); }, 250);
    else this.el.classList.remove('buffering');
  };

  /**
   * A film that keeps stopping to load (the provider can't send a 4K file as fast as it plays): after the third stop
   * within a minute and a half, go on with a smaller version of the same film from the same spot, if there is one.
   */
  var Q_RANK = { '4K': 4, FHD: 3, HD: 2, SD: 1 };
  Player.prototype.noteStall = function () {
    if (this.live || !this.played || this.item.t !== 'movie' || this.downTried) return;
    if (this.seekAt && Date.now() - this.seekAt < 4000) return; // loading after a jump is not a stall
    var now = Date.now();
    this.stalls = (this.stalls || []).filter(function (t) { return now - t < 90000; });
    this.stalls.push(now);
    if (this.stalls.length >= 3) { this.downTried = true; this.lowerVersion(); }
  };
  Player.prototype.lowerVersion = function () {
    var self = this, it = this.item;
    NS.api.info('movie', it.id).then(function (d) {
      var vs = (d && d.versions) || [];
      var rank = function (v) { return v.q ? Q_RANK[v.q] || 0 : 2; }; // no tag: the ordinary (HD) version
      var cur = vs.find(function (v) { return v.id === it.id; }) || { q: it.q || '4K' };
      var to = vs.find(function (v) { return v.id !== it.id && rank(v) < rank(cur) && rank(v) >= 2; });
      if (!to || self.item !== it) { NS.diag('buffrar ofta, ingen mindre version finns (' + (cur.q || '?') + ')'); return; }
      var name = to.q || 'standardversionen';
      NS.toast((cur.q || 'Den här versionen') + ' hinner inte laddas – byter till ' + name, 'info');
      NS.diag('buffrar ofta: byter ' + (cur.q || '?') + ' → ' + name);
      self.play(Object.assign({}, it, { id: to.id, k: to.k, ext: to.ext, q: to.q }), self.cur());
    }).catch(function () {});
  };

  /** Subtitles move up while the controls are showing, so the buttons never cover them. */
  Player.prototype.liftCues = function () {
    var tr = this.track, line = this.osdOn && !this.live ? -8 : -3;
    if (!tr || !tr.cues) return;
    for (var i = 0; i < tr.cues.length; i++) if (tr.cues[i].line !== line) { try { tr.cues[i].line = line; } catch (e) { /* ignore */ } }
  };
  Player.prototype.showOsd = function (sticky) {
    var self = this;
    if (this.live) sticky = false; // live TV: the controls always leave by themselves after 5 s without a touch
    var was = this.osdOn;
    this.osdOn = true;
    this.el.classList.remove('still');
    if (!was) this.liftCues();
    this.osd.classList.add('on');
    this.tick();
    clearTimeout(this.osdT);
    if (sticky) return;
    this.osdT = setTimeout(function () {
      if (self.video.paused && !self.live) return;
      if (self.scrubbing !== null && self.scrubbing !== undefined) return;
      self.hideOsd(); // also with focus on the buttons: everything leaves after 5 s without a press (the button is remembered)
    }, 5000);
  };
  Player.prototype.hideOsd = function () {
    this.osdOn = false;
    this.liftCues();
    this.osd.classList.remove('on');
    this.el.classList.toggle('still', !!this.livePausedAt); // on a phone the controls carry the pause sign: without them, show it
    if (!this.live) { this.zone = 'bar'; this.paintZone(); }
  };

  Player.prototype.renderTitle = function () {
    var it = this.item;
    this.ttl.innerHTML = '';
    if (this.live) return;
    if (it.t === 'catchup') {
      this.ttl.appendChild(h('b', { text: it.n }));
      this.ttl.appendChild(h('span', { text: it.sn + '  ·  ' + NS.fmtClock(it.cu.start * 1000) + '–' + NS.fmtClock((it.cu.start + it.cu.dur * 60) * 1000) }));
    } else if (it.t === 'episode') {
      this.ttl.appendChild(h('b', { text: it.sn || it.n }));
      this.ttl.appendChild(h('span', { text: NS.epCode(it) + '  ' + it.n }));
    } else {
      this.ttl.appendChild(h('b', { text: it.n }));
      if (it.y) this.ttl.appendChild(h('span', { text: String(it.y) }));
    }
  };

  Player.prototype.renderChan = function () {
    if (!this.live) return;
    var it = this.item;
    var e = NS.epgFor(it.id);
    var c = this.chan;
    c.innerHTML = '';
    var logo = h('div', { class: 'clogo' });
    if (it.img) logo.appendChild(NS.img(it.img, '', function () { logo.appendChild(h('span', { text: it.n })); }));
    else logo.appendChild(h('span', { text: it.n }));
    c.appendChild(logo);
    var info = h('div', { class: 'cinfo' });
    info.appendChild(h('div', { class: 'cname' }, [it.num ? h('span', { class: 'n', text: String(it.num) }) : null, h('span', { text: it.n }), h('span', { class: 'live-dot', text: 'Live' })]));
    var now = e && e.now;
    info.appendChild(h('div', { class: 'cnow', text: now ? now.t : it.n }));
    if (now) {
      var pct = Math.min(100, Math.max(0, (Date.now() - now.s) / (now.e - now.s) * 100));
      info.appendChild(h('div', { class: 'ctime' }, [NS.fmtClock(now.s) + '–' + NS.fmtClock(now.e), NS.progEl(pct)]));
    }
    if (e && e.next) info.appendChild(h('div', { class: 'cnext' }, ['Härnäst ' + NS.fmtClock(e.next.s) + '  ', h('b', { text: e.next.t })]));
    c.appendChild(info);
  };

  Player.prototype.trackOptions = function () {
    var o = { audio: [], subs: [] };
    var hls = this.hls;
    var self = this;
    var pa = this.probe && this.probe.audio || [];
    var chNote = function (n) { return n > 2 ? n === 6 ? '5.1' : n === 8 ? '7.1' : n + ' kanaler' : ''; };
    var nat = this.nativeAudio();
    if (hls && hls.audioTracks && hls.audioTracks.length > 1) {
      o.audio = hls.audioTracks.map(function (t, i) { return { kind: 'hls', i: i, label: t.name || NS.langName(NS.langCode(t.lang)) || 'Ljud ' + (i + 1), code: NS.langCode(t.lang || t.name), on: hls.audioTrack === i }; });
    } else if (nat) {
      // the screen plays the file itself and can switch its sound tracks: instant, no conversion
      var same = pa.length === nat.length;
      o.audio = Array.prototype.map.call(nat, function (t, i) {
        var p = same ? pa[i] : null;
        var code = NS.langCode(p ? p.lang : t.language || t.label);
        var label = p ? p.label + (p.title && p.title !== p.label ? ' – ' + p.title : '') : (NS.langName(code) || t.label || 'Ljud ' + (i + 1));
        return { kind: 'native', i: i, label: label, code: code, note: p ? chNote(p.ch) : '', on: !!t.enabled };
      });
    } else if (pa.length) {
      o.audio = pa.map(function (t) { return { kind: 'ff', i: t.i, label: t.label + (t.title && t.title !== t.label ? ' – ' + t.title : ''), code: NS.langCode(t.lang || t.label), note: chNote(t.ch), on: self.audioIdx === t.i }; });
      // only the converter switches these: without it (a downloaded file in a browser that can't pick tracks) just show what plays
      var canSwitch = (this.sources || []).some(function (s) { return s.kind === 'remux'; });
      if (!canSwitch) { var cur = o.audio.find(function (t) { return t.on; }) || o.audio[0]; o.audio = [cur]; }
      if (o.audio.length === 1) o.audio[0].on = true;
    }
    var sub = this.sub;
    o.subs.push({ kind: 'off', i: -1, label: 'Av', on: !sub });
    if (hls && hls.subtitleTracks && hls.subtitleTracks.length) {
      hls.subtitleTracks.forEach(function (t, i) { o.subs.push({ kind: 'hls', i: i, label: t.name || NS.langName(NS.langCode(t.lang)) || 'Undertext ' + (i + 1), code: NS.langCode(t.lang || t.name), forced: !!t.forced, on: !!sub && sub.kind === 'hls' && sub.i === i }); });
    }
    if (this.probe && this.tok) {
      this.probe.subs.filter(function (s) { return s.text; }).forEach(function (s) {
        o.subs.push({ kind: 'ff', i: s.i, label: s.label + (s.forced ? ' (tvingad)' : '') + (s.title && s.title !== s.label ? ' – ' + s.title : ''), code: NS.langCode(s.lang || s.label), forced: !!s.forced, on: !!sub && sub.kind === 'ff' && sub.i === s.i });
      });
    }
    return o;
  };

  /** The screen's own list of sound tracks, when it has one and it is in charge (a file or HLS played without hls.js). */
  Player.prototype.nativeAudio = function () {
    var at = this.video.audioTracks;
    if (this.hls || !at || at.length < 2 || this.kind === 'remux') return null;
    return at;
  };
  /** Language of the sound that plays now. */
  Player.prototype.curAudioCode = function () {
    var on = this.trackOptions().audio.find(function (t) { return t.on; });
    if (on) return on.code;
    var pa = this.probe && this.probe.audio || [];
    var a = pa.find(function (t) { return t.i === this.audioIdx; }, this) || pa[0];
    return a ? NS.langCode(a.lang || a.label) : '';
  };
  /**
   * The profile's languages: sound as picked last time (kids: Swedish), subtitles in Swedish unless the profile chose
   * something else. Swedish speech needs no Swedish text, except the "forced" kind that only covers foreign lines.
   */
  Player.prototype.autoTracks = function () {
    if (this.autoDone === this.item.k) return;
    var o = this.trackOptions();
    var apref = NS.langCode(NS.pref('audio') || NS.store.get(NS.pkey('audioLang'), '')) || (NS.profile && NS.profile.kids ? 'sv' : '');
    var spref = NS.pref('sub');
    var applied = false;
    if (apref) {
      var a = o.audio.find(function (t) { return t.code === apref; });
      if (a && !a.on) { this.setAudio(a, true); applied = true; }
    }
    if (spref) {
      var speech = (a && a.code) || this.curAudioCode();
      var cands = o.subs.filter(function (t) { return t.kind !== 'off' && t.code === spref; });
      var s = speech === spref ? cands.find(function (t) { return t.forced; }) : (cands.find(function (t) { return !t.forced; }) || cands[0]);
      if (s && !s.on) { this.setSub(s, true); applied = true; }
    }
    if (applied || o.subs.length > 1 || o.audio.length) this.autoDone = this.item.k;
  };

  Player.prototype.renderButtons = function () {
    if (this.live) return;
    var self = this;
    var b = [];
    var opts = this.trackOptions();
    b.push({ id: 'pp', icon: this.video.paused ? 'play' : 'pause', label: this.video.paused ? 'Spela' : 'Pausa' });
    b.push({ id: 'rw', icon: 'rw', label: '10 s' });
    b.push({ id: 'ff', icon: 'ff', label: '10 s' });
    var L = this.trackLabels();
    b.push({ id: 'subs', icon: 'sub', label: L.subOn ? 'Text: ' + L.sub : L.sub }); // "Text: Svenska" / "Ljud: Svenska": the two aren't told apart by the icon alone
    if (L.audioCount > 1 || (L.audioCount && !this.live)) b.push({ id: 'audio', icon: 'audio', label: 'Ljud: ' + L.audio }); // a film always shows its sound
    if (this.nextEp()) b.push({ id: 'next', icon: 'next', label: 'Nästa avsnitt' });
    b.push({ id: 'restart', icon: 'restart', label: 'Från början' });
    if (this.item.t === 'catchup') b.push({ id: 'live', icon: 'live', label: 'Gå till live' });
    b.push({ id: 'settings', icon: 'settings', label: 'Inställningar' });
    if (document.documentElement.classList.contains('m')) {
      // a phone: an icon with a short word under it, so all of them fit in one row
      var short = { pp: this.video.paused ? 'Spela' : 'Paus', rw: '−10 s', ff: '+10 s', subs: 'Text', audio: 'Ljud', next: 'Nästa', restart: 'Början', live: 'Live', settings: 'Mer' };
      b.forEach(function (x) { if (short[x.id]) x.label = short[x.id]; });
    }
    // a touch screen has play and 10 s back/on in the middle of the picture: the row under the bar is for the rest
    if (NS.touch) b = b.filter(function (x) { return x.id !== 'pp' && x.id !== 'rw' && x.id !== 'ff'; });
    this.btns = b;
    this.obtns.innerHTML = '';
    this.btnEls = b.map(function (x, i) {
      var e = h('div', { class: 'btn', onclick: function () { self.bi = i; self.pressBtn(); } }, [NS.icon(x.icon), x.label]);
      self.obtns.appendChild(e);
      return e;
    });
    if (this.bi === undefined || this.bi >= b.length) this.bi = 0;
    this.paintZone();
  };
  Player.prototype.paintZone = function () {
    if (this.live) return;
    var self = this;
    this.bar.classList.toggle('focus', this.zone === 'bar');
    (this.btnEls || []).forEach(function (e, i) { e.classList.toggle('focus', self.zone === 'btns' && i === self.bi); });
  };
  Player.prototype.pressBtn = function () {
    var b = this.btns[this.bi];
    if (!b) return;
    if (b.id === 'pp') { if (this.video.paused) this.playPromise(); else this.video.pause(); var self = this; setTimeout(function () { self.renderButtons(); }, 50); }
    else if (b.id === 'rw') this.seekTo(this.cur() - 10);
    else if (b.id === 'ff') this.seekTo(this.cur() + 10);
    else if (b.id === 'tracks' || b.id === 'subs' || b.id === 'audio') this.openTracks();
    else if (b.id === 'next') this.playNext();
    else if (b.id === 'settings') this.openSettings();
    else if (b.id === 'live') this.toLive();
    else if (b.id === 'restart') { this.seekTo(0); this.zone = 'bar'; this.paintZone(); this.playPromise(); }
  };

  /* ------------------------------------------------------------ scrubbing */
  Player.prototype.scrub = function (dir, repeat) {
    if (this.live) return;
    var d = this.duration();
    if (!d) return;
    this.scrubN = repeat ? (this.scrubN || 0) + 1 : 0;
    var step = this.scrubN > 24 ? 120 : this.scrubN > 12 ? 60 : this.scrubN > 4 ? 30 : 10;
    var base = this.scrubbing !== null && this.scrubbing !== undefined ? this.scrubbing : this.cur();
    this.scrubbing = Math.max(0, Math.min(d - 1, base + dir * step));
    this.bar.classList.add('scrub');
    this.showOsd(true);
    this.tick();
    var self = this;
    clearTimeout(this.scrubT);
    this.scrubT = setTimeout(function () { self.commitScrub(); }, 750);
  };
  Player.prototype.commitScrub = function () {
    clearTimeout(this.scrubT);
    if (this.scrubbing === null || this.scrubbing === undefined) return;
    var t = this.scrubbing;
    this.learnIntro(this.cur(), t);
    this.scrubbing = null;
    this.bar.classList.remove('scrub');
    if (this.nextOn && this.duration() - t > 25) this.hideNext();
    this.seekTo(t);
    this.showOsd();
  };

  /* ------------------------------------------------------------ tracks & subtitles */
  Player.prototype.openTracks = function () {
    var self = this;
    var o = this.trackOptions();
    this.panel = 'tracks';
    this.trItems = [];
    var box = h('div', { class: 'tracks' });
    var add = function (title, list) {
      if (!list.length) return;
      box.appendChild(h('h3', { text: title }));
      list.forEach(function (t) {
        var e = h('div', { class: 'ti', onclick: function () { self.ti = self.trItems.indexOf(t); self.pickTrack(); } }, [h('span', { class: 'chk' }, t.on ? NS.icon('check') : null), t.label, t.note ? h('span', { class: 'note', text: t.note }) : null]);
        t.el = e;
        t.group = title;
        self.trItems.push(t);
        box.appendChild(e);
      });
    };
    add('Ljud', o.audio);
    add('Undertexter', o.subs.length > 1 ? o.subs : []);
    if (!this.trItems.length) box.appendChild(h('p', { class: 'note', style: 'padding:2rem 0;color:var(--text-2)', text: 'Den här strömmen har inga fler ljudspår eller undertexter.' }));
    this.sideR.innerHTML = '';
    this.sideR.appendChild(h('div', { class: 'ph', text: 'Ljud och undertexter' }));
    this.sideR.appendChild(box);
    this.ti = Math.max(0, this.trItems.findIndex(function (t) { return t.on; }));
    this.paintTracks();
    this.sideR.classList.add('on');
    this.hideOsd();
  };
  Player.prototype.paintTracks = function () {
    var self = this;
    this.trItems.forEach(function (t, i) { t.el.classList.toggle('focus', i === self.ti); });
    // a long list (the settings) scrolls so the chosen row is always in view
    var f = this.trItems[this.ti];
    // (only the list itself: scrollIntoView also moved the whole player up while the panel was still sliding in, on a phone)
    var box = f && f.el && f.el.parentNode;
    if (!box || !box.getBoundingClientRect) return;
    var b = box.getBoundingClientRect(), r = f.el.getBoundingClientRect(), pad = Math.min(80, b.height / 5);
    if (r.top < b.top + pad) box.scrollTop -= b.top + pad - r.top;
    else if (r.bottom > b.bottom - pad) box.scrollTop += r.bottom - (b.bottom - pad);
  };
  Player.prototype.pickTrack = function () {
    var t = this.trItems[this.ti];
    if (!t) return;
    if (t.act) { t.act(); return; }
    if (t.group === 'Ljud') {
      if (t.on) { this.closePanel(); return; } // already playing: no restart of the conversion
      this.setAudio(t);
      if (t.code) NS.setPref('audio', t.code);
      // foreign speech and no subtitles on: the profile's subtitle language comes on, as it does at the start
      var spref = NS.pref('sub');
      if (spref && t.code && t.code !== spref && (!this.sub || this.sub.forced)) {
        var s = this.trackOptions().subs.find(function (x) { return x.kind !== 'off' && x.code === spref && !x.forced; });
        if (s) { this.setSub(s, true); this.sub.auto = true; }
      } else if (spref && t.code === spref && this.sub && this.sub.auto) this.setSub({ kind: 'off' }, true); // back to own language: off again
    }
    else { this.setSub(t); NS.setPref('sub', t.kind === 'off' ? '' : t.code || ''); }
    this.closePanel();
    this.paintTrackBtns();
    if (!this.live) this.renderButtons();
  };
  Player.prototype.setAudio = function (t, silent) {
    var self = this;
    if (t.kind === 'hls' && this.hls) { this.hls.audioTrack = t.i; if (!silent) NS.toast('Ljud: ' + t.label, 'sub'); return; }
    if (t.kind === 'native') {
      var at = this.nativeAudio();
      if (at) {
        for (var j = 0; j < at.length; j++) at[j].enabled = j === t.i;
        this.audioIdx = (this.probe && this.probe.audio[t.i]) ? this.probe.audio[t.i].i : t.i;
        if (!silent) NS.toast('Ljud: ' + t.label, 'sub');
        // some TVs list the tracks but keep playing the first one: then let the server pick the track instead
        setTimeout(function () {
          var at2 = self.nativeAudio();
          if (at2 && at2[t.i] && !at2[t.i].enabled && self.probe && self.probe.audio.length > 1) self.setAudio({ kind: 'ff', i: self.audioIdx, label: t.label }, true);
        }, 1500);
        return;
      }
      if (!this.probe || !this.probe.audio[t.i]) return;
      t = { kind: 'ff', i: this.probe.audio[t.i].i, label: t.label };
    }
    if (t.kind !== 'ff') return;
    this.audioIdx = t.i;
    // switching audio in a container the browser plays natively needs the remuxer
    var ri = this.sources.findIndex(function (s) { return s.kind === 'remux'; });
    if (ri < 0) { if (!silent) NS.toast('Ljudspåret kan inte bytas här: servern saknar ffmpeg', 'info'); return; }
    if (this.waitStart) { this.si = ri; return; } // not started yet: the first start uses this track
    var at = this.cur();
    this.si = ri;
    this.startSource(at);
    if (!silent) NS.toast('Ljud: ' + t.label, 'sub');
  };
  Player.prototype.setSub = function (t, silent) {
    this.stopSubs();
    if (this.hls) this.hls.subtitleTrack = -1;
    if (t.kind === 'off') { this.sub = null; if (!silent) NS.toast('Undertexter av', 'sub'); return; }
    this.sub = { kind: t.kind, i: t.i, label: t.label, forced: !!t.forced };
    if (t.kind === 'hls' && this.hls) { this.hls.subtitleTrack = t.i; this.hls.subtitleDisplay = true; }
    else if (t.kind === 'ff') {
      if (this.kind === 'remux' || this.waitStart) { if (this.kind === 'remux') this.startSubs(t.i, this.cur()); }
      else if (!this.toRemux(this.cur())) { this.sub = null; if (!silent) NS.toast('Undertexterna kräver serverns konvertering (ffmpeg)', 'info'); return; }
    }
    if (!silent) NS.toast('Undertexter: ' + t.label, 'sub');
  };

  Player.prototype.newTrack = function () {
    var v = this.video;
    for (var i = 0; i < v.textTracks.length; i++) v.textTracks[i].mode = 'disabled';
    var tr = v.addTextTrack('subtitles', 'sub', 'sv');
    tr.mode = 'showing';
    this.track = tr;
    return tr;
  };
  Player.prototype.addCue = function (c) {
    var shift = this.kind === 'remux' ? this.offset : 0;
    var s = c.s - shift, e = c.e - shift;
    if (e <= 0) return;
    try {
      var Cue = window.VTTCue || window.TextTrackCue;
      var cue = new Cue(Math.max(0, s), e, c.text);
      cue.line = this.osdOn && !this.live ? -8 : -3;
      this.track.addCue(cue);
    } catch (err) { /* ignore bad cue */ }
  };
  Player.prototype.rebaseSubs = function (t) {
    if (!this.sub) return;
    var self = this;
    this.newTrack();
    (this.cues || []).forEach(function (c) { self.addCue(c); });
    this.startSubs(this.sub.i, t, true); // always: the old conversion has ended, and with it its subtitles
  };
  Player.prototype.stopSubs = function () {
    if (this.subCtl) { try { this.subCtl.abort(); } catch (e) { /* ignore */ } this.subCtl = null; }
    if (this.track) this.track.mode = 'disabled';
    this.track = null;
  };
  /** Stream embedded subtitles as WebVTT and add cues as they arrive. */
  Player.prototype.startSubs = function (si, from, keepCues) {
    var self = this;
    if (this.subCtl) { try { this.subCtl.abort(); } catch (e) { /* ignore */ } }
    if (!keepCues || !this.track) { this.cues = []; this.cueSeen = {}; this.newTrack(); }
    from = Math.max(0, Math.floor(from || 0));
    this.subFrom = from;
    this.subLast = from;
    if (!this.tok || !window.fetch || !window.ReadableStream) return;
    var ctl = this.subCtl = new AbortController();
    var buf = '';
    var dec = new TextDecoder();
    var handle = function (block) {
      var lines = block.split('\n');
      var ti = lines.findIndex(function (l) { return l.indexOf('-->') >= 0; });
      if (ti < 0) return;
      var parts = lines[ti].split('-->');
      var s = parseVttTime(parts[0]), e = parseVttTime(parts[1]);
      if (isNaN(s) || isNaN(e)) return;
      var text = lines.slice(ti + 1).join('\n').trim();
      if (!text) return;
      var key = s + '|' + text;
      if (self.cueSeen[key]) return;
      self.cueSeen[key] = 1;
      // after a jump the same line can come again a moment off (a conversion starts at a keyframe)
      if (keepCues && self.cues.some(function (x) { return x.text === text && Math.abs(x.s - s) < 3; })) return;
      var c = { s: s, e: e, text: text };
      self.cues.push(c);
      if (e > self.subLast) self.subLast = e;
      self.addCue(c);
    };
    fetch('subs?t=' + this.tok + '&s=' + si + '&ss=' + from + '&off=' + Math.floor(this.offset || 0), { signal: ctl.signal }).then(function (r) {
      var rd = r.body.getReader();
      var pump = function () {
        return rd.read().then(function (x) {
          if (x.done) { if (buf.trim()) handle(buf.trim()); return; }
          buf += dec.decode(x.value, { stream: true }).replace(/\r/g, '');
          var idx;
          while ((idx = buf.indexOf('\n\n')) >= 0) { handle(buf.slice(0, idx).trim()); buf = buf.slice(idx + 2); }
          return pump();
        });
      };
      return pump();
    }).catch(function () { /* aborted or failed */ });
  };

  /* ------------------------------------------------------------ live: zapping & channel list */
  /** Catch-up: start the programme that is on now from its beginning (when the channel has an archive). */
  Player.prototype.restartProgramme = function () {
    var e = NS.epgFor(this.item.id);
    if (!this.item.arc || !e || !e.now) { NS.toast('Kanalen har inget arkiv att spola tillbaka i', 'info'); return; }
    var it = NS.catchupItem(this.item, e.now, this.list);
    NS.guardStream(it, function () { NS.router.replace(new Player({ item: it })); });
  };
  /** Catch-up: how far one may go (a programme still on air can't go past "now"). */
  Player.prototype.cuMax = function () {
    var cu = this.item.cu;
    if (!cu) return 0;
    var aired = Date.now() / 1000 - cu.start - 30;
    return Math.max(0, Math.min(cu.dur * 60 - 5, aired));
  };
  Player.prototype.cuLiveNow = function () { var cu = this.item.cu; return cu && Date.now() / 1000 < cu.start + cu.dur * 60; };
  /** Catch-up: after a new start, wait until the exact second is loaded, then jump there. */
  Player.prototype.cuCatch = function () {
    if (!this.cuSeek || this.suspended) return;
    var v = this.video;
    var end = 0;
    try { if (v.buffered.length) end = v.buffered.end(v.buffered.length - 1); } catch (e) { /* ignore */ }
    if (end >= this.cuSeek + 1) {
      try { v.currentTime = this.cuSeek; } catch (e) { /* ignore */ }
      this.cuSeek = 0;
      this.buffering(false);
      if (v.paused && this._cuHeld) { this._cuHeld = false; this.playPromise(); }
    } else if (this.played && !v.paused) { v.pause(); this._cuHeld = true; this.buffering(true); }
  };

  /**
   * Catch-up: the archive stream ran out. The provider cuts an archive request at the length it knew about
   * when it was asked, so in a programme still on air (or one cut short) ask again from where we are;
   * go to the live broadcast only when we are close to "now" or the programme is over.
   */
  Player.prototype.cuEnded = function () {
    var cu = this.item.cu, pos = this.cur();
    var left = this.cuLiveNow() ? this.cuMax() - pos : cu.dur * 60 - 30 - pos;
    // the same end again right away: the archive has nothing more for us, don't loop
    var again = this._cuEnd !== undefined && Math.abs(pos - this._cuEnd) < 10;
    this._cuEnd = pos;
    if (left >= 60 && !again) { this.play(this.item, pos); return; }
    if (this.cuLiveNow()) { this.toLive(); return; }
    if (this.item.fromPause) { this.pauseNextProg(); return; }
    this.exit();
  };

  /* ------------------------------------------------------------ pause live TV */
  /**
   * Pause on a live channel. A short pause just holds the picture. After a few seconds the stream is stopped
   * (so it doesn't hold the provider connection) and, when you go on, you continue where you paused:
   *  - from the channel's archive when it has one (catch-up, with its own timeline), or
   *  - from the server's recording: it starts recording the channel when you pause and plays that back.
   * Without either, going on after a while starts live again and says so.
   */
  Player.prototype.livePlayPause = function (play) {
    var v = this.video;
    var paused = this.tshift ? !this.tshift.playing || v.paused : v.paused;
    if (play === null || play === undefined) play = paused;
    if (play) this.liveResume(); else this.livePause();
  };
  Player.prototype.livePause = function () {
    var self = this, v = this.video;
    if (this.tshift && this.tshift.playing && !this.relay()) { v.pause(); this.showOsd(true); this.paintTshift(); return; } // pausing the recording: it keeps recording
    if (this.livePausedAt) return;
    v.pause();
    this.livePausedAt = Date.now();
    this.showOsd(true);
    this.paintTshift();
    clearTimeout(this.lpT);
    this.lpT = setTimeout(function () { self.freezeLive(); }, 4000);
  };
  Player.prototype.liveResume = function () {
    var self = this, v = this.video;
    clearTimeout(this.lpT);
    var ts = this.tshift;
    if (this.relay()) { // a short pause of live through the server: on again (Safari goes to live by itself after a long one)
      var longP = this.livePausedAt && Date.now() - this.livePausedAt > 20000;
      this.livePausedAt = 0;
      if (longP) { this.goLive(); return; }
      this.playPromise(); this.showOsd(); this.paintTshift(); return;
    }
    if (ts && ts.playing) { this.playPromise(); this.showOsd(); this.paintTshift(); return; }
    if (ts && ts.mode === 'arc') {
      // on with the archive from the paused second (a few seconds back: what the screen showed was behind live)
      var prog = ts.prog;
      var it = NS.catchupItem(this.item, prog, this.list);
      it.fromPause = true;
      var from = Math.max(0, (ts.at - prog.s) / 1000 - 8);
      NS.guardStream(it, function () { self.tshift = null; self.livePausedAt = 0; NS.router.replace(new Player({ item: it, start: from })); });
      return;
    }
    if (ts && ts.mode === 'rec') {
      if (!ts.url) { this.buffering(true); ts.resume = true; return; } // the recording hasn't answered yet: go on when it does
      ts.playing = true;
      this.livePausedAt = 0;
      this.startRec(ts.pos || 0); // (pos stays until the picture is there: an error before that goes on from it)
      this.paintTshift();
      return;
    }
    var long = this.livePausedAt && Date.now() - this.livePausedAt > 20000;
    this.livePausedAt = 0;
    this.paintTshift();
    if (long || !this.sources || !v.src && !this.hls && !this.mp) { this.play(this.item, 0); NS.toast('Tillbaka till live', 'live'); } // (asks the server again: another device may have the channel now)
    else this.playPromise();
    this.showOsd();
  };
  /** Still paused after a few seconds: keep the picture on screen, stop the stream, get ready to continue. */
  Player.prototype.freezeLive = function () {
    var self = this, v = this.video;
    if (!this.live || this.errShown || !this.livePausedAt || !this.video.paused || (this.tshift && !this.relay()) || this.airNative) return;
    var st = (NS.status && NS.status.pause) || { mode: 'auto', rec: true, max: 60 };
    if (st.mode === 'off') return;
    var e = NS.epgFor(this.item.id);
    var at = this.livePausedAt;
    // every channel is paused the same way: recorded by the server onto the Time Capsule (the provider's archive is
    // used only when recording is switched off in the settings – it is slow to start and often a minute behind)
    var rec = st.mode === 'auto' && st.rec;
    var arc = !rec && this.item.arc && e && e.now && e.now.s <= at;
    if (!arc && !rec) return;
    this.snapFrame();
    if (this.relay()) { // live through the server ends here: the pause recording takes over the connection
      var old = this.tshift;
      this.tshift = null;
      clearInterval(old.aliveT);
      if (old.id) NS.api.post('api/pause/' + old.id + '/stop', {}).catch(function () {});
    }
    this.teardown();
    this.buffering(false); // paused, not loading
    if (arc) { this.tshift = { mode: 'arc', at: at, prog: e.now }; this.paintTshift(); return; }
    var ts = this.tshift = { mode: 'rec', at: at, max: st.max };
    this.paintTshift();
    NS.api.post('api/pause/start' + NS.pq(), { id: this.item.id }).then(function (r) {
      if (self.tshift !== ts) { NS.api.post('api/pause/' + r.id + '/stop', {}).catch(function () {}); return; }
      ts.id = r.id; ts.url = r.url; ts.max = r.max || ts.max;
      ts.aliveT = setInterval(function () {
        NS.api.post('api/pause/' + ts.id + '/alive', {}).then(function (a) { ts.sec = a.sec; ts.full = a.full; self.paintTshift(); }).catch(function (e) { if (e && e.status === 404) ts.lost = true; /* gone: the next play goes live */ });
      }, 30000);
      if (ts.resume) { ts.resume = false; self.liveResume(); }
    }).catch(function (err) {
      if (self.tshift !== ts) return;
      // the Time Capsule (or the connection) could not take it: the provider's archive, when the channel has one
      var shared = err && err.data && err.data.shared; // (the archive would take the connection from the other device)
      if (!shared && self.item.arc && e && e.now && e.now.s <= at) {
        self.tshift = { mode: 'arc', at: at, prog: e.now, resume: ts.resume };
        NS.diag('paus: inspelningen gick inte (' + ((err && err.message) || '') + '), använder kanalens arkiv');
        self.paintTshift();
        if (ts.resume) self.liveResume();
        return;
      }
      self.tshift = null;
      NS.toast((err && err.message) || 'Pausen kunde inte spelas in', 'info');
      self.paintTshift();
      if (ts.resume) self.liveResume();
    });
  };
  /** Keep the current frame on screen (a canvas) while nothing streams. */
  Player.prototype.snapFrame = function () {
    var v = this.video, c = this.freezeEl;
    if (!c) return;
    try {
      var w = v.videoWidth, hh = v.videoHeight;
      if (w && hh) { c.width = w; c.height = hh; c.getContext('2d').drawImage(v, 0, 0, w, hh); c.classList.add('on'); }
    } catch (err) { /* a picture from another site can't always be drawn: black then */ }
  };
  /** Play the server's recording of the paused channel (it keeps growing while we watch). */
  /** Tell the server this screen still watches. Gone there: ask why and start again now – Safari's own player may stand still for long. */
  Player.prototype.relayAlive = function (ts) {
    var self = this;
    if (!ts || !ts.id || this.tshift !== ts) return;
    NS.api.post('api/pause/' + ts.id + '/alive', {}).then(function (a) { ts.sec = a.sec; ts.full = a.full; self.paintTshift(); }).catch(function (e) {
      if (!e || e.status !== 404) return;
      ts.lost = true;
      if (self.tshift === ts && self.relayOf(ts) && !self.livePausedAt && !self.airNative && !self.suspended && !self.dead) self.recLost();
    });
  };
  /** Live TV on iPhone/iPad through the server: its pause recording, played at the live end (one provider connection). */
  Player.prototype.iosLive = function () {
    var self = this, item = this.item;
    this.teardown();
    this.buffering(true);
    // a channel Safari's own player got stuck on before: hls.js from the start (not while a TV plays it over AirPlay)
    var ts = this.tshift = { mode: 'rec', ios: true, at: Date.now(), playing: true, pos: 0, mse: NS.store.get('iosMse', []).indexOf(String(item.id)) >= 0 };
    NS.api.post('api/pause/start' + NS.pq(), { id: item.id, live: true }).then(function (r) {
      if (self.tshift !== ts || self.item !== item) { NS.api.post('api/pause/' + r.id + '/stop', {}).catch(function () {}); return; }
      ts.id = r.id; ts.url = r.url; ts.max = r.max; ts.edge = true;
      if (r.match) ts.match = true; // the channel's match is being recorded: this is that recording (never stopped by us)
      ts.aliveT = setInterval(function () { self.relayAlive(ts); }, 30000);
      self.startRec(0);
    }).catch(function (e) {
      if (self.tshift !== ts) return;
      self.tshift = null;
      // a match is being recorded (the provider gives one connection): say so, with the way out – playing the channel
      // directly would only give "the format is not supported" on an iPhone
      if (e && e.status === 409 && /spelas in/.test(e.message || '')) { self.recBlock = true; self.fail(e.message); return; }
      // shared with another device: playing the channel directly would throw that one out
      var no = function () { self.buffering(false); self.showError((e && e.message) || 'Kanalen gick inte att dela'); };
      if (self.share) { no(); return; }
      NS.diag((NS.iosNative(self.video) ? 'iPhone' : 'stabil live') + ': live via servern gick inte (' + ((e && e.message) || '') + '), spelar kanalen direkt');
      self.goDirect(function () { self.startSource(0); }, no); // this channel the usual way (AirPlay then may only get the sound)
    });
  };
  /**
   * iPhone/iPad: Safari's own player sometimes gets a channel and never shows a picture, and says nothing (TV4 UHD,
   * 25 Dec: 16 s of black). From the moment the server has the first piece: a push after 1.5 s, hls.js on the same
   * stream after 3 s (nothing new is opened at the provider), and the channel straight from the provider if that
   * does not start either.
   */
  Player.prototype.relayWatch = function (ts) {
    var self = this, v = this.video, ready = 0, pushed = false, asking = false, born = this.srcStart;
    clearInterval(this.stuckT);
    this.stuckT = setInterval(function () {
      if (self.dead || self.tshift !== ts || self.srcStart !== born || self.played || self.suspended || self.errShown || self.airNative || self.onTv) { clearInterval(self.stuckT); return; }
      if (self.tapEl) { ready = ready && Date.now(); return; } // waits for a tap
      if (!ready) {
        if (asking) return;
        asking = true;
        NS.api.post('api/pause/' + ts.id + '/alive', {}).then(function (a) { asking = false; if (a.sec > 0) ready = Date.now(); }, function () { asking = false; });
        return;
      }
      var wait = Date.now() - ready;
      if (!pushed && wait >= 1500 && self.kind === 'native') {
        pushed = true;
        try { if (v.buffered.length && v.buffered.start(0) > v.currentTime + 0.05) v.currentTime = v.buffered.start(0) + 0.05; } catch (e) { /* ignore */ }
        self.playPromise();
      }
      if (wait >= 3000 && self.kind === 'native') { clearInterval(self.stuckT); self.relayMse(ts, 'ingen bild'); return; }
      if (wait >= 7000) {
        clearInterval(self.stuckT);
        NS.diag('live: hls.js gav inte heller bild, ' + self.relayState());
        self.mseLearn(false);
        if (self.share || ts.match) return; // (the ordinary guard goes on)
        self.endTshift();
        self.goDirect(function () { self.startSource(0); }, function () { self.buffering(false); self.showError('Kanalen gick inte att dela'); });
      }
    }, 500);
  };
  Player.prototype.relayState = function () {
    var v = this.video, b = '';
    try { for (var i = 0; i < v.buffered.length; i++) b += ' ' + v.buffered.start(i).toFixed(1) + '-' + v.buffered.end(i).toFixed(1); } catch (e) { /* ignore */ }
    return 'läge ' + v.readyState + '/' + v.networkState + (v.paused ? ' pausad' : '') + ' vid ' + (v.currentTime || 0).toFixed(1) + ', hämtat' + (b || ' inget') + ': ' + (this.item.n || '');
  };
  Player.prototype.mseLearn = function (on) {
    var id = String(this.item.id), ids = NS.store.get('iosMse', []).filter(function (x) { return x !== id; });
    if (on) ids.unshift(id);
    NS.store.set('iosMse', ids.slice(0, 200));
  };
  /** The same stream from the server in hls.js instead of Safari's own player. False when this browser cannot. */
  Player.prototype.relayMse = function (ts, why) {
    if (ts.mse || this.onTv || this.airNative || !window.Hls || !window.Hls.isSupported()) return false;
    NS.diag('live: Safaris egen spelare fastnade (' + why + '), byter till hls.js, ' + this.relayState());
    ts.mse = true; ts.edge = true; ts.playing = true;
    this.mseLearn(true);
    this.startRec(0);
    return true;
  };
  /**
   * What the server sent (live passed through it, or a pause recording) stopped. Ask why before doing anything: another
   * device took the provider's one connection → say so and stay off it (taking it back would throw them out, and they
   * us, over and over); otherwise start again, a few times with a longer wait each time, never in a tight loop.
   */
  Player.prototype.recLost = function (why) {
    var self = this, ts = this.tshift;
    if (!ts || ts.asking || this.errShown) return;
    ts.asking = true;
    this.teardown();
    this.buffering(true);
    var here = function () { return self.tshift === ts && !self.suspended && !self.dead && !self.errShown; };
    var drop = function () { clearInterval(ts.aliveT); self.tshift = null; };
    var again = function (fresh) {
      if (!self.relayOf(ts)) { ts.asking = false; if (here()) { ts.lost = false; self.goLive(); } return; }
      var now = Date.now();
      self.relayTries = (self.relayTries || []).filter(function (t) { return now - t < 120000; });
      var n = self.relayTries.length;
      if (n >= 4) { // give up: the server's connection for this screen ends too, or it would go on behind the message
        ts.asking = false;
        if (here()) { self.endTshift(); self.buffering(false); self.showError(why || 'Kanalen slutade svara'); }
        return;
      }
      self.relayTries.push(now);
      setTimeout(function () {
        ts.asking = false;
        if (!here()) return;
        if (fresh) { drop(); self.startSource(0); return; }
        ts.edge = true; ts.playing = true;
        self.startRec(0);
      }, [0, 1500, 4000, 8000][n]);
    };
    NS.api.post('api/pause/' + ts.id + '/alive', {}).then(function (a) { again(!!a.done || !!ts.lost); }).catch(function (e) {
      if (e && e.data && e.data.taken && here()) {
        self.takenOver();
        return;
      }
      again(!!(e && e.status === 404));
    });
  };
  Player.prototype.relayOf = function (ts) { return !!(ts && ts.ios && !ts.match); };
  Player.prototype.startRec = function (at) {
    var self = this, v = this.video, ts = this.tshift;
    if (this.errShown) return;
    if (ts.lost) { this.recLost(); return; }
    this.teardown();
    this.kind = 'hls';
    this.played = false;
    this.srcStart = Date.now();
    this.lastMove = Date.now();
    this.buffering(true);
    if (this.onTv) this.airNative = true; // a new channel while AirPlay is on: the TV gets this one too
    var url = ts.url;
    this.airUrl = url; // AirPlay of a recording: the recording itself (fMP4 HLS from the add-on)
    if (window.Hls && window.Hls.isSupported() && (ts.mse || !NS.iosNative(v)) && !this.airNative) {
      // live on an iPhone (and "Gå till live"): near the end of the recording, as Safari's own player does; otherwise
      // the time it took to start, and every stall, would add up behind live
      var edge = !!(ts.ios && ts.edge);
      var steady = !!(ts.ios && NS.steadyLive(this.item) && !NS.iosNative(v)); // a channel that stalls: more picture in hand
      if (edge) { ts.edge = false; url = url + (url.indexOf('?') < 0 ? '?' : '&') + 'edge=1'; this.airUrl = url; }
      // an EVENT playlist: start where the recording starts (or near its end, above) and never jump ahead by itself
      // live: a few seconds behind the end (more for a channel that stalls), in seconds – the pieces are 1 s now
      var lat = edge ? { liveSyncDuration: steady ? 8 : 5, liveMaxLatencyDuration: Infinity } : { liveSyncDurationCount: 99999, liveMaxLatencyDurationCount: Infinity };
      var hls = this.hls = new window.Hls(Object.assign(lat, { enableWorker: true, startPosition: edge ? -1 : (at || 0),
        maxBufferLength: 40, backBufferLength: 60, manifestLoadingTimeOut: 40000, manifestLoadingMaxRetry: 2, levelLoadingMaxRetry: 6, fragLoadingMaxRetry: 6 }));
      // a stall or a bad piece in a recording must not throw the viewer back to live (that made rewinding look broken):
      // stuck with picture buffered ahead → step over the spot; a media error → let hls.js rebuild the decoder; a
      // fatal error → start again a little further on; only after that go live
      var tries = 0;
      hls.on(window.Hls.Events.ERROR, function (ev, d) {
        if (!d || self.hls !== hls) return;
        // the server says it is gone (another channel was started on another device): ask why now, not when the picture runs out
        if (d.details === 'levelLoadError' && d.response && d.response.code === 404 && self.relayOf(ts)) { self.recLost(); return; }
        if (!d.fatal) {
          if (d.details === 'bufferStalledError' || d.details === 'bufferNudgeOnStall') {
            var ahead = 0;
            try { var bb = v.buffered; for (var i = 0; i < bb.length; i++) if (v.currentTime >= bb.start(i) - 0.5 && v.currentTime < bb.end(i)) ahead = bb.end(i) - v.currentTime; } catch (e) { /* ignore */ }
            if (ahead > 2) { NS.diag('inspelning: hoppar över stopp vid ' + Math.round(v.currentTime) + ' s'); try { v.currentTime = v.currentTime + 1; } catch (e) { /* ignore */ } }
          }
          return;
        }
        NS.diag('pausinspelning: ' + d.details + ' (försök ' + (tries + 1) + ')');
        tries++;
        if (d.type === window.Hls.ErrorTypes.MEDIA_ERROR && tries <= 2) { try { hls.recoverMediaError(); return; } catch (e) { /* below */ } }
        // restarts are counted on the recording (a new hls.js starts its own count); a minute of calm resets them
        if (Date.now() - (ts.errAt || 0) > 60000) ts.errN = 0;
        ts.errAt = Date.now();
        if (ts.match && (ts.errN = (ts.errN || 0) + 1) <= 4) { var at2 = (v.currentTime || at || 0) + 2; self.startRec(at2); return; }
        if (ts.match) self.goLive(); else self.recLost();
      });
      hls.on(window.Hls.Events.MANIFEST_PARSED, function () { self.playPromise(); });
      hls.on(window.Hls.Events.MEDIA_ATTACHED, function () { if (self.hls === hls) self.addAirSource(); });
      hls.loadSource(url);
      hls.attachMedia(v);
      // A recording of a live channel has small holes (the provider drops a few frames now and then). hls.js notices
      // one only after the picture has stood still for a second or two – a stop every minute or so on the Mac. Step
      // over a hole just before the picture reaches it instead: no stop at all.
      clearInterval(this.gapT);
      this.gapT = setInterval(function () {
        if (self.hls !== hls) { clearInterval(self.gapT); return; }
        if (v.paused || v.seeking) return;
        try {
          var bb = v.buffered, ct = v.currentTime;
          self.keepMargin(hls, ts);
          for (var i = 0; i < bb.length - 1; i++) {
            if (ct >= bb.start(i) - 0.1 && ct <= bb.end(i) + 0.05 && bb.end(i) - ct < 0.3) {
              var gap = bb.start(i + 1) - bb.end(i);
              if (gap > 0 && gap < 3) v.currentTime = bb.start(i + 1) + 0.05;
              break;
            }
          }
        } catch (e) { /* ignore */ }
      }, 200);
    } else {
      this.kind = 'native';
      // live: the playlist itself says "start near the end", so Safari (and a TV it hands the stream to with AirPlay)
      // never begins by reading the oldest pieces of a recording that may be hours long
      if ((ts.ios && ts.edge) || ts.atEdge) {
        ts.edge = false; ts.atEdge = false;
        url = url + (url.indexOf('?') < 0 ? '?' : '&') + 'edge=1';
      } else if (at) this.pendingSeek = at;
      this.airUrl = url;
      v.src = this.airNative ? this.tvUrl(this.airList(url)) : url;
      this.playPromise();
    }
    if (ts.ios && ts.id && NS.iosNative(v)) this.relayWatch(ts);
    var off = function () { v.removeEventListener('playing', off); self.freezeEl.classList.remove('on'); };
    v.addEventListener('playing', off);
  };
  /**
   * Close to the end of a recording that is still growing: keep a margin. After a stop the picture used to go on as
   * soon as one piece had arrived, played it, and stopped again at the next one – 22 times in a hockey match (log
   * 26 Dec). Now it plays a touch slower (4 %, the pitch stays) while there is little ahead, and once it has
   * stopped it waits until there is enough in hand: one longer stop instead of many.
   */
  Player.prototype.keepMargin = function (hls, ts) {
    var v = this.video, now = Date.now(), ahead = 0, bb = v.buffered;
    if (!this.played || this.airNative) return;
    var lv = hls.levels && hls.levels[Math.max(0, hls.currentLevel)];
    var growing = !!(lv && lv.details && lv.details.live) && !ts.done;
    for (var i = 0; i < bb.length; i++) if (v.currentTime >= bb.start(i) - 0.1 && v.currentTime <= bb.end(i) + 0.05) ahead = bb.end(i) - v.currentTime;
    var relay = this.relayOf(ts), low = relay ? 2.5 : 10, enough = relay ? 3 : 9;
    if (this.holdAt) {
      if (growing && ahead < enough && now - this.holdAt < 15000) { this.buffering(true); this.lastMove = now; return; }
      NS.diag('live: fortsätter med ' + ahead.toFixed(1) + ' s marginal efter ' + ((now - this.holdAt) / 1000).toFixed(1) + ' s');
      this.holdAt = 0; this.dryN = 0;
      v.playbackRate = 1;
      this.buffering(false);
      return;
    }
    if (growing && ahead < 0.2) {
      if ((this.dryN = (this.dryN || 0) + 1) >= 2) { this.holdAt = now; v.playbackRate = 0; this.buffering(true); }
      return;
    }
    this.dryN = 0;
    var rate = !growing ? 1 : ahead < low ? 0.96 : ahead > low * 1.3 ? 1 : v.playbackRate;
    if (v.playbackRate !== rate) v.playbackRate = rate;
  };
  /**
   * A match recording keeps growing: ask the server every 10 s how long it is, so the seek bar covers all of it (rewind
   * to any point, also the start) and "behind live" and the clock are right. Without this the bar ended where the
   * picture was, so it could not be used to go back.
   */
  Player.prototype.matchPoll = function (ts) {
    var self = this;
    var tick = function () {
      if (self.tshift !== ts) { clearInterval(ts.aliveT); return; }
      NS.api.get('api/matchrec' + NS.pq()).then(function (r) {
        var a = (r.recs || []).find(function (x) { return x.id === ts.id; });
        if (!a || self.tshift !== ts) return;
        ts.sec = a.sec;
        ts.at = Date.now() - a.sec * 1000;
        if (a.recording === false) ts.done = true;
        self.paintTshift();
      }).catch(function () { /* next time */ });
    };
    clearInterval(ts.aliveT);
    ts.aliveT = setInterval(tick, 10000);
    tick();
  };
  /** A match recording: where its live edge is right now, then play from there. */
  Player.prototype.matchEdge = function (ts) {
    var self = this;
    NS.api.get('api/matchrec' + NS.pq()).then(function (r) {
      var a = (r.recs || []).find(function (x) { return x.id === ts.id; });
      if (self.tshift !== ts) return;
      // the match is over and the recording finished: live is the channel itself again
      // (not while another match is being recorded: the provider's one connection is that one's, so the channel will
      // not play – stay on the finished recording, at its end)
      if (a && !a.recording) {
        ts.done = true;
        var asked = ts.askedLive; ts.askedLive = false;
        if (asked && !r.active) { self.endTshift(); self.startSource(0); return; } // "Gå till live" pressed
        // a reload (AirPlay connecting, a stall) never leaves a finished recording for the channel: it plays on from
        // where it was (the start when it is opened)
        ts.playing = true;
        self.startRec(ts.pos || 0);
        return;
      }
      // a few seconds back from the newest piece: the playlist may be a little behind what the server has written
      // 20 s back from the newest piece: closer than that the picture waits for every new piece (it stopped every ~12 s)
      ts.pos = a ? Math.max(0, a.sec - 20) : 0;
      if (a) { ts.sec = a.sec; ts.at = Date.now() - a.sec * 1000; }
      ts.playing = true;
      ts.atEdge = true; // Safari's own player: an edge playlist instead of a seek (see startRec)
      self.startRec(ts.pos);
    }).catch(function () { if (self.tshift === ts) self.startRec(ts.pos || 0); });
  };
  /** Leave the paused/behind state: stop the recording (or forget the archive spot). */
  Player.prototype.endTshift = function () {
    var ts = this.tshift;
    clearTimeout(this.lpT);
    this.livePausedAt = 0;
    if (this.freezeEl) this.freezeEl.classList.remove('on');
    if (!ts) return;
    this.tshift = null;
    clearInterval(ts.aliveT);
    if (ts.id && !ts.match) NS.api.post('api/pause/' + ts.id + '/stop', {}).catch(function () {}); // a match recording goes on without us
    this.paintTshift();
  };
  /** ▶▶ / "Gå till live": back to the live broadcast. */
  Player.prototype.goLive = function () {
    if (!this.live) { if (this.item.t === 'catchup') this.toLive(); return; }
    if (this.tshift && this.tshift.match) { this.tshift.edge = true; this.tshift.askedLive = true; this.startSource(0); this.showOsd(); NS.toast('Live', 'live'); return; }
    if (this.tshift && this.tshift.ios && this.tshift.url) { this.tshift.edge = true; this.tshift.playing = true; this.startRec(0); this.showOsd(); NS.toast('Live', 'live'); return; }
    this.endTshift();
    this.play(this.item, 0); // (asks the server again: another device may have joined the channel)
    NS.toast('Live', 'live');
  };
  /** Short labels of the sound and subtitle that play now (for the icon buttons). */
  Player.prototype.trackLabels = function () {
    var o = this.trackOptions();
    var a = o.audio.find(function (t) { return t.on; });
    var s = o.subs.find(function (t) { return t.on; });
    return {
      audio: a ? a.label.split(' – ')[0] : '',
      audioCount: o.audio.length,
      sub: s && s.kind !== 'off' ? s.label.split(' ')[0] : 'Inga undertexter',
      subOn: !!(s && s.kind !== 'off')
    };
  };
  /** The sound and subtitle icons show what is on now: the label sits next to the icon, as on TV4 Play. */
  Player.prototype.paintTrackBtns = function () {
    if (!this.lSubB) return;
    var L = this.trackLabels();
    var short = this.lctl && this.lctl.classList.contains('tl'); // phone: a short word under the icon
    this.lSubB.lastChild.textContent = short ? 'Text' : L.subOn ? 'Text: ' + L.sub : L.sub;
    this.lAudB.style.display = L.audioCount > 1 || (L.audioCount && !this.live) ? '' : 'none';
    this.lAudB.lastChild.textContent = short ? 'Ljud' : 'Ljud: ' + L.audio;
  };
  /** Where we are in the recording, and how much has been recorded (seconds). */
  Player.prototype.recPos = function () {
    var ts = this.tshift;
    if (!ts || ts.mode !== 'rec') return 0;
    return ts.playing ? this.video.currentTime || 0 : ts.pos || 0;
  };
  Player.prototype.recLen = function () {
    var ts = this.tshift;
    if (!ts || ts.mode !== 'rec') return 0;
    return Math.max(ts.sec || 0, this.recPos() + 1);
  };
  /** Paint the seek bar of the recording (hidden unless we are behind live or paused on a recording). */
  Player.prototype.paintLBar = function () {
    if (!this.live) return;
    var ts = this.relay() ? null : this.tshift;
    var rec = !!(ts && ts.mode === 'rec' && ts.url);
    // on live TV the bar and the controls are always there, as on TV4 Play
    this.el.classList.add('lshift');
    if (this.lPP) { var pausedNow = rec ? !ts.playing || this.video.paused : this.video.paused; this.lPP.innerHTML = ''; this.lPP.appendChild(NS.icon(pausedNow ? 'play' : 'pause')); this.lPP.appendChild(document.createTextNode(pausedNow ? 'Spela' : 'Pausa')); }
    this.paintTrackBtns();
    if (this.lDrag) return;
    if (!rec) {
      // watching live: the knob sits at the end, the clock shows now
      this.lShow(1, 1);
      this.ltA.textContent = NS.fmtClock(Date.now());
      return;
    }
    this.lShow(this.recPos(), this.recLen());
  };
  /** Show a point on the seek bar: knob, bubble and both times. */
  Player.prototype.lShow = function (t, len) {
    len = len || this.recLen() || 1;
    var pct = Math.min(100, Math.max(0, t / len * 100));
    this.lPlayed.style.width = pct + '%'; this.lKnob.style.left = pct + '%'; this.lBubble.style.left = pct + '%'; this.lBubble.style.setProperty('--p', pct + '%');
    this.lBubble.textContent = NS.fmtTime(t);
    // the clock time of that point in the recording, as on TV4 Play
    this.ltA.textContent = NS.fmtClock(this.tshift ? this.tshift.at + t * 1000 : Date.now());
  };
  /** Go to a point in the recording: while playing the picture jumps there, while paused the next play starts there. */
  Player.prototype.seekRec = function (t) {
    var ts = this.tshift;
    if (!ts || ts.mode !== 'rec' || !ts.url || this.relay()) return;
    t = Math.max(0, Math.min(t, this.recLen() - 2));
    if (!ts.playing) { ts.pos = t; this.paintLBar(); this.paintTshift(); return; }
    try { this.video.currentTime = t; } catch (e) { /* ignore: the picture stays where it was */ }
    this.buffering(true);
    this.paintLBar();
  };
  /** Pointer position on the seek bar as a share of the recording. */
  Player.prototype.lFrac = function (e) {
    var r = this.lbar.getBoundingClientRect();
    return r.width ? Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) : 0;
  };

  /** The paused / behind-live line in the live OSD. */
  Player.prototype.paintTshift = function () {
    var el = this.tsEl;
    if (!el) return;
    var ts = this.relay() ? null : this.tshift, v = this.video;
    el.innerHTML = '';
    var on = !!(ts || this.livePausedAt);
    el.classList.toggle('on', on);
    this.el.classList.toggle('behind', !!(ts && ts.playing));
    if (this.liveBtn) this.liveBtn.style.display = ts ? '' : 'none';
    this.paintLBar();
    if (!on) return;
    var self = this;
    var behind = 0;
    if (ts && (ts.playing || ts.pos)) behind = Math.max(0, (Date.now() - ts.at) / 1000 - (ts.playing ? v.currentTime || 0 : ts.pos) - 4);
    else behind = (Date.now() - (ts ? ts.at : this.livePausedAt)) / 1000;
    var paused = !ts || !ts.playing || v.paused;
    // at the live end and playing: nothing to say (the red Live on the bar says it)
    if (!paused && behind < 8) { el.classList.remove('on'); this.el.classList.remove('behind'); return; }
    el.appendChild(h('span', { class: 'ts-state' }, [NS.icon(paused ? 'pause' : 'play'), paused ? 'Pausad' : ''])); // "0:26 efter live" says the rest
    el.appendChild(h('b', { text: NS.fmtTime(behind) }));
    var note = '';
    if (ts && ts.mode === 'arc') note = 'Fortsätter från arkivet där du pausade';
    else if (ts && ts.mode === 'rec' && ts.match) note = ts.done ? 'Inspelad match' : 'Matchen spelas in';
    else if (ts && ts.mode === 'rec') note = ts.full ? 'Inspelningen är full (' + ts.max + ' min)' : ts.url ? (paused ? 'Spelar in medan du pausar · högst ' + ts.max + ' min' : 'Spelas in · högst ' + ts.max + ' min') : 'Startar inspelningen…';
    else if (this.livePausedAt) note = 'Bilden står still';
    if (note) el.appendChild(h('span', { class: 'ts-note', text: note }));
    el.onclick = function (e) { e.stopPropagation(); self.livePlayPause(); };
    this.paintLBar();
  };

  /** Watching a paused channel from its archive and the programme ended: go on with the next one, still behind live. */
  Player.prototype.pauseNextProg = function () {
    var self = this, it = this.item, end = (it.cu.start + it.cu.dur * 60) * 1000;
    NS.api.guide(it.ch.id, 1, 6).then(function (list) {
      var nx = (list || []).find(function (p) { return p.s >= end - 60e3 && p.s < Date.now() - 90e3; });
      if (!nx) { self.toLive(); return; }
      var n = NS.catchupItem(it.ch, nx, it.chList);
      n.fromPause = true;
      NS.guardStream(n, function () { NS.router.replace(new Player({ item: n, start: 0 })); });
    }).catch(function () { self.toLive(); });
  };

  /** Yellow (or 0): jump back to the channel you watched before. */
  Player.prototype.lastChannel = function () {
    if (!this.prevCh) { NS.toast('Ingen tidigare kanal ännu', 'info'); return; }
    this.tune(this.prevCh);
  };
  /** From an archived programme back to the channel's live broadcast. */
  Player.prototype.toLive = function () {
    var it = this.item;
    var ch = Object.assign({ t: 'live' }, it.ch);
    NS.guardStream(ch, function () { NS.router.replace(new Player({ item: it.ch, list: it.chList || [it.ch], cat: it.ch.cat })); });
  };

  Player.prototype.zap = function (dir) {
    if (this.list.length < 2) return;
    var id = this.item.id;
    var i = this.list.findIndex(function (x) { return x.id === id; });
    i = (i + dir + this.list.length) % this.list.length;
    this.tune(this.list[i]);
  };
  /** Changing channel: while a match is being recorded, ask first (the provider gives one connection). */
  Player.prototype.tune = function (it, list) {
    var self = this;
    NS.guardStream(it, function () { self.tuneNow(it, list); });
  };
  Player.prototype.tuneNow = function (it, list) {
    if (list) this.list = list;
    if (this.item && this.item.id !== it.id) this.prevCh = this.item;
    this.play(it, 0);
    var self = this;
    this.zapEl.innerHTML = '';
    if (it.num) this.zapEl.appendChild(h('span', { class: 'n', text: String(it.num) }));
    this.zapEl.appendChild(document.createTextNode(it.n));
    this.zapEl.classList.add('on');
    clearTimeout(this.zapT);
    this.zapT = setTimeout(function () { self.zapEl.classList.remove('on'); }, 2500);
  };

  Player.prototype.numKey = function (d) {
    var self = this;
    this.numBuf = ((this.numBuf || '') + d).slice(-4);
    this.numEl.textContent = this.numBuf;
    this.numEl.classList.add('on');
    clearTimeout(this.numT);
    this.numT = setTimeout(function () {
      var n = +self.numBuf;
      self.numBuf = '';
      self.numEl.classList.remove('on');
      var hit = self.list.find(function (x) { return x.num === n; });
      if (hit) return self.tune(hit);
      var go = function (all) {
        var h2 = all.find(function (x) { return x.num === n; });
        if (h2) self.tune(h2, all); else NS.toast('Kanal ' + n + ' finns inte', 'info');
      };
      if (NS.allLive) return go(NS.allLive);
      NS.api.list('live', 'all', 0, 3000).then(function (r) { NS.allLive = r.items || []; go(NS.allLive); }).catch(function () {});
    }, 1500);
  };

  Player.prototype.openChannels = function () {
    var self = this;
    this.panel = 'channels';
    this.hideOsd();
    this.side.innerHTML = '';
    this.chHead = h('div', { class: 'ph' });
    this.side.appendChild(this.chHead);
    this.chList = h('div', { class: 'chlist' });
    this.side.appendChild(this.chList);
    this.side.classList.add('on');
    this.chItems = this.list;
    var id = this.item.id;
    this.chI = Math.max(0, this.chItems.findIndex(function (x) { return x.id === id; }));
    var ready = function () {
      self.catI = Math.max(0, self.cats.findIndex(function (c) { return c.id === self.cat; }));
      if (self.cats.length && self.catI < 0) self.catI = 0;
      self.paintHead();
      self.paintChannels();
    };
    if (NS.liveCats) { this.cats = NS.liveCats; ready(); }
    else {
      this.cats = [];
      this.paintHead();
      this.paintChannels();
      NS.api.cats('live').then(function (c) { NS.liveCats = c; self.cats = c; ready(); }).catch(function () {});
    }
  };
  Player.prototype.paintHead = function () {
    var c = this.cats && this.cats.find(function (x) { return x.id === this.cat; }, this);
    this.chHead.innerHTML = '';
    var many = this.cats && this.cats.length > 1;
    this.chHead.appendChild(h('span', { text: c ? c.name : 'Kanaler' }));
    if (many) this.chHead.appendChild(h('span', { class: 'arr on' }, [NS.icon('left'), NS.icon('right')]));
  };
  Player.prototype.switchCat = function (dir) {
    var self = this;
    if (!this.cats || this.cats.length < 2) return;
    this.catI = (this.catI + dir + this.cats.length) % this.cats.length;
    var cat = this.cats[this.catI];
    this.cat = cat.id;
    this.paintHead();
    this.chItems = [];
    this.chI = 0;
    this.paintChannels();
    var tok = this._catTok = {};
    NS.api.list('live', cat.id, 0, 3000).then(function (r) {
      if (tok !== self._catTok) return;
      self.chItems = r.items || [];
      self.chI = 0;
      self.paintChannels();
    }).catch(function () {});
  };
  Player.prototype.paintChannels = function () {
    var self = this;
    var L = this.chList;
    if (!L) return;
    L.innerHTML = '';
    var items = this.chItems || [];
    if (NS.touch) return this.paintChannelsTouch(L, items);
    var VIS = 8;
    var first = Math.max(0, Math.min(this.chI - 3, items.length - VIS));
    var ids = [];
    for (var i = first; i < Math.min(items.length, first + VIS); i++) {
      var it = items[i];
      ids.push(it.id);
      var e = NS.epgFor(it.id);
      var lg = h('div', { class: 'cl' });
      if (it.img) lg.appendChild(NS.img(it.img));
      var t = h('div', { class: 'ct' }, [h('div', { class: 'cname', text: it.n }), h('div', { class: 'cs', text: e && e.now ? NS.fmtClock(e.now.s) + '  ' + e.now.t : '' })]);
      if (e && e.now) {
        var pct = Math.min(100, Math.max(0, (Date.now() - e.now.s) / (e.now.e - e.now.s) * 100));
        t.appendChild(NS.progEl(pct));
      }
      var row = h('div', { class: 'ci' + (i === this.chI ? ' focus' : '') + (it.id === this.item.id ? ' cur' : ''), style: 'top:' + ((i - first) * 11) + 'rem' },
        [h('div', { class: 'cn', text: it.num ? String(it.num) : '' }), lg, t]);
      (function (idx) { row.addEventListener('click', function () { self.chI = idx; self.pickChannel(); }); })(i);
      L.appendChild(row);
    }
    if (!items.length) L.appendChild(h('div', { class: 'ci', style: 'top:0;color:var(--frost)' }, [h('div', { class: 'spinner' }), 'Hämtar kanaler…']));
    if (ids.length) NS.needEpg(ids);
  };
  /**
   * A finger: the whole list to scroll (not eight rows moved by a remote), the channel playing marked and scrolled to,
   * the programme on each one fetched as it comes into view. A tap plays it.
   */
  Player.prototype.paintChannelsTouch = function (L, items) {
    var self = this;
    L.classList.add('tlist');
    if (!items.length) { L.appendChild(h('div', { class: 'ci', style: 'position:static;color:var(--frost)' }, [h('div', { class: 'spinner' }), 'Hämtar kanaler…'])); return; }
    var rows = [];
    items.slice(0, 600).forEach(function (it, i) {
      var lg = h('div', { class: 'cl' });
      if (it.img) lg.appendChild(NS.img(it.img));
      var cs = h('div', { class: 'cs' });
      var pr = h('div', { class: 'cprog' });
      var row = h('div', { class: 'ci' + (it.id === self.item.id ? ' cur' : '') }, [h('div', { class: 'cn', text: it.num ? String(it.num) : '' }), lg, h('div', { class: 'ct' }, [h('div', { class: 'cname', text: it.n }), cs, pr])]);
      row.addEventListener('click', function () { self.chI = i; self.pickChannel(); });
      row._it = it; row._cs = cs; row._pr = pr;
      rows.push(row);
      L.appendChild(row);
    });
    var fill = function () {
      var top = L.scrollTop, bot = top + L.clientHeight + 300, want = [];
      rows.forEach(function (row) {
        if (row.offsetTop + row.offsetHeight < top - 200 || row.offsetTop > bot) return;
        var e = NS.epgFor(row._it.id);
        if (e && e.now) {
          row._cs.textContent = NS.fmtClock(e.now.s) + '  ' + e.now.t;
          var pct = Math.min(100, Math.max(0, (Date.now() - e.now.s) / (e.now.e - e.now.s) * 100));
          row._pr.innerHTML = ''; row._pr.appendChild(NS.progEl(pct));
        } else want.push(row._it.id);
      });
      if (want.length) NS.needEpg(want.slice(0, 40));
    };
    var ft = 0;
    var fillSoon = function () { clearTimeout(ft); ft = setTimeout(fill, 120); };
    L.addEventListener('scroll', fillSoon, { passive: true });
    var onEpg = function () { if (self.chList !== L) document.removeEventListener('nsk-epg', onEpg); else fillSoon(); };
    document.addEventListener('nsk-epg', onEpg);
    var cur = rows.find(function (r) { return r.classList.contains('cur'); });
    requestAnimationFrame(function () {
      if (cur) L.scrollTop = Math.max(0, cur.offsetTop - L.clientHeight / 3);
      fill();
    });
  };
  Player.prototype.pickChannel = function () {
    var it = this.chItems[this.chI];
    if (!it) return;
    this.closePanel();
    if (it.id !== this.item.id) this.tune(it, this.chItems);
  };

  /** Player settings: which player/source, subtitle size, stream information. */
  Player.prototype.openSettings = function () {
    var self = this;
    this.panel = 'tracks';
    this.trItems = [];
    var box = h('div', { class: 'tracks' });
    var add = function (title, list) {
      if (!list.length) return;
      box.appendChild(h('h3', { text: title }));
      list.forEach(function (t) {
        var e = h('div', { class: 'ti two', onclick: function () { self.ti = self.trItems.indexOf(t); self.pickTrack(); } }, [h('span', { class: 'chk' }, t.on ? NS.icon('check') : null),
          h('span', { class: 'tl' }, [h('span', { text: t.label }), t.note ? h('small', { text: t.note }) : null])]);
        t.el = e; t.group = title;
        self.trItems.push(t);
        box.appendChild(e);
      });
    };
    // the sources of this title, and the screen's own player for HLS (if something stutters, try another)
    var srcs = (this.sources || []).map(function (x, i) {
      return { label: srcLabel(x), note: srcNote(x), on: i === self.si && !(self.live && self.tshift && self.tshift.url), act: function () { self.closePanel(); self.switchSource(i); } };
    });
    var cur = this.sources && this.sources[this.si];
    if (cur && cur.kind === 'hls' && window.Hls && window.Hls.isSupported() && this.video.canPlayType('application/vnd.apple.mpegurl')) {
      // iPhone/iPad use the screen's own by default (AirPlay needs it); elsewhere it is the fallback
      var iosDef = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
      var own = NS.store.get('engine', '') === 'native' || this.iosOwn();
      srcs.push({ label: own ? 'Använd Norrskens spelare' : 'Använd skärmens egen spelare', note: own ? 'skärmens egen används nu' + (iosDef ? ' (behövs för AirPlay)' : '') : 'om inget annat hjälper', act: function () {
        NS.store.set('engine', own ? (iosDef ? 'hlsjs' : '') : (iosDef ? '' : 'native'));
        self.closePanel();
        self.switchSource(self.si);
      } });
    }
    // live: through the server (steady) or straight from the provider (a little closer to live)
    if (this.live && this.item && this.item.t !== 'catchup' && !NS.iosNative(this.video)) {
      var viaSrv = this.relay();
      srcs.unshift({ label: viaSrv ? 'Spela direkt från leverantören' : 'Spela via servern (stabilare)', note: viaSrv ? 'via servern nu – jämnare bild, några sekunder efter' : 'för kanaler som hackar', act: function () {
        self.closePanel();
        var toDirect = function () { NS.store.set('steadyIds', NS.store.get('steadyIds', []).filter(function (x) { return x !== String(self.item.id); })); if (NS.steadyLive(self.item)) NS.store.set('steadyOff', true); self.endTshift(); self.startSource(0); };
        if (viaSrv) { self.goDirect(toDirect, function () { NS.toast('En annan enhet tittar på kanalen, så den går via servern', 'info'); }); return; }
        NS.store.set('steadyOff', false);
        NS.steadyLearn(self.item);
        self.startSource(0);
      } });
    }
    if (this.pipRows) { add('Bild', this.pipRows()); add('Hastighet', this.speedRows()); }
    add('Spelare', srcs);
    var size = NS.store.get('subSize', 'm');
    add('Undertextstorlek', SUB_SIZES.map(function (z) { return { label: z[1], on: z[0] === size, act: function () { self.setSubSize(z[0]); self.openSettings(); } }; }));
    var info = [{ label: this.infoOn ? 'Dölj streaminformation' : 'Visa streaminformation', on: !!this.infoOn, act: function () { self.closePanel(); self.toggleInfo(); } }];
    if (!this.live && this.tok) info.push({ label: 'Testa hastigheten', note: 'leverantör → server → den här skärmen', act: function () { self.closePanel(); self.speedTest(); } });
    add('Information', info);
    if (window.WebKitPlaybackTargetAvailabilityEvent && !this.live) {
      var aa = NS.store.get('airAudio', 'eac3');
      add('Ljud via AirPlay', [
        { label: 'Dolby Digital Plus 5.1', note: 'fungerar överallt', on: aa !== 'flac', act: function () { NS.store.set('airAudio', 'eac3'); self.openSettings(); } },
        { label: 'Okomprimerat (FLAC upp till 7.1)', note: 'om tv:n klarar det', on: aa === 'flac', act: function () { NS.store.set('airAudio', 'flac'); self.openSettings(); } }
      ]);
    }
    this.sideR.innerHTML = '';
    this.sideR.appendChild(h('div', { class: 'ph', text: 'Inställningar' }));
    this.sideR.appendChild(box);
    this.ti = Math.max(0, Math.min(this.ti || 0, this.trItems.length - 1));
    if (!this.panelWasSettings) this.ti = 0;
    this.panelWasSettings = true;
    this.paintTracks();
    this.sideR.classList.add('on');
    this.hideOsd();
  };
  /** Another source or player for the same title, from the same spot. */
  Player.prototype.switchSource = function (i) {
    if (!this.sources || !this.sources[i]) return;
    var at = this.live ? 0 : this.cur();
    if (this.live && this.tshift && this.tshift.url && !this.tshift.match) this.endTshift();
    this.si = i;
    NS.toast('Spelare: ' + srcLabel(this.sources[i]) + (NS.store.get('engine', '') === 'native' && this.sources[i].kind === 'hls' ? ' (tv:ns egen)' : ''), 'info');
    if (this.live && this.tshift && this.tshift.match) { this.startSource(0); return; }
    this.start = at;
    this.startSource(at);
  };
  Player.prototype.setSubSize = function (z, quiet) {
    var el = this.el;
    SUB_SIZES.forEach(function (x) { el.classList.toggle('subs-' + x[0], x[0] === z); });
    if (!quiet) { NS.store.set('subSize', z); NS.toast('Undertexter: ' + (SUB_SIZES.find(function (x) { return x[0] === z; }) || [0, ''])[1], 'sub'); }
  };
  /** Stream information in a corner: what plays, how, and how well. */
  Player.prototype.toggleInfo = function () {
    this.infoOn = !this.infoOn;
    if (!this.infoEl) { this.infoEl = h('div', { class: 'sinfo' }); this.el.appendChild(this.infoEl); }
    this.infoEl.classList.toggle('on', this.infoOn);
    if (this.infoOn) this.paintInfo();
  };
  Player.prototype.paintInfo = function () {
    var v = this.video, rows = [];
    var src = this.sources && this.sources[this.si];
    var engine = this.hls ? ('hls.js' + (window.ManagedMediaSource && !window.MediaSource ? ' (MMS)' : '')) : this.mp ? 'mpegts.js' : this.kind === 'native' || (src && src.kind === 'file') ? 'skärmens egen' : this.kind || '';
    var m = this.media || {}, pr = this.probe || {};
    var a = (pr.audio && (pr.audio.find(function (x) { return x.i === this.audioIdx; }, this) || pr.audio[0])) || { codec: m.a, ch: m.ch };
    var lvl = this.hls && this.hls.levels && this.hls.levels[this.hls.currentLevel];
    var buf = 0;
    try { buf = v.buffered.length ? v.buffered.end(v.buffered.length - 1) - v.currentTime : 0; } catch (e) { /* ignore */ }
    var q = v.getVideoPlaybackQuality ? v.getVideoPlaybackQuality() : null;
    rows.push(['Källa', this.live && this.tshift && this.tshift.url ? (this.tshift.match ? 'Matchinspelning (servern)' : this.relay() ? 'Live via servern (spelas inte in)' : 'Pausinspelning (servern)') : src ? srcLabel(src) : '–']);
    rows.push(['Spelare', engine]);
    rows.push(['Bild', (v.videoWidth ? v.videoWidth + '×' + v.videoHeight + ' (' + resLabel(v.videoWidth, v.videoHeight) + ')' : '–') + ((pr.video || m.v) ? ' · ' + String(pr.video || m.v).toUpperCase() : '') + ((pr.hdr || m.hdr) ? ' · ' + (pr.hdr || m.hdr) : '') + ((pr.sar || m.sar) && (pr.sar || m.sar) !== '1:1' ? ' · bildpunkter ' + (pr.sar || m.sar) + ', visas ' + (pr.dar || m.dar) : '')]);
    if (lvl && (lvl.codecSet || lvl.videoCodec)) rows.push(['Kodek', [lvl.videoCodec, lvl.audioCodec].filter(Boolean).join(' / ')]);
    rows.push(['Ljud', audioLabel(a.codec, a.ch) || '–']);
    if (lvl && lvl.bitrate) rows.push(['Bithastighet', (lvl.bitrate / 1e6).toFixed(1) + ' Mbit/s']);
    if (this.hls && this.hls.bandwidthEstimate) rows.push(['Nedladdning', (this.hls.bandwidthEstimate / 1e6).toFixed(1) + ' Mbit/s']);
    rows.push(['Buffert', buf.toFixed(1) + ' s']);
    if (q) rows.push(['Tappade bildrutor', q.droppedVideoFrames + ' av ' + q.totalVideoFrames]);
    this.infoEl.innerHTML = '';
    this.infoEl.appendChild(h('div', { class: 'sh', text: 'Streaminformation' }));
    rows.forEach(function (r) { this.infoEl.appendChild(h('div', { class: 'sr' }, [h('span', { text: r[0] }), h('b', { text: r[1] })])); }, this);
  };
  /** Films and series: "4K · HDR10 · Dolby Digital Plus 5.1" for a few seconds after the start. */
  Player.prototype.maybeBadge = function () {
    var self = this;
    if (this.live || this.badgeDone) return;
    this.badgeDone = true;
    setTimeout(function () {
      var v = self.video, m = self.media || {}, pr = self.probe || {};
      var res = resLabel(v.videoWidth || m.w, v.videoHeight || m.h || pr.height);
      var hdr = pr.hdr || m.hdr || '';
      var a = (pr.audio && (pr.audio.find(function (x) { return x.i === self.audioIdx; }) || pr.audio[0])) || { codec: m.a, ch: m.ch };
      var parts = [res, hdr, audioLabel(a.codec, a.ch)].filter(Boolean);
      if (!parts.length) return;
      if (self.badgeEl) self.badgeEl.remove();
      var b = self.badgeEl = h('div', { class: 'qbadge' }, parts.map(function (x, i) { return h('span', { class: i === 0 && /4K/.test(x) ? 'k4' : /HDR|Dolby Vision|HLG/.test(x) ? 'hdr' : null, text: x }); }));
      self.el.appendChild(b);
      requestAnimationFrame(function () { b.classList.add('on'); });
      setTimeout(function () { b.classList.remove('on'); setTimeout(function () { b.remove(); }, 900); }, 5000);
    }, 800);
  };
  /**
   * Is it the internet or the server? Measures the provider → server leg (other players fetch straight from the
   * provider and skip it) and the server → this screen leg, against what the film needs. Playback stops meanwhile:
   * the provider allows one connection.
   */
  Player.prototype.speedTest = function () {
    var self = this, tok = this.tok, at = this.cur();
    if (!tok) { NS.toast('Hastighetstestet finns för filmer och serier', 'info'); return; }
    if (!this.infoEl) { this.infoEl = h('div', { class: 'sinfo' }); this.el.appendChild(this.infoEl); }
    var show = function (rows, title) {
      self.infoOn = false; // the live numbers would overwrite the result
      self.infoEl.classList.add('on');
      self.infoEl.innerHTML = '';
      self.infoEl.appendChild(h('div', { class: 'sh', text: title || 'Hastighetstest' }));
      rows.forEach(function (r) { self.infoEl.appendChild(r.length === 1 ? h('p', { class: 'sv', text: r[0] }) : h('div', { class: 'sr' }, [h('span', { text: r[0] }), h('b', { text: r[1] })])); });
    };
    show([['Mäter leverantören → servern …']]);
    this.teardown();
    try { var u = 'rx/stop?t=' + encodeURIComponent(tok); if (navigator.sendBeacon) navigator.sendBeacon(u); else NS.api.post(u, {}); } catch (e) { /* ignore */ }
    var f = function (x) { return x ? x.toFixed(x < 10 ? 1 : 0) + ' Mbit/s' : '–'; };
    setTimeout(function () {
      NS.api.get('api/speedtest?t=' + encodeURIComponent(tok) + '&sec=8', 30000).then(function (a) {
        show([['Leverantören → servern', f(a.mbps)], ['Filmen behöver', a.need ? f(a.need) : 'okänt'], ['Mäter servern → den här skärmen …']]);
        var t0 = performance.now();
        return fetch('api/speedtest/down?mb=25', { cache: 'no-store' }).then(function (r) { return r.arrayBuffer(); }).then(function (b) {
          var dev = b.byteLength * 8 / ((performance.now() - t0) / 1000) / 1e6;
          var need = a.need || 0, verdict;
          if (a.err) verdict = 'Leverantören svarade inte ordentligt (' + a.err + ').';
          else if (need && a.mbps < need * 1.1) verdict = 'Leverantören hinner inte skicka filmen till servern i den takt den spelas. Det är leverantörens gräns per uppkoppling, inte mobilen eller wifi:t. Välj en mindre version (1080p).';
          else if (need && a.mbps < need * 2.2 && /4K/.test(resLabel(self.video.videoWidth, self.video.videoHeight) || '') ) verdict = 'Räcker i snitt, men 4K har toppar på 2–3 gånger snittet i actionscener. Leverantören skickar bara ' + f(a.mbps) + ' till den här filmen, så det kan stanna i de scenerna. Spelaren buffrar nu mer i förväg för att klara det.';
          else if (need && dev < need * 1.1) verdict = 'Servern får filmen tillräckligt snabbt, men nätet till den här skärmen (wifi) är för långsamt.';
          else if (need) verdict = 'Hastigheten räcker hela vägen. Stannar det ändå är det servern som inte hinner bearbeta filmen.';
          else verdict = 'Filmens bithastighet gick inte att läsa; jämför siffrorna med 25–80 Mbit/s för 4K och 8–15 Mbit/s för 1080p.';
          show([['Leverantören → servern', f(a.mbps)], ['Servern → den här skärmen', f(dev)], ['Filmen behöver', need ? f(need) : 'okänt'], [verdict]]);
          NS.diag('hastighet: leverantör→server ' + f(a.mbps) + ', server→skärm ' + f(dev) + ', filmen ' + f(need));
        });
      }).catch(function (e) { show([['Testet gick inte att köra: ' + ((e && e.message) || 'fel')]]); }).then(function () {
        if (self.dead || NS.router.stack.indexOf(self) < 0) return; // closed during the test: stay closed
        self.start = at;
        self.startSource(at);
        setTimeout(function () { if (self.infoEl && !self.infoOn) self.infoEl.classList.remove('on'); }, 20000);
      });
    }, 1200);
  };
  Player.prototype.closePanel = function () {
    this.panel = null;
    this.panelWasSettings = false;
    this.side.classList.remove('on');
    this.sideR.classList.remove('on');
    this.chList = null;
    if (!this.live) this.renderButtons();
  };

  /* ------------------------------------------------------------ errors */
  Player.prototype.showError = function (why) {
    var self = this;
    var es = this.sources && this.sources[this.si];
    NS.diag('FEL: ' + (why || 'okänt') + ' · ' + (this.item && this.item.t || '') + (this.item && this.item.ext ? ' .' + this.item.ext : '') + ' · ' + (es ? es.kind + (es.direct ? ' direkt' : ' via servern') : 'ingen källa') + (this.media ? ' · ' + (this.media.v || '') + ' ' + (this.media.h || '') + 'p ' + (this.media.a || '') : ' · filen gick inte att läsa på servern'));
    this.errShown = true;
    this.airEnd();
    clearTimeout(this.lpT);
    if (this.live && !(this.tshift && this.tshift.match)) { // live: nothing goes on reading behind the message, here or on the server
      if (this.relay()) this.endTshift();
      var ts = this.tshift;
      if (ts && ts.playing) { ts.pos = this.video.currentTime || ts.pos || 0; ts.playing = false; } // a pause recording: "Försök igen" goes on from here
      this.teardown();
    }
    this.errI = 0;
    this.errEl.innerHTML = '';
    var b1 = h('div', { class: 'btn focus', onclick: function () { self.retry(); } }, [NS.icon('refresh'), 'Försök igen']);
    var b2 = h('div', { class: 'btn', onclick: function () { self.exit(); } }, [NS.icon('back'), 'Tillbaka']);
    this.errBtns = [b1, b2];
    // a match is being recorded (the provider gives one connection): the way out is right here, not only on the start page
    if (this.recBlock) {
      var b3 = h('div', { class: 'btn', onclick: function () { NS.stopMatchRec(null, function () { self.recBlock = false; self.retry(); }); } }, [NS.icon('x'), 'Avbryt inspelning']);
      this.errBtns = [b3, b1, b2]; b3.classList.add('focus'); b1.classList.remove('focus');
    }
    this.errEl.appendChild(h('div', { class: 'box' }, [
      h('h2', { text: this.taken ? 'Spelas på en annan enhet' : this.live ? 'Kanalen går inte att spela just nu' : 'Det går inte att spela upp' }),
      h('p', { text: (why || 'Okänt fel') + (this.taken ? '. Tryck Försök igen för att titta här i stället.' : this.recBlock ? '' : '. Leverantören kan ha tillfälliga problem, eller så används alla tillåtna anslutningar på kontot.') }),
      this.media ? h('p', { style: 'opacity:.6;font-size:.8em', text: 'Fil: ' + [this.media.v, this.media.h ? this.media.h + 'p' : '', this.media.a ? 'ljud ' + this.media.a + (this.media.ch ? ' ' + this.media.ch + 'ch' : '') : ''].filter(Boolean).join(', ') + ' · skärmen klarar: ' + (NS.caps || 'grundformat') + (this.safeMode ? ' · full konvertering provad' : '') }) : null,
      h('div', { class: 'btns' }, this.errBtns)
    ]));
    this.errEl.classList.add('on');
  };
  Player.prototype.hideError = function () { this.errShown = false; this.taken = false; this.errEl.classList.remove('on'); };
  Player.prototype.retry = function () {
    this.hideError();
    this.relayTries = [];
    if (this.relay()) this.endTshift(); // live through the server: from the beginning, not the stream that failed
    if (this.item.t === 'catchup') { this.play(this.item, this.cur()); return; }
    this.si = 0;
    if (!this.sources) return this.play(this.item, this.start);
    this.startSource(this.live ? 0 : this.cur() || this.start);
  };

  /* ------------------------------------------------------------ keys */
  Player.prototype.onKey = function (a, e) {
    var v = this.video;
    this.autoCount = 0;
    if (this.skipOn && a === 'ok' && !this.panel && !this.nextOn && (!this.osdOn || (this.zone === 'bar' && (this.scrubbing === null || this.scrubbing === undefined)))) { this.skipIntro(); return; }
    if (this.nextOn && (a === 'left' || a === 'right')) {
      this.nextI = a === 'right' ? 1 : 0;
      this.nextBtns.forEach(function (b, i) { b.classList.toggle('focus', i === this.nextI); }, this);
      return;
    }
    if (this.nextOn && a === 'ok') { if (this.nextI === 1) { this.nextDismissed = true; this.hideNext(); } else this.playNext(true); return; }
    if (this.errShown) {
      if (a === 'left' || a === 'right') { this.errI = 1 - this.errI; this.errBtns.forEach(function (b, i) { b.classList.toggle('focus', i === this.errI); }, this); }
      else if (a === 'ok') { if (this.errI === 0) this.retry(); else this.exit(); }
      else if (a === 'back') this.exit();
      else if (this.live && (a === 'up' || a === 'chup')) { this.hideError(); this.zap(1); }
      else if (this.live && (a === 'down' || a === 'chdn')) { this.hideError(); this.zap(-1); }
      return;
    }
    if (a === 'stop') { this.exit(); return; }
    if (this.panel === 'channels') {
      if (a === 'up') { if (this.chI > 0) this.chI--; else this.chI = Math.max(0, this.chItems.length - 1); this.paintChannels(); }
      else if (a === 'down') { if (this.chI < this.chItems.length - 1) this.chI++; else this.chI = 0; this.paintChannels(); }
      else if (a === 'chup') { this.chI = Math.max(0, this.chI - 8); this.paintChannels(); }
      else if (a === 'chdn') { this.chI = Math.min(this.chItems.length - 1, this.chI + 8); this.paintChannels(); }
      else if (a === 'left') this.switchCat(-1);
      else if (a === 'right') this.switchCat(1);
      else if (a === 'ok') this.pickChannel();
      else if (a === 'back') this.closePanel();
      return;
    }
    if (this.panel === 'tracks') {
      if (a === 'up' && this.ti > 0) { this.ti--; this.paintTracks(); }
      else if (a === 'down' && this.ti < this.trItems.length - 1) { this.ti++; this.paintTracks(); }
      else if (a === 'ok') this.pickTrack();
      else if (a === 'back' || a === 'left') this.closePanel();
      return;
    }
    if (a === 'playpause' || a === 'play' || a === 'pause') {
      if (this.live) { this.livePlayPause(a === 'play' ? true : a === 'pause' ? false : null); return; }
      if (a === 'play' || (a === 'playpause' && v.paused)) this.playPromise(); else v.pause();
      this.showOsd(v.paused);
      return;
    }

    if (this.live && this.tshift && (a === 'ff' || a === 'rw')) {
      // behind live: ▶▶ back to live, ◀◀ ten seconds back in what was recorded
      if (a === 'ff') this.goLive();
      else if (this.tshift.playing) { try { v.currentTime = Math.max(0, v.currentTime - 10); } catch (e) { /* ignore */ } this.paintTshift(); }
      return;
    }
    if (this.live) {
      if (this.tshift && this.tshift.mode === 'rec' && !this.relay() && (a === 'left' || a === 'right')) { this.seekRec(this.recPos() + (a === 'left' ? -10 : 10)); this.showOsd(); return; }
      if (a === 'up' || a === 'chup') this.zap(1);
      else if (a === 'down' || a === 'chdn') this.zap(-1);
      else if (a === 'ok' && !this.osdOn) this.showOsd();
      else if (a === 'ok' || a === 'left') this.openChannels();
      else if (a === 'right') {
        var o = this.trackOptions();
        if (o.audio.length > 1 || o.subs.length > 1) this.openTracks();
        else { this.showOsd(); NS.toast('Den här kanalen har inga fler ljudspår eller undertexter', 'info'); }
      }
      else if (a === 'yellow' || a === 'num0' && !this.numBuf) { this.lastChannel(); }
      else if (a === 'back') this.exit();
      else if (a.indexOf('num') === 0) this.numKey(a.slice(3));
      else if (a === 'info' || a === 'blue') { NS.router.push(new NS.Guide({ cat: this.cat, player: this })); }
      else if (a === 'green') { var it0 = this.item; NS.toggleList(it0).then(function () { NS.state.dirty = true; }); }
      else if (a === 'red') this.restartProgramme();
      return;
    }

    // VOD
    if (this.nextOn) {
      if (a === 'ok') { this.playNext(true); return; }
      if (a === 'back') { this.nextDismissed = true; this.hideNext(); return; }
    }
    if (a === 'back') {
      if (this.scrubbing !== null && this.scrubbing !== undefined) { this.scrubbing = null; this.bar.classList.remove('scrub'); this.tick(); return; }
      this.exit();
      return;
    }
    var wasHidden = !this.osdOn;
    if (a === 'ff') { this.scrub(1, e && e.repeat); return; }
    if (a === 'rw') { this.scrub(-1, e && e.repeat); return; }
    if (this.zone === 'bar') {
      if (a === 'left') this.scrub(-1, e && e.repeat);
      else if (a === 'right') this.scrub(1, e && e.repeat);
      else if (a === 'ok') {
        // like moving the mouse: the time left and the buttons, gone again after 5 s without a press
        if (this.scrubbing !== null && this.scrubbing !== undefined) this.commitScrub();
        else this.showOsd(v.paused);
      } else if (a === 'down') {
        if (wasHidden) { this.showOsd(); return; }
        this.zone = 'btns'; this.paintZone(); this.showOsd();
      } else if (a === 'up') this.showOsd();
      return;
    }
    // buttons zone
    if (a === 'left' && this.bi > 0) this.bi--;
    else if (a === 'right' && this.bi < this.btns.length - 1) this.bi++;
    else if (a === 'up') { this.zone = 'bar'; this.showOsd(); }
    else if (a === 'ok') { this.pressBtn(); return; }
    this.paintZone();
    this.showOsd();
  };

  /* ------------------------------------------------------------ skip intro (learned per series) */
  // When someone jumps 30–150 s forward during the first 6 minutes of an episode, remember it as the intro
  // and offer "Hoppa över intro" at the same spot in the next episodes.
  Player.prototype.learnIntro = function (from, to) {
    var it = this.item, self = this;
    if (it.t !== 'episode' || !it.sid) return;
    var jump = to - from;
    // jumped back shortly after skipping: the intro guess was wrong
    if (this.skippedAt && Date.now() - this.skippedAt < 20000 && jump < -15) {
      this.skippedAt = 0;
      NS.api.post('api/intro/' + encodeURIComponent(it.sid), { bad: true }).then(function (r) { NS.introCache[it.sid] = r && r.to ? r : null; }).catch(function () {});
      return;
    }
    if (from > 420 || jump < 20 || jump > 180) return;
    NS.api.post('api/intro/' + encodeURIComponent(it.sid), { from: from, to: to }).then(function (r) { NS.introCache[it.sid] = r && r.to ? r : null; self.introTick(); }).catch(function () {});
  };
  Player.prototype.introTick = function () {
    var it = this.item, self = this;
    if (it.t !== 'episode' || !it.sid || !this.skipEl) return;
    if (!(it.sid in NS.introCache)) {
      NS.introCache[it.sid] = null;
      NS.api.get('api/intro/' + encodeURIComponent(it.sid)).then(function (r) { NS.introCache[it.sid] = r && r.to ? r : null; }).catch(function () {});
      return;
    }
    var iv = NS.introCache[it.sid];
    var c = this.cur();
    var on = !!iv && c >= iv.from && c < iv.to - 3 && !this.introDone;
    if (on !== this.skipOn) { this.skipOn = on; this.skipEl.classList.toggle('on', on); }
  };
  Player.prototype.skipIntro = function () {
    var iv = NS.introCache[this.item.sid];
    if (!iv) return;
    this.introDone = true;
    this.skippedAt = Date.now();
    this.skipOn = false;
    this.skipEl.classList.remove('on');
    this.seekTo(iv.to);
  };

  /* ------------------------------------------------------------ mouse (Mac/PC browser) */
  Player.prototype.mouseUi = function () {
    var self = this, el = this.el;
    this.airUi(h('button', { class: 'mbtn tair mac', 'aria-label': 'AirPlay', title: 'AirPlay', onclick: function (e) { e.stopPropagation(); self.airplay(); } }, [NS.icon('airplay')]));
    el.classList.add('mouse');
    var hideT = null;
    el.addEventListener('mousemove', function () {
      el.classList.remove('nocursor');
      self.showOsd();
      clearTimeout(hideT);
      hideT = setTimeout(function () { if (!self.osdOn) el.classList.add('nocursor'); }, 5000);
    });
    var close = h('button', { class: 'mbtn mclose', 'aria-label': 'Stäng' }, NS.icon('back'));
    close.addEventListener('click', function (e) { e.stopPropagation(); self.exit(); });
    this.osd.appendChild(close);
    if (el.requestFullscreen) {
      var fsb = h('button', { class: 'mbtn mfs', 'aria-label': 'Helskärm' }, NS.icon('fs'));
      fsb.addEventListener('click', function (e) { e.stopPropagation(); if (document.fullscreenElement) document.exitFullscreen(); else el.requestFullscreen(); });
      this.osd.appendChild(fsb);
    }
    if (this.live && !this.lctl) {
      // live: a pause button (the space bar works too); the TV4 Play-style control row has its own
      var pp = h('button', { class: 'mbtn mpp', 'aria-label': 'Pausa' }, NS.icon('pause'));
      pp.addEventListener('click', function (e) { e.stopPropagation(); self.livePlayPause(); });
      var syncPP = function () { pp.innerHTML = ''; var p0 = self.tshift ? !self.tshift.playing || self.video.paused : self.video.paused; pp.appendChild(NS.icon(p0 ? 'play' : 'pause')); };
      this.video.addEventListener('play', syncPP);
      this.video.addEventListener('pause', syncPP);
      this.osd.appendChild(pp);
    }
    // click the picture: play/pause (live: channel list); double click: full screen
    el.addEventListener('click', function (e) {
      if (e.target.closest && e.target.closest('button, .btn, .bar, .panel-side, .nextup, .perror, .ci, .ti, .skip-intro')) return;
      if (self.live) { if (self.panel) self.closePanel(); else self.openChannels(); return; }
      if (self.video.paused) self.playPromise(); else self.video.pause();
      self.showOsd(self.video.paused);
    });
    el.addEventListener('dblclick', function () { if (!el.requestFullscreen) return; if (document.fullscreenElement) document.exitFullscreen(); else el.requestFullscreen(); });
    // seek bar: click or drag
    if (this.bar) {
      var at = function (e) { var r = self.bar.getBoundingClientRect(); return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * self.duration(); };
      var drag = false;
      var move = function (e) { if (!drag) return; self.scrubbing = at(e); self.tick(); };
      var up = function () { if (!drag) return; drag = false; self.commitScrub(); };
      this.bar.style.cursor = 'pointer';
      this.bar.addEventListener('mousedown', function (e) { if (!self.duration()) return; drag = true; self.scrubbing = at(e); self.bar.classList.add('scrub'); self.showOsd(true); self.tick(); e.preventDefault(); });
      window.addEventListener('mousemove', move);
      window.addEventListener('mouseup', up);
      this._winOff = function () { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); };
    }
  };

  /* ------------------------------------------------------------ touch controls (phones/tablets) */
  /** A short "−10 s" / "+10 s" on the side that was double tapped. */
  Player.prototype.flashSeek = function (side) {
    var self = this;
    if (!this.seekFx) { this.seekFx = h('div', { class: 'seekfx' }); this.el.appendChild(this.seekFx); }
    var fx = this.seekFx;
    fx.textContent = (side < 0 ? '−' : '+') + '10 s';
    fx.className = 'seekfx ' + (side < 0 ? 'l' : 'r');
    void fx.offsetWidth;
    fx.classList.add('on');
    clearTimeout(this.seekFxT);
    this.seekFxT = setTimeout(function () { fx.classList.remove('on'); }, 600);
  };
  /** The way to the TV, in every Safari: the phone, the iPad and the computer. */
  Player.prototype.airUi = function (air) {
    var self = this;
    // a Nest Hub or Chromecast through Home Assistant: from any browser, not only Safari
    if (NS.canCast && NS.canCast()) {
      this.osd.appendChild(h('button', { class: (NS.touch ? 'tbtn' : 'mbtn') + ' tcast', 'aria-label': 'Spela på hubben', title: 'Spela på hubben', onclick: function (e) { e.stopPropagation(); NS.castFrom(self); } }, [NS.icon('cast')]));
      this.el.classList.add('hascast');
    }
    if (window.WebKitPlaybackTargetAvailabilityEvent) this.el.classList.add('hasair');
    // AirPlay: iPhone Safari has no element fullscreen, so this must not depend on the fullscreen button.
    // Always shown in Safari (the picker says itself when no Apple TV is found); dimmed while none is seen.
    if (window.WebKitPlaybackTargetAvailabilityEvent) {
      // a film on the phone plays in Norrsken's player: this button is the way to the TV, so say so
      if (NS.touch && !this.live) { air.classList.add('tv'); air.appendChild(h('span', { text: 'Spela på tv' })); }
      this.osd.appendChild(air);
      this.video.addEventListener('webkitplaybacktargetavailabilitychanged', function (e) { air.classList.toggle('dim', e.availability !== 'available'); });
      this.video.addEventListener('webkitcurrentplaybacktargetiswirelesschanged', function () {
        var on = !!self.video.webkitCurrentPlaybackTargetIsWireless;
        air.classList.toggle('on', on);
        var vs = self.video.currentSrc || '';
        NS.diag('AirPlay ' + (on ? 'på' : 'av') + ': motor ' + (self.hls ? 'hls.js' : self.mp ? 'mpegts' : self.kind || '?') + (self.airNative ? ', Safaris egen spelare' : '') + ', källa ' + (/^blob:/.test(vs) ? 'Media Source (bara ljud når tv:n)' : vs.replace(/\?.*$/, '').replace(/^https?:\/\/[^/]+/, '')) + (self.live ? ', live' : ', film'));
        self.airState(on);
      });
    }
  };
  Player.prototype.touchUi = function () {
    var self = this;
    var el = this.el;
    el.classList.add('touch');
    var btn = function (cls, icon, fn, label) {
      var b = h('button', { class: 'tbtn ' + cls, 'aria-label': label || '' }, NS.icon(icon));
      b.addEventListener('click', function (e) { e.stopPropagation(); fn(); self.showOsd(self.video.paused); });
      return b;
    };
    this.osd.appendChild(btn('tclose', 'back', function () { self.exit(); }, 'Stäng'));
    this.airUi(btn('tair', 'airplay', function () { self.airplay(); }, 'AirPlay'));
    if (!(el.requestFullscreen || el.webkitRequestFullscreen)) el.classList.add('nofs');
    else {
      this.osd.appendChild(btn('tfs', 'fs', function () {
        var d = document;
        if (d.fullscreenElement || d.webkitFullscreenElement) (d.exitFullscreen || d.webkitExitFullscreen).call(d);
        else {
          var r = (el.requestFullscreen || el.webkitRequestFullscreen).call(el);
          if (r && r.then && screen.orientation && screen.orientation.lock) r.then(function () { screen.orientation.lock('landscape').catch(function () {}); });
        }
      }, 'Helskärm'));
    }
    this.tPlay = btn('tplay', 'pause', function () { if (self.live) self.livePlayPause(); else if (self.video.paused) self.playPromise(); else self.video.pause(); }, 'Spela/pausa');
    var mid = this.live
      ? [btn('tside', 'up', function () { self.zap(1); }, 'Nästa kanal'), this.tPlay, btn('tside', 'down', function () { self.zap(-1); }, 'Föregående kanal')]
      : [btn('tside', 'rw', function () { self.seekTo(self.cur() - 10); }, 'Bakåt 10 s'), this.tPlay, btn('tside', 'ff', function () { self.seekTo(self.cur() + 10); }, 'Framåt 10 s')];
    this.osd.appendChild(h('div', { class: 'tmid' }, mid));
    if (this.live && this.lctl) {
      // one row of icon buttons with a short word under each (the phone is narrow): no second row on top of it
      var kids = [].slice.call(this.lctl.children);
      var rw = kids[1], ff = kids[2];
      rw.lastChild.textContent = '−10 s'; ff.lastChild.textContent = '+10 s';
      var tb = function (icon, label, fn) { return h('button', { class: 'btn', onclick: function (e) { e.stopPropagation(); fn(); self.showOsd(); } }, [NS.icon(icon), label]); };
      this.lSetB.lastChild.textContent = 'Mer';
      this.lctl.innerHTML = '';
      // five at most: jumping 10 s is a double tap on the picture (and the bar), sound and subtitles are one panel
      [tb('chans', 'Kanaler', function () { self.openChannels(); }),
        tb('guide', 'Tv-guide', function () { if (NS.mOpenLive) NS.mOpenLive(self.cat); else self.exit(); }),
        tb('sub', 'Ljud & text', function () { self.openTracks(); }),
        this.item.arc ? tb('restart', 'Starta om', function () { self.restartProgramme(); }) : null,
        this.lSetB].forEach(function (b) { if (b) self.lctl.appendChild(b); });
      this.lctl.classList.add('tl');
    }
    var sync = function () { self.tPlay.innerHTML = ''; self.tPlay.appendChild(NS.icon(self.video.paused ? 'play' : 'pause')); };
    this.video.addEventListener('play', sync);
    this.video.addEventListener('pause', sync);
    /*
     * Live TV with a finger: swipe up on the picture for the channel list – no going back to the guide. Swiping down
     * closes the list. (No sideways swipe: it changed channel by mistake.)
     */
    if (this.live) {
      var sx = 0, sy = 0, st = 0, from = null;
      el.addEventListener('touchstart', function (e) {
        var t = e.touches[0];
        from = e.target; sx = t.clientX; sy = t.clientY; st = Date.now();
      }, { passive: true });
      el.addEventListener('touchend', function (e) {
        if (!from || e.changedTouches.length !== 1) return;
        var onPanel = from.closest && from.closest('.panel-side');
        var onCtl = from.closest && from.closest('.bar, .tsrow, .lctl, .obtns, .nextup, .perror');
        from = null;
        if (onCtl || Date.now() - st > 700) return;
        var t = e.changedTouches[0], dx = t.clientX - sx, dy = t.clientY - sy;
        if (onPanel) { if (dy > 90 && Math.abs(dy) > Math.abs(dx) * 1.5 && self.panel === 'channels') { var L = self.chList; if (!L || L.scrollTop <= 0) self.closePanel(); } return; }
        if (self.panel) return;
        if (dy < -70 && Math.abs(dy) > Math.abs(dx) * 1.5) self.openChannels();
      }, { passive: true });
    }
    // tap anywhere: show/hide controls; double tap on the left or right third: 10 s back or on (as in the big apps)
    var lastTap = 0, lastSide = 0;
    el.addEventListener('click', function (e) {
      if (e.target.closest && e.target.closest('button, .btn, .bar, .panel-side, .nextup, .perror, .ci, .ti')) return;
      var w = el.clientWidth || 1, x = e.clientX;
      var side = x < w / 3 ? -1 : x > w * 2 / 3 ? 1 : 0;
      var now = Date.now();
      var canSeek = !self.live || (self.tshift && self.tshift.mode === 'rec' && self.tshift.url && !self.relay());
      if (side && canSeek && side === lastSide && now - lastTap < 350) {
        lastTap = 0;
        if (self.live) self.seekRec(self.recPos() + side * 10); else self.seekTo(self.cur() + side * 10);
        self.flashSeek(side);
        self.showOsd();
        return;
      }
      lastTap = now; lastSide = side;
      if (self.osdOn) self.hideOsd(); else self.showOsd();
    });
    // drag on the progress bar
    if (this.bar) {
      var at = function (e) {
        var r = self.bar.getBoundingClientRect();
        var x = (e.touches ? e.touches[0].clientX : e.clientX) - r.left;
        return Math.max(0, Math.min(1, x / r.width)) * self.duration();
      };
      var drag = false;
      var down = function (e) { if (!self.duration()) return; drag = true; self.scrubbing = at(e); self.bar.classList.add('scrub'); self.showOsd(true); self.tick(); e.preventDefault(); };
      var move = function (e) { if (!drag) return; self.scrubbing = at(e); self.tick(); e.preventDefault(); };
      var up = function () { if (!drag) return; drag = false; self.commitScrub(); };
      this.bar.addEventListener('touchstart', down, { passive: false });
      this.bar.addEventListener('touchmove', move, { passive: false });
      this.bar.addEventListener('touchend', up);
      this.bar.addEventListener('mousedown', down);
      window.addEventListener('mousemove', move);
      window.addEventListener('mouseup', up);
      this._winOff = function () { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); };
    }
    // channel list: tap the arrows to switch category, tap outside to close
    this.side.addEventListener('click', function (e) {
      var arr = e.target.closest && e.target.closest('.arr');
      if (arr) { var r = arr.getBoundingClientRect(); self.switchCat(e.clientX < r.left + r.width / 2 ? -1 : 1); }
    });
    // phones: go full screen sideways right away (we are still inside the tap that started playback)
    var portrait = window.innerHeight > window.innerWidth;
    if (portrait && (el.requestFullscreen || el.webkitRequestFullscreen) && !/[?&]nofs/.test(location.search)) {
      try {
        var fr = (el.requestFullscreen || el.webkitRequestFullscreen).call(el);
        if (fr && fr.then) fr.then(function () { if (screen.orientation && screen.orientation.lock) screen.orientation.lock('landscape').catch(function () {}); }).catch(function () {});
      } catch (e) { /* not allowed: controls still work in portrait */ }
    }
    this.showOsd();
    var closer = function (e) { if (self.panel && !(e.target.closest && e.target.closest('.panel-side, .tlive, .obtns'))) { e.stopPropagation(); self.closePanel(); } };
    el.addEventListener('click', closer, true);
  };

  NS.Player = Player;
})();
