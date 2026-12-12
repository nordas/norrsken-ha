/*
 * Norrsken's start: aurora curtains rise, an N is drawn in northern-lights colours and becomes the wordmark.
 * The sound is made here with Web Audio (a warm chord that swells like light) – nothing is downloaded.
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
        master.gain.setValueAtTime(0.0001, t); master.gain.linearRampToValueAtTime(0.9, t + 0.2);
        // a warm chord that opens like light: no hits, a slow swell with the filter opening, then fading out
        var lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 0.8;
        lp.frequency.setValueAtTime(180, t); lp.frequency.exponentialRampToValueAtTime(3400, t + 1.6); lp.frequency.exponentialRampToValueAtTime(900, t + 4);
        lp.connect(master); lp.connect(rev);
        [110, 164.8, 220, 277.2, 329.6, 440].forEach(function (f, i) {
          [-9, 0, 9].forEach(function (det) {
            var o = ctx.createOscillator(), g = ctx.createGain();
            o.type = i < 2 ? 'sawtooth' : 'triangle'; o.frequency.value = f; o.detune.value = det;
            g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.16, t + 1.5); g.gain.exponentialRampToValueAtTime(0.0001, t + 4.1);
            o.connect(g); g.connect(lp); o.start(t); o.stop(t + 4.2);
          });
        });
      },
      stop: function () {
        try { var t = ctx.currentTime; master.gain.cancelScheduledValues(t); master.gain.setValueAtTime(master.gain.value, t); master.gain.linearRampToValueAtTime(0.0001, t + 0.6); setTimeout(function () { try { ctx.close(); } catch (e) {} }, 800); } catch (e) {}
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
  // iPhone and Safari give no sound before a touch, and an app opened from the home screen has none: the same sound then
  // plays on the first thing the person does (choosing a profile). Called straight from that tap/key.
  NS.welcomeSound = function () {
    if (!NS.introRan || NS.introPlayed) return;
    NS.introPlayed = true;
    var snd = sound(); if (!snd) return;
    try { snd.ctx.resume(); snd.play(); setTimeout(function () { snd.stop(); }, 4300); } catch (e) {}
  };
  NS.intro = function () {
    if (!wanted()) return;
    var el = build(), done = false, waiting = false, started = false, lastTap = 0, timer = 0, snd = sound();
    NS.introRan = true;
    el.insertAdjacentHTML('beforeend', '<div class="in-tap"><span>Tryck för att starta</span></div>');
    document.body.appendChild(el);
    // the app (profile picker or start page) waits hidden under the intro and fades in as the intro fades out
    document.body.classList.add('intro-on');
    function end() {
      if (done) return; done = true;
      clearTimeout(timer);
      document.body.classList.remove('intro-on');
      if (snd) snd.stop();
      document.removeEventListener('keydown', key, true);
      el.classList.add('out');
      setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, FADE);
    }
    // picture and sound start together
    function begin() {
      if (started || done) return; started = true; waiting = false;
      el.classList.remove('wait');
      if (snd) { try { snd.play(); NS.introPlayed = true; } catch (e) {} }
      timer = setTimeout(end, LEN);
    }
    // a tap or key: starts the intro if it waits for one (that is what lets the browser play the sound), otherwise skips it
    function gesture(e) {
      var now = Date.now(); if (now - lastTap < 600) return; lastTap = now;
      if (waiting) { try { snd.ctx.resume(); } catch (x) {} begin(); return; }
      end();
    }
    function key(e) { e.preventDefault(); e.stopPropagation(); gesture(e); }
    document.addEventListener('keydown', key, true);
    el.addEventListener('click', gesture);
    el.addEventListener('touchend', gesture, { passive: true });
    if (!snd) { begin(); return; }
    // the browser may allow sound from the start (then it plays at once); iPhone and Safari do not, until a touch
    if (snd.ctx.state === 'running') { begin(); return; }
    waiting = true; el.classList.add('wait');
    try { snd.ctx.resume().then(function () { if (waiting && snd.ctx.state === 'running') begin(); }).catch(function () {}); } catch (e) {}
    setTimeout(function () { if (waiting && snd.ctx.state === 'running') begin(); }, 300);
  };
})();
