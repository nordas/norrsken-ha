/*
 * Trailers: opening a film or a series starts its trailer in the picture at the top, by itself, with sound – or
 * without, where the browser wants a touch in the picture first (iPhone, iPad); a button turns it on there. It comes from YouTube's own player, so the provider's one
 * connection is never used for it. Not in a kids profile, and not when previews are turned off in the settings.
 */
(function () {
  'use strict';
  var NS = window.NS;
  var h = NS.h;
  var HOST = 'https://www.youtube-nocookie.com';
  var TV = /Titan|SmartTV|Web0S|webOS|Tizen|VIDAA|\bTV\b/i.test(navigator.userAgent); // no pointer to press the sound button with
  var cache = {}, cur = null;
  var left = null; // the trailer that ended because its picture went out of sight: { k, i, at }
  var noSound = false; // this browser said no to sound without a touch: not tried again (each try stops the picture a moment)

  var blocked = false; // no video starts by itself here just now (iPhone in Low Power Mode): one tap in the picture instead
  document.addEventListener('visibilitychange', function () { if (!document.hidden) blocked = false; }); // perhaps the mode was turned off

  function mode() { return (NS.status && NS.status.previews) || 'sound'; }

  /** The YouTube ids to try, best first. */
  function keysOf(it) {
    var k = it.t + ':' + it.id;
    if (!cache[k]) {
      cache[k] = NS.api.get('api/trailer/' + it.t + '/' + encodeURIComponent(it.id)).then(function (r) { return r.keys || []; });
      cache[k].catch(function () { delete cache[k]; });
    }
    return cache[k];
  }

  function post(job, func, args) {
    try { job.frame.contentWindow.postMessage(JSON.stringify({ event: 'command', func: func, args: args || [], id: 1, channel: 'widget' }), HOST); } catch (e) { /* gone */ }
  }

  window.addEventListener('message', function (e) {
    var job = cur;
    if (!job || !job.frame || e.origin !== HOST || e.source !== job.frame.contentWindow) return;
    var m; try { m = typeof e.data === 'string' ? JSON.parse(e.data) : e.data; } catch (x) { return; }
    if (!m) return;
    if (!job.heard) heard(job);
    if (m.event === 'onError') { NS.diag('trailer: fel ' + m.info + ' (' + job.keys[job.i] + ')'); next(job); return; }
    if (m.info && m.info.currentTime > 0) job.at = m.info.currentTime;
    var s = m.event === 'onStateChange' ? m.info : (m.event === 'infoDelivery' || m.event === 'initialDelivery') && m.info ? m.info.playerState : undefined;
    if (s === undefined || s === null) return;
    job.state = s;
    if (s === 1) playing(job);
    else if (s === 0) finish(job);
    else if (s === 2 && job.askSound) quiet(job); // the browser would not have sound without a touch: go on without
  });

  function playing(job) {
    clearTimeout(job.guard);
    if (job.on) return;
    job.on = true;
    if (job.own) { job.host.classList.add('tron'); return; } // started with a tap, with YouTube's own buttons
    blocked = false;
    job.box.classList.add('on');
    job.btn.classList.add('on');
    job.host.classList.add('tron');
    if (TV) paintBtn(job);
    if (mode() === 'sound' && !job.user && !noSound && NS.store.get('trSound', 'on') !== 'off') sound(job, true);
    NS.trailer.tvButton();
  }
  /** The person's own choice: remembered for the next trailers. */
  function choose(job) { NS.store.set('trSound', job.loud ? 'off' : 'on'); sound(job, !job.loud); }
  function paintBtn(job) {
    if (TV && job.on) document.dispatchEvent(new Event('nsk-trailer')); // a page with its own row of buttons shows it there
    if (job.tvb) { job.tvb.innerHTML = ''; job.tvb.appendChild(NS.icon(job.loud ? 'audio' : 'mute')); job.tvb.appendChild(document.createTextNode(job.loud ? 'Ljud på' : 'Ljud av')); }
    job.btn.innerHTML = '';
    job.btn.appendChild(NS.icon(job.loud ? 'audio' : 'mute'));
    job.btn.setAttribute('aria-label', job.loud ? 'Stäng av ljudet' : 'Sätt på ljudet');
    job.btn.appendChild(h('span', { text: job.loud ? 'Ljud på' : 'Ljud av' }));
  }
  function sound(job, on) {
    job.loud = on;
    clearTimeout(job.askT);
    if (on) {
      job.askSound = true;
      post(job, 'unMute'); post(job, 'setVolume', [100]); post(job, 'playVideo');
      job.askT = setTimeout(function () { job.askSound = false; }, 1500);
    } else { job.askSound = false; post(job, 'mute'); }
    paintBtn(job);
  }
  /** Sound was refused. Asked for with a tap: YouTube's own buttons instead, one tap in the picture away. Otherwise on without sound. */
  function quiet(job) {
    var asked = job.user;
    clearTimeout(job.askT);
    job.askSound = false;
    job.loud = false;
    if (asked) { own(job); return; }
    noSound = true;
    post(job, 'mute'); post(job, 'playVideo');
    paintBtn(job);
  }

  /** YouTube's own picture and buttons: a tap there starts the trailer, with sound. */
  function own(job) {
    job.own = true;
    job.box.classList.add('own');
    if (job.host.parentNode) job.host.parentNode.classList.add('trown');
    job.btn.style.display = 'none';
    load(job, job.keys[job.i], true);
  }
  /** Nothing plays by itself in this browser now. The start page keeps its picture; on a title's own page one tap starts it. */
  function refused(job) {
    if (cur !== job || job.on || job.own) return;
    NS.diag('trailer: startade inte själv (' + (job.heard ? 'läge ' + job.state : 'inget svar från YouTube') + ')');
    if (job.heard) blocked = true;
    if (job.host.closest && job.host.closest('.hero')) { NS.trailer.stop(); left = null; return; }
    own(job);
  }
  /** The first word from YouTube's player: it is there, so a trailer that does not begin soon is one that may not. */
  function heard(job) {
    job.heard = true;
    clearInterval(job.hail);
    if (TV || job.own) return;
    job.wait = setTimeout(function late() {
      if (cur !== job || job.on || job.own) return;
      if (job.state === 3) { job.wait = setTimeout(late, 1000); return; } // it loads: as long as the guard below lets it
      refused(job);
    }, 2500);
  }

  function load(job, key, own) {
    if (job.frame) job.frame.remove();
    clearInterval(job.hail); clearTimeout(job.wait);
    job.heard = false; job.state = undefined;
    var f = job.frame = h('iframe', {
      title: 'Trailer', allow: 'autoplay; encrypted-media; picture-in-picture', referrerpolicy: 'strict-origin-when-cross-origin', tabindex: '-1',
      src: HOST + '/embed/' + key + '?autoplay=1&mute=' + (own ? 0 : 1) + '&playsinline=1&controls=' + (own ? 1 : 0) + '&rel=0&fs=0&disablekb=1&iv_load_policy=3&enablejsapi=1' + (job.at > 2 ? '&start=' + Math.floor(job.at) : '') + '&origin=' + encodeURIComponent(location.origin)
    });
    // said again until it answers, as YouTube's own script does: its player may not listen yet when the page has loaded
    var hail = function () { try { f.contentWindow.postMessage(JSON.stringify({ event: 'listening', id: 1, channel: 'widget' }), HOST); } catch (e) { /* gone */ } };
    f.addEventListener('load', function () { if (cur !== job || job.frame !== f) return; hail(); clearInterval(job.hail); if (!job.heard) job.hail = setInterval(hail, 250); });
    job.box.appendChild(f);
    clearTimeout(job.guard);
    if (!own) job.guard = setTimeout(function () { if (cur !== job || job.on) return; if (TV) { NS.diag('trailer: startade inte (läge ' + job.state + ')'); next(job); } else refused(job); }, 9000);
  }

  /** The next trailer of the title, when one may not be shown outside YouTube or never starts. */
  function next(job) {
    if (cur !== job) return;
    job.at = 0; job.on = false; job.askSound = false; job.loud = false;
    job.box.classList.remove('on');
    job.btn.classList.remove('on');
    if (++job.i < job.keys.length) { load(job, job.keys[job.i], job.own); paintBtn(job); return; }
    var none = job.none;
    NS.trailer.stop();
    left = null;
    if (none) none();
  }
  function dropTv(job) {
    var b = job.tvb, prev = b.previousElementSibling, had = document.activeElement === b || b.classList.contains('kf');
    if (had && prev) { var top = NS.router.top(); if (top && top.focusEl) top.focusEl(prev, true); else prev.focus(); }
    b.remove();
  }
  function finish(job) { if (cur === job) { NS.trailer.stop(); left = null; } } // seen to its end: not again on this visit

  NS.trailer = {
    /** Start the trailer of `it` in `host`, once per visit. none(): the title has no trailer that can be shown. */
    start: function (it, host, none, from) {
      if (cur && cur.k === it.k && cur.host === host) return;
      this.stop();
      left = null;
      if (mode() === 'off' || !host || (it.t !== 'movie' && it.t !== 'series')) return;
      if (NS.profile && NS.profile.kids) { if (none) none(); return; }
      var job = cur = { k: it.k, host: host, none: none, i: from ? from.i : 0, at: from ? from.at : 0 };
      keysOf(it).then(function (keys) {
        if (cur !== job) return;
        if (!keys.length) { cur = null; if (none) none(); return; }
        job.keys = keys;
        if (from) { job.i = Math.min(from.i, keys.length - 1); }
        job.btn = h('button', { class: 'tr-snd', type: 'button', onclick: function (e) { e.stopPropagation(); job.user = true; choose(job); } });
        job.box = h('div', { class: 'tr-box' });
        paintBtn(job);
        host.appendChild(job.box);
        // over the text and the shades, wherever the picture is
        if (!TV) ((host.closest && host.closest('.hero, .detail')) || host).appendChild(job.btn);
        if (blocked && !(host.closest && host.closest('.hero'))) own(job); else load(job, keys[job.i]);
      }).catch(function () { if (cur === job) { cur = null; if (none) none(); } });
    },
    /** host: only when it plays there. */
    stop: function (host) {
      var job = cur;
      if (!job || (host && job.host !== host)) return;
      cur = null;
      left = { k: job.k, i: job.i, at: job.at || 0, none: job.none }; // (also when it had not begun yet)
      clearTimeout(job.guard); clearTimeout(job.askT); clearTimeout(job.wait); clearInterval(job.hail);
      if (job.tvb) dropTv(job);
      if (job.box) { job.box.remove(); job.btn.remove(); job.host.classList.remove('tron'); if (job.own && job.host.parentNode) job.host.parentNode.classList.remove('trown'); if (TV && job.on) { job.on = false; document.dispatchEvent(new Event('nsk-trailer')); } }
    },
    /** The picture is in sight again: the trailer goes on where it was, unless it was seen to its end. */
    resume: function (it, host) { if (!cur && left && it && left.k === it.k) this.start(it, host, left.none, left); },
    tv: TV,
    /** The TV has no pointer: the sound button stands last among the title's own buttons while the trailer plays. */
    tvButton: function () {
      var job = cur;
      if (!TV || !job || !job.on || !job.host.closest) return;
      var sec = job.host.closest('.hero, .modal-hero'), row = sec && sec.querySelector('.hero-buttons');
      if (!row || (job.tvb && row.contains(job.tvb))) return;
      if (!job.tvb) job.tvb = h('button', { class: 'btn-info', type: 'button', 'data-f': '', onclick: function () { job.user = true; choose(job); } });
      paintBtn(job);
      row.appendChild(job.tvb);
    },
    /** TV: 'on' or 'off' while a trailer plays in `host`, otherwise ''. */
    tvSound: function (host) { return TV && cur && cur.on && cur.host === host ? (cur.loud ? 'on' : 'off') : ''; },
    toggle: function () { if (cur && cur.on) { cur.user = true; choose(cur); } },
    active: function () { return !!(cur && cur.on); }
  };
})();
