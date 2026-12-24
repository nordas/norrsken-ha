/* Norrsken boot. */
(function () {
  'use strict';
  var NS = window.NS;

  NS.start = function (st) {
    NS.status = st;
    NS.loadServices();
    if (st.appName) document.title = st.appName;
    var profiles = st.profiles || [];
    // the kids profile stays on after a restart: leaving it always needs a parent's PIN
    var last = profiles.filter(function (p) { return p.id === NS.store.get('profile', ''); })[0];
    if (last && last.kids && profiles.length > 1) {
      NS.profile = last;
      NS.loadState().then(function () { NS.router.reset(new NS.Browse('home')); });
      return;
    }
    if (profiles.length === 1 && !profiles[0].hasPin) {
      NS.profile = profiles[0];
      NS.loadState().then(function () { NS.router.reset(new NS.Browse('home')); });
    } else {
      NS.router.reset(new NS.Profiles(profiles));
    }
  };

  /** Every bar and row wider than the screen can be pulled sideways with the mouse too (a finger does it by itself). */
  function dragRows() {
    var row = null, x0 = 0, s0 = 0, moved = false;
    document.addEventListener('mousedown', function (e) {
      moved = false; row = null;
      if (e.button || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
      for (var n = e.target; n && n.nodeType === 1; n = n.parentNode) {
        if (n.scrollWidth > n.clientWidth + 2 && /auto|scroll/.test(getComputedStyle(n).overflowX)) { row = n; x0 = e.clientX; s0 = n.scrollLeft; return; }
      }
    });
    document.addEventListener('mousemove', function (e) {
      if (!row) return;
      if (!(e.buttons & 1)) { end(); return; }
      if (!moved && Math.abs(e.clientX - x0) < 6) return;
      if (!moved) { moved = true; row.style.scrollSnapType = 'none'; row.style.scrollBehavior = 'auto'; }
      row.scrollLeft = s0 - (e.clientX - x0) * (row.offsetWidth / (row.getBoundingClientRect().width || 1));
      e.preventDefault();
    });
    function end() { if (row) { row.style.scrollSnapType = ''; row.style.scrollBehavior = ''; } row = null; }
    document.addEventListener('mouseup', end);
    document.addEventListener('dragstart', function (e) { if (row) e.preventDefault(); });
    // a pull is not a press on what happened to be under the pointer
    document.addEventListener('click', function (e) { if (moved) { moved = false; e.stopPropagation(); e.preventDefault(); } }, true);
  }

  NS.boot = function () {
    NS.router.root = document.getElementById('app');
    dragRows();
    if (NS.intro) NS.intro();
    if (/[?&]noanim/.test(location.search)) document.body.classList.add('no-anim');
    NS.api.status().then(function (st) {
      NS.status = st;
      NS.bootVersion = st.version || '';
      if (st.ready) NS.start(st);
      else NS.router.reset(new NS.Welcome());
    }).catch(function () {
      NS.router.reset(new NS.Welcome('Når inte servern. Kontrollera att datorn med appen är igång och ladda om.'));
    });
    // a new version on the server: load it (a page left open for hours on a phone keeps running the old code), but
    // never in the middle of something playing
    var checkVersion = function () {
      if (!NS.bootVersion || document.hidden) return;
      NS.api.status().then(function (st) {
        var top = NS.router.top();
        var playing = top && top.video && !top.video.paused;
        if (st && st.version && st.version !== NS.bootVersion && !playing) location.reload();
      }).catch(function () {});
    };
    setInterval(checkVersion, 5 * 60000);
    // the page closes or reloads: say so, or the server counts this device as watching for a while yet
    window.addEventListener('pagehide', function () {
      var P = NS.router.top(), ts = P && P.tshift;
      if (P && P.sn && !P.downloaded && navigator.sendBeacon) { try { navigator.sendBeacon('api/watching', JSON.stringify({ end: true, n: P.sn, dev: NS.dev })); } catch (e) { /* ignore */ } }
      if (!ts || !ts.id || ts.match || !navigator.sendBeacon) return;
      ts.lost = true; // (Safari may bring the page back as it was: then the channel starts again)
      try { navigator.sendBeacon('api/pause/' + ts.id + '/stop'); } catch (e) { /* ignore */ }
    });
    window.addEventListener('pageshow', function (e) {
      var P = e.persisted && NS.router.top();
      if (P && P.relayAlive) P.relayAlive(P.tshift);
    });
    document.addEventListener('visibilitychange', function () { if (!document.hidden) checkVersion(); });
    // keep "Live" progress bars honest without user input
    setInterval(function () {
      var top = NS.router.top();
      if (top && top.rows && top.rows.refreshLive) top.rows.refreshLive();
    }, 60000);
    setInterval(function () { NS.checkReminders(); NS.checkMatches(); }, 20000);
    // pick up reminders set on other devices
    setInterval(function () { if (NS.profile) NS.api.state().then(function (st) { NS.state.reminders = st.reminders || []; }).catch(function () {}); }, 120000);
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', NS.boot);
  else NS.boot();
})();
