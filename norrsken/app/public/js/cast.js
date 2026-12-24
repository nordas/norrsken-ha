/* "Spela på hubben": hand what plays to a cast screen (Nest Hub, Chromecast) and steer it from here. The server and Home Assistant do the casting. */
(function () {
  'use strict';
  var NS = window.NS, h = NS.h;
  var bar = null, now = null, timer = null, at = 0;

  NS.canCast = function () { return !!(NS.status && NS.status.cast); };

  /** From the player: pick the screen, close the player (its connection is needed), start there at the same spot. */
  NS.castFrom = function (pl, force) {
    var it = pl.item;
    if (!it) return;
    if (it.t === 'catchup') { NS.toast('Tidigare program går inte att skicka till hubben', 'info'); return; }
    NS.api.get('api/cast?fresh=1').then(function (r) {
      var ds = (r && r.devices) || [];
      if (!ds.length) { NS.toast('Hittar ingen skärm. Är hubben på?', 'info'); return null; }
      if (ds.length === 1) return ds[0];
      return NS.menu('Spela på', ds.map(function (d) { return { label: d.name, icon: 'cast', value: d }; }));
    }).then(function (d) {
      if (!d || pl.dead) return;
      var live = it.t === 'live', dur = live ? 0 : pl.duration() || it.dur || 0;
      var item = {};
      for (var k in it) if (typeof it[k] !== 'object') item[k] = it[k];
      if (dur) item.dur = Math.round(dur);
      var b = { device: d.id, type: it.t, id: it.vid || it.id, ext: it.ext, item: item, ss: live ? 0 : Math.floor(pl.cur()) };
      // the sound track, when this screen knows which one plays (otherwise the server takes the file's default)
      if (!live && pl.probe && pl.probe.audio && pl.probe.audio.length > 1) b.a = pl.audioIdx || 0;
      pl.exit();
      NS.castStart(b, d.name, force);
    }).catch(function (e) { NS.toast(e.message, 'info'); });
  };
  NS.castStart = function (b, name, force) {
    if (force) b.force = true;
    show({ name: name, item: b.item || {}, live: b.type === 'live', state: 'startar', pos: b.ss || 0, dur: (b.item && b.item.dur) || 0 });
    // the player's goodbye goes first: it would otherwise free the connection the screen has just got
    setTimeout(function () {
      NS.api.post('api/cast/play' + NS.pq(), b, 60000).then(function (r) { show(r.now); }).catch(function (e) {
        show(null);
        if (e.status === 409 && /spelas in/.test(e.message) && !force) {
          NS.confirm({ title: 'En match spelas in', text: e.message, buttons: [{ label: 'Avbryt', value: false }, { label: 'Stoppa inspelningen och spela', value: true }] }).then(function (v) { if (v) NS.castStart(b, name, true); });
        } else NS.toast(e.message, 'info');
      });
    }, 300);
  };

  function cmd(b) {
    return NS.api.post('api/cast/cmd', b, 60000).then(function (r) { show(r.now); }).catch(function (e) { NS.toast(e.message, 'info'); poll(); });
  }
  function pos() { return now ? (now.pos || 0) + (now.state === 'playing' ? (Date.now() - at) / 1000 : 0) : 0; }
  function b(icon, label, fn, cls) {
    return h('button', { class: 'cb ' + (cls || ''), 'aria-label': label, title: label, onclick: function (e) { e.stopPropagation(); fn(); } }, [NS.icon(icon)]);
  }
  /** The row at the bottom while something plays on the screen. */
  function show(n) {
    now = n || null; at = Date.now();
    if (!now) { if (bar) bar.remove(); bar = null; clearInterval(timer); timer = null; return; }
    if (!bar) {
      bar = h('div', { class: 'castbar', role: 'region', 'aria-label': 'Spelas på en annan skärm' });
      document.getElementById('app').appendChild(bar);
    }
    if (!timer) timer = setInterval(poll, 5000);
    var it = now.item || {}, wait = now.state === 'startar' || now.state === 'byter';
    var title = it.t === 'episode' && it.sn ? it.sn + ' ' + NS.epCode(it) : it.n || '';
    var sub = (wait ? 'Startar på ' : now.state === 'paused' ? 'Pausad på ' : 'Spelas på ') + (now.name || 'skärmen');
    if (!now.live && now.dur && !wait) sub += ' · ' + NS.left(pos(), now.dur);
    bar.innerHTML = '';
    [h('span', { class: 'ci' }, [NS.icon('cast')]),
      h('div', { class: 'ct' }, [h('b', { text: title }), h('span', { text: sub })]),
      now.live || wait ? null : b('rw', 'Bakåt 30 s', function () { cmd({ cmd: 'seek', pos: Math.max(0, pos() - 30) }); }),
      wait ? null : now.state === 'paused' ? b('play', 'Spela', function () { cmd({ cmd: 'play' }); }, 'main') : b('pause', 'Pausa', function () { cmd({ cmd: 'pause' }); }, 'main'),
      now.live || wait ? null : b('ff', 'Framåt 30 s', function () { cmd({ cmd: 'seek', pos: pos() + 30 }); }),
      wait ? null : b('mute', 'Lägre ljud', function () { cmd({ cmd: 'volume', v: Math.max(0, (now.vol || 0) - 0.1) }); }, 'vol'),
      wait ? null : b('audio', 'Högre ljud', function () { cmd({ cmd: 'volume', v: Math.min(1, (now.vol || 0) + 0.1) }); }, 'vol'),
      b('x', 'Stoppa', function () { cmd({ cmd: 'stop' }); })
    ].forEach(function (x) { if (x) bar.appendChild(x); });
  }
  var asking = false;
  function poll() {
    if (asking || document.hidden || !NS.canCast()) return;
    if (now && now.state === 'startar' && !now.id) return; // asked for, not answered yet
    asking = true;
    NS.api.get('api/cast?now=1').then(function (r) { asking = false; if (r.now || now) show(r.now); }).catch(function () { asking = false; });
  }
  NS.castPoll = poll;
  setTimeout(poll, 4000); // something may play there since before this page was opened
  setInterval(function () { if (!now) poll(); }, 30000);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) poll(); });
})();
