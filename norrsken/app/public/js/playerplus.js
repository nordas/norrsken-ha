/* Norrsken player extras: playback speed, picture in picture, and the lock screen / media keys. */
(function () {
  'use strict';
  var NS = window.NS;
  var P = NS.Player.prototype;
  var SPEEDS = [[0.75, '0,75×'], [1, 'Normal'], [1.25, '1,25×'], [1.5, '1,5×'], [2, '2×']];

  /* ------------------------------------------------------------ speed (films and series; the TV sets its own over AirPlay) */
  P.setSpeed = function (r) {
    this.speed = r;
    try { this.video.defaultPlaybackRate = r; this.video.playbackRate = r; } catch (e) { /* not on this screen */ }
  };
  P.speedRows = function () {
    var self = this, now = this.speed || 1;
    if (this.live || this.airNative || this.onTv) return [];
    return SPEEDS.map(function (s) { return { label: s[1], on: s[0] === now, act: function () { self.setSpeed(s[0]); self.closePanel(); NS.toast(s[0] === 1 ? 'Normal hastighet' : 'Hastighet ' + s[1], 'ff'); } }; });
  };

  /* ------------------------------------------------------------ picture in picture */
  P.pipKind = function () {
    var v = this.video;
    if (this.airNative || this.onTv || /Titan|SmartTV|Web0S|webOS|Tizen|VIDAA|\bTV\b/i.test(navigator.userAgent)) return '';
    if (document.pictureInPictureEnabled && v.requestPictureInPicture) return 'std';
    try { if (v.webkitSupportsPresentationMode && v.webkitSupportsPresentationMode('picture-in-picture')) return 'webkit'; } catch (e) { /* no picture yet */ }
    return '';
  };
  P.pipOn = function () { return document.pictureInPictureElement === this.video || this.video.webkitPresentationMode === 'picture-in-picture'; };
  P.togglePip = function () {
    var v = this.video, on = this.pipOn(), no = function () { NS.toast('Bild i bild gick inte att starta här', 'info'); };
    try {
      if (this.pipKind() === 'webkit') { v.webkitSetPresentationMode(on ? 'inline' : 'picture-in-picture'); return; }
      var p = on ? document.exitPictureInPicture() : v.requestPictureInPicture();
      if (p && p.catch) p.catch(no);
    } catch (e) { no(); }
  };
  P.pipRows = function () {
    var self = this;
    if (!this.pipKind()) return [];
    return [{ label: this.pipOn() ? 'Stäng bild i bild' : 'Bild i bild', note: 'en liten ruta ovanpå annat', on: this.pipOn(), act: function () { self.togglePip(); self.closePanel(); } }];
  };

  /* ------------------------------------------------------------ lock screen, headphones, the keyboard's media keys */
  var ms = navigator.mediaSession;
  var set = function (a, fn) { try { ms.setActionHandler(a, fn); } catch (e) { /* unknown here */ } };
  P.sessionInfo = function () {
    if (!ms || !window.MediaMetadata || this.dead) return;
    var it = this.item, self = this, live = this.live;
    var img = it.img || (this.series && this.series.img) || '';
    var art = [];
    try { if (img) art = [{ src: new URL(img, location.href).href }]; } catch (e) { /* no picture */ }
    try { ms.metadata = new window.MediaMetadata({ title: it.n || 'Norrsken', artist: it.t === 'episode' ? [it.sn, NS.epCode(it)].filter(Boolean).join(' · ') : live ? 'Live' : it.sn || '', artwork: art }); } catch (e) { /* ignore */ }
    set('play', function () { if (live) self.livePlayPause(true); else self.playPromise(); });
    set('pause', function () { if (live) self.livePlayPause(false); else self.video.pause(); });
    set('seekbackward', live ? null : function (d) { self.seekTo(self.cur() - (d && d.seekOffset || 10)); });
    set('seekforward', live ? null : function (d) { self.seekTo(self.cur() + (d && d.seekOffset || 10)); });
    set('seekto', live ? null : function (d) { if (d && d.seekTime >= 0 && !d.fastSeek) self.seekTo(d.seekTime); });
    // (iOS shows either 10 s or next/previous: only what there is)
    set('nexttrack', !live && this.nextEp() ? function () { self.playNext(true); } : null);
    set('previoustrack', null);
    this.sessionPos();
  };
  P.sessionPos = function () {
    if (!ms || !ms.setPositionState || this.dead) return;
    var d = this.live ? 0 : this.duration();
    try {
      if (d > 0) ms.setPositionState({ duration: d, position: Math.max(0, Math.min(d, this.cur())), playbackRate: this.video.playbackRate || 1 });
      else ms.setPositionState();
    } catch (e) { /* ignore */ }
  };

  var play = P.play, activate = P.activate, destroy = P.destroy;
  P.activate = function (first) {
    var self = this, r = activate.apply(this, arguments);
    if (first) {
      // a new source (the next episode, a jump) starts at the chosen speed
      this.video.addEventListener('playing', function () {
        var r = self.airNative || self.onTv ? 1 : self.speed; // (over AirPlay: ordinary speed)
        if (!self.live && self.speed && self.video.playbackRate !== r) self.video.playbackRate = r;
        self.sessionInfo();
      });
      this.video.addEventListener('seeked', function () { self.sessionPos(); });
      this.video.addEventListener('ratechange', function () { self.sessionPos(); });
    }
    return r;
  };
  P.play = function () { var r = play.apply(this, arguments); this.sessionInfo(); return r; };
  P.destroy = function () {
    if (this.pipOn()) this.togglePip();
    var r = destroy.apply(this, arguments);
    var top = NS.router.top && NS.router.top();
    if (ms && !(top && top !== this && top.video)) {
      try { ms.metadata = null; } catch (e) { /* ignore */ }
      ['play', 'pause', 'seekbackward', 'seekforward', 'seekto', 'nexttrack'].forEach(function (a) { set(a, null); });
    }
    return r;
  };
})();
