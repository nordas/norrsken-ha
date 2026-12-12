/*
 * Norrsken's start: aurora curtains rise, an N is drawn in northern-lights colours and becomes the wordmark.
 * The sound is made here with Web Audio (a soft swell, glass-like notes, a warm chord) – nothing is downloaded.
 * Shown once per session; a tap or any key skips it; not at all with ?noanim, with reduced motion, or when
 * the person has turned it off (NS.store 'intro' = 'off').
 */
(function () {
  'use strict';
  var NS = window.NS;
  var LEN = 3600;           // ms until the overlay starts to fade
  var FADE = 600;

  function wanted() {
    try {
      if (/[?&]noanim/.test(location.search)) return false;
      if (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) return false;
      if (NS.store && NS.store.get('intro', '') === 'off') return false;
      if (sessionStorage.getItem('nsk.intro')) return false;
      sessionStorage.setItem('nsk.intro', '1');
    } catch (e) { /* storage blocked: still play it */ }
    return true;
  }

  /* ---------------------------------------------------------------- sound */
  function sound() {
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    var ctx;
    try { ctx = new AC(); } catch (e) { return null; }
    var master = ctx.createGain(); master.gain.value = 0.0;
    var comp = ctx.createDynamicsCompressor(); comp.threshold.value = -14; comp.ratio.value = 4; comp.attack.value = 0.003; comp.release.value = 0.25;
    master.connect(comp); comp.connect(ctx.destination);
    // a short, soft room: noise that fades out
    var rev = ctx.createConvolver();
    var n = Math.floor(ctx.sampleRate * 1.8), buf = ctx.createBuffer(2, n, ctx.sampleRate);
    for (var c = 0; c < 2; c++) { var d = buf.getChannelData(c); for (var i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, 2.6); }
    rev.buffer = buf;
    var wet = ctx.createGain(); wet.gain.value = 0.55; rev.connect(wet); wet.connect(master);
    function tone(type, freq, t0, dur, vol, attack, glideTo) {
      var o = ctx.createOscillator(), g = ctx.createGain();
      o.type = type; o.frequency.setValueAtTime(freq, t0);
      if (glideTo) o.frequency.exponentialRampToValueAtTime(glideTo, t0 + dur);
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(vol, t0 + attack);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      o.connect(g); g.connect(master); g.connect(rev);
      o.start(t0); o.stop(t0 + dur + 0.05);
    }
    return {
      ctx: ctx,
      play: function () {
        var t = ctx.currentTime + 0.05;
        master.gain.cancelScheduledValues(t);
        master.gain.setValueAtTime(0.0001, t); master.gain.linearRampToValueAtTime(0.9, t + 0.3);
        // 0.15 s: the burst – a deep boom and a rising whoosh as the light streaks fan out
        tone('sine', 78, t + 0.15, 1.5, 0.95, 0.012, 38);
        tone('triangle', 156, t + 0.15, 0.7, 0.3, 0.01, 70);
        var nb = ctx.createBufferSource(), nn = Math.floor(ctx.sampleRate * 1.3), nbuf = ctx.createBuffer(1, nn, ctx.sampleRate), nd = nbuf.getChannelData(0);
        for (var k = 0; k < nn; k++) nd[k] = Math.random() * 2 - 1;
        nb.buffer = nbuf;
        var bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 1.2;
        bp.frequency.setValueAtTime(250, t + 0.1); bp.frequency.exponentialRampToValueAtTime(5200, t + 1.0);
        var ng = ctx.createGain(); ng.gain.setValueAtTime(0.0001, t + 0.1);
        ng.gain.exponentialRampToValueAtTime(0.5, t + 0.55); ng.gain.exponentialRampToValueAtTime(0.0001, t + 1.2);
        nb.connect(bp); bp.connect(ng); ng.connect(master); ng.connect(rev); nb.start(t + 0.1); nb.stop(t + 1.3);
        // 0.0 – 1.4 s: a low swell that rises as the curtains do
        tone('sine', 82, t, 2.6, 0.5, 1.3, 123);
        tone('triangle', 164, t + 0.1, 2.4, 0.16, 1.2, 246);
        // 0.5 – 1.5 s: glass notes climbing a pentatonic scale (D major) while the N is drawn
        [587.3, 659.3, 740.0, 880.0, 987.8, 1174.7].forEach(function (f, i) { tone('sine', f, t + 0.45 + i * 0.16, 1.5, 0.11, 0.02); });
        // 1.4 s: the wordmark – a warm, open chord (D, A, F#, A) that blooms and fades
        [146.8, 220.0, 370.0, 440.0].forEach(function (f, i) { tone(i < 2 ? 'triangle' : 'sine', f, t + 1.35, 2.4, i < 2 ? 0.2 : 0.13, 0.35); });
        tone('sine', 1760, t + 1.4, 1.6, 0.05, 0.01);
      },
      stop: function () {
        try { var t = ctx.currentTime; master.gain.cancelScheduledValues(t); master.gain.setValueAtTime(master.gain.value, t); master.gain.linearRampToValueAtTime(0.0001, t + 0.25); setTimeout(function () { try { ctx.close(); } catch (e) {} }, 400); } catch (e) {}
      }
    };
  }

  /* ---------------------------------------------------------------- picture */
  function build() {
    var el = document.createElement('div');
    el.id = 'intro';
    var cur = '';
    for (var i = 0; i < 15; i++) {
      var x = 4 + i * 6.6 + (i % 3) * 1.1, hue = [152, 168, 184, 262, 160, 142][i % 6], h = 46 + (i * 37 % 40);
      cur += '<i style="left:' + x.toFixed(1) + '%;height:' + h + '%;animation-delay:' + (i * 0.045).toFixed(2) + 's,' + (0.9 + (i % 5) * 0.2).toFixed(2) + 's;--h:' + hue + '"></i>';
    }
    // thin, bright streaks of light that fan out from the middle (aurora colours, white-hot cores)
    var str = '', hs = [150, 165, 178, 190, 205, 262, 280, 140];
    for (var j = 0; j < 44; j++) {
      var sx = 2 + j * 2.2 + ((j * 7) % 5) * 0.35, w = (0.16 + ((j * 13) % 7) * 0.09).toFixed(2);
      str += '<b style="left:' + sx.toFixed(1) + '%;width:' + w + 'vmin;--h:' + hs[(j * 5) % hs.length] + ';--dx:' + (50 - sx).toFixed(1) + ';animation-delay:' + (((j * 11) % 9) * 0.025).toFixed(3) + 's"></b>';
    }
    el.innerHTML =
      '<div class="in-cur">' + cur + '</div><div class="in-str">' + str + '</div>' +
      '<div class="in-mid">' +
      '<svg class="in-n" viewBox="0 0 100 120" aria-hidden="true"><defs><linearGradient id="inG" x1="0" y1="1" x2="1" y2="0">' +
      '<stop offset="0" stop-color="#4ff0b4"/><stop offset=".55" stop-color="#5fd0ff"/><stop offset="1" stop-color="#8f7bff"/></linearGradient></defs>' +
      '<path class="in-glow" d="M16 108 V14 L84 106 V12" pathLength="100"/><path class="in-line" d="M16 108 V14 L84 106 V12" pathLength="100"/></svg>' +
      '<div class="in-word"><span>NORRSKEN</span></div></div>';
    return el;
  }

  NS.introSound = sound;
  NS.intro = function () {
    if (!wanted()) return;
    var el = build(), done = false, snd = sound();
    document.body.appendChild(el);
    function end() {
      if (done) return; done = true;
      if (snd) snd.stop();
      document.removeEventListener('keydown', key, true);
      el.classList.add('out');
      setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, FADE);
    }
    function key(e) { e.preventDefault(); e.stopPropagation(); end(); }
    document.addEventListener('keydown', key, true);
    el.addEventListener('click', end);
    el.addEventListener('touchstart', function () { end(); }, { passive: true });
    // browsers only allow sound after a touch or key; when it is allowed from the start the sound plays with the picture
    if (snd) {
      var go = function () { try { snd.play(); } catch (e) {} };
      if (snd.ctx.state === 'running') go();
      else { try { snd.ctx.resume().then(function () { if (!done && snd.ctx.state === 'running') go(); }).catch(function () {}); } catch (e) {} }
    }
    setTimeout(end, LEN);
  };
})();
