/* Norrsken screens: welcome, profiles, browse, detail, search, settings. */
(function () {
  'use strict';
  var NS = window.NS;
  var h = NS.h;
  var infoCache = {};

  function infoFor(item) {
    var key = item.t + ':' + item.id;
    if (infoCache[key]) return Promise.resolve(infoCache[key]);
    return NS.api.info(item.t, item.id).then(function (r) { infoCache[key] = r; return r; });
  }
  NS.infoFor = infoFor;

  /* ================================================================ play helpers */
  NS.playItem = function (item, opts) {
    opts = opts || {};
    NS.warmKeep = true; // what was made ready for this title is about to be used
    var open = function () { NS.router.push(new NS.Player(Object.assign({ item: item }, opts))); };
    if (!opts.rec && item.t !== 'live') { var open0 = open; open = function () { NS.guardStream(item, open0); }; }
    if (item.t === 'live' && !opts.rec) { NS.guardStream(item, open); return; }
    // a film on a phone: the 1080p version when the 4K one is what was picked from a row
    if (item.t === 'movie' && !opts.keepVersion && document.documentElement.classList.contains('m')) {
      NS.api.info('movie', item.id).then(function (d) {
        var v = d && d.versions && d.versions.length > 1 ? NS.bestVersion(d.versions) : null;
        if (v && v.id !== item.id) item = Object.assign({}, item, { id: v.id, k: v.k, ext: v.ext, q: v.q });
        open();
      }, open);
      return;
    }
    open();
  };

  /** A match is being recorded on one channel: starting another live channel asks first (yes = stop the recording). */
  NS.guardStream = function (item, go) {
    if (!item || (item.t !== 'live' && item.t !== 'movie' && item.t !== 'episode' && item.t !== 'catchup')) { go(); return; }
    NS.api.get('api/matchrec' + NS.pq()).then(function (r) {
      var a = r && r.active;
      if (!a) { go(); return; }
      if (item.t === 'live' && (a.chId === item.id || (a.chIds || []).indexOf(String(item.id)) >= 0)) {
        // the channel being recorded: watch the recording at its live edge (one connection, and it can be paused)
        var rec = (r.recs || []).find(function (x) { return x.id === a.id; });
        if (rec && rec.url) {
          var pl = new NS.Player({ item: item, rec: { id: rec.id, url: rec.url, edge: rec.recording !== false, sec: rec.sec, recording: rec.recording } });
          if (NS.router.top() instanceof NS.Player) NS.router.replace(pl); else NS.router.push(pl); // no player under a player
          return;
        }
        go();
        return;
      }
      var live = item.t === 'live';
      NS.confirm({ title: 'Matchen spelas in', text: a.title + ' spelas in på ' + a.chName + '. Din leverantör kan bara skicka en sak åt gången, så inspelningen måste stoppas för att ' + (live ? 'byta kanal' : 'starta ' + (item.n || 'det här')) + '. Det som redan spelats in tas bort.',
        buttons: [{ label: 'Fortsätt spela in', value: false }, { label: live ? 'Stoppa och byt kanal' : 'Stoppa och spela', value: true }], focus: 0, cancel: false }).then(function (yes) {
        if (!yes) return;
        NS.api.post('api/matchrec/stop' + NS.pq(), {}).then(go, go);
      });
    }).catch(go);
  };

  /**
   * "Avbryt inspelning": stop the running match recording (asks first; what is recorded is removed). bb: the start
   * page's billboard, shown again without the recording; done: called when it is stopped.
   */
  NS.stopMatchRec = function (bb, done) {
    NS.confirm({ title: 'Avbryta inspelningen?', text: 'Matchen slutar spelas in och det som redan spelats in tas bort. Den spelas inte in igen.',
      buttons: [{ label: 'Fortsätt spela in', value: false }, { label: 'Avbryt inspelning', value: true }], focus: 0, cancel: false }).then(function (yes) {
      if (!yes) return;
      NS.api.post('api/matchrec/stop' + NS.pq(), {}).then(function () {
        NS.toast('Inspelningen är avbruten', 'info');
        if (done) done();
        if (bb) NS.api.get('api/sport' + NS.pq()).then(function (r) { if (r && r.match) { bb.showSport(r.match); bb.sel = 0; bb.paintBtns(); } }).catch(function () {});
      }, function (e) { NS.toast((e && e.message) || 'Inspelningen kunde inte avbrytas', 'info'); });
    });
  };

  /** The match recording of a favourite's match: from its start, or at its live edge (a finished one has no edge: it starts at the start – its end is the studio and the repeats after the match). */
  NS.watchRec = function (m, edge) {
    NS.router.push(new NS.Player({ item: m.ch, list: m.chans || [m.ch], cat: m.ch.cat, rec: { id: m.rec.id, url: m.rec.url, edge: !!edge && m.rec.recording !== false, recording: m.rec.recording, sec: m.rec.sec } }));
  };

  /** A favourite's match: the recording when there is one, the channel when it is on, a countdown when it is not started yet. */
  NS.watchMatch = function (m, list, cat) {
    var rec = m.rec && m.rec.id;
    if (m.state === 'soon') {
      NS.router.push(new NS.Countdown({ at: m.s, title: m.title, sub: m.chName || m.ch.n, go: function () {
        // the recording starts five minutes before: look again now instead of using what the start page had
        NS.api.get('api/sport').then(function (r) {
          var now = r && r.match && r.match.s === m.s && r.match.rec && r.match.rec.id ? r.match : null;
          if (now) NS.watchRec(now, true); else if (rec) NS.watchRec(m, true); else NS.playItem(m.ch, { list: list, cat: cat });
        }, function () { if (rec) NS.watchRec(m, true); else NS.playItem(m.ch, { list: list, cat: cat }); });
      } }));
      return;
    }
    if (rec) { NS.watchRec(m, false); return; }
    if (m.state === 'ended') { NS.router.push(new NS.Guide({ cat: m.ch.cat })); return; }
    NS.playItem(m.ch, { list: list, cat: cat });
  };

  /** Full-screen countdown to a start time; it starts the channel by itself when the time comes. */
  function Countdown(o) {
    this.o = o; // { at, title, sub, go }: go() runs when the time comes
    this.big = NS.h('div', { class: 'cd-big' });
    this.left = NS.h('div', { class: 'cd-left' });
    var self = this;
    this.el = NS.h('div', { class: 'countdown' }, [
      NS.h('div', { class: 'cd-title', text: o.title }),
      NS.h('div', { class: 'cd-sub', text: o.sub + '  ·  börjar ' + NS.fmtClock(o.at) }),
      this.big, this.left,
      // phones and mice: buttons; the remote: OK and Back
      NS.h('div', { class: 'cd-btns' }, [
        NS.h('button', { class: 'btn primary', onclick: function () { self.start(); } }, [NS.icon('play'), 'Starta nu']),
        NS.h('button', { class: 'btn', onclick: function () { NS.router.pop(); } }, 'Avbryt')
      ]),
      NS.h('div', { class: 'cd-hint', text: 'OK startar nu  ·  Tillbaka avbryter' })
    ]);
  }
  Countdown.prototype.tick = function () {
    var left = this.o.at - Date.now();
    if (left <= 0) { this.start(); return; }
    var s = Math.ceil(left / 1000), hh = Math.floor(s / 3600), mm = Math.floor(s % 3600 / 60), ss = s % 60;
    var p = function (n) { return (n < 10 ? '0' : '') + n; };
    this.big.textContent = p(hh) + ':' + p(mm) + ':' + p(ss);
    this.left.textContent = hh ? 'Börjar om ' + hh + ' h ' + mm + ' min' : mm ? 'Börjar om ' + mm + ' min' : 'Börjar om ' + ss + ' sek';
  };
  Countdown.prototype.activate = function () {
    var self = this;
    clearInterval(this._t);
    this.tick();
    this._t = setInterval(function () { self.tick(); }, 1000);
  };
  Countdown.prototype.deactivate = function () { clearInterval(this._t); };
  Countdown.prototype.destroy = function () { clearInterval(this._t); };
  Countdown.prototype.start = function () {
    clearInterval(this._t);
    NS.router.pop();
    this.o.go();
  };
  Countdown.prototype.onKey = function (a) {
    if (a === 'back') NS.router.pop();
    else if (a === 'ok') this.start();
  };
  NS.Countdown = Countdown;
  NS.resumePos = function (item) {
    var p = NS.state.progress[item.k];
    if (p && p.pos > 15 && p.dur && !NS.isDone(p.pos, p.dur, item.t)) return p.pos;
    return 0;
  };

  /** Options for a card: continue-watching entries and channels. Resolves true when something changed. */
  NS.cardMenu = function (it, rowId, season) {
    var items = [];
    if (it.t === 'episode' && rowId === 'eps') {
      var seen = NS.isSeen(it.k);
      items.push({ label: 'Spela', icon: 'play', value: 'play' });
      items.push({ label: seen ? 'Markera som osedd' : 'Markera som sedd', icon: seen ? 'x' : 'check', value: seen ? 'unseen' : 'seen' });
      if (season && season.length > 1) {
        var all = season.every(function (e) { return NS.isSeen(e.k); });
        items.push({ label: all ? 'Markera säsongen som osedd' : 'Markera säsongen som sedd', icon: 'episodes', value: all ? 'sunseen' : 'sseen' });
      }
      return NS.menu(NS.epCode(it) + ' ' + it.n, items).then(function (v) {
        if (v === 'play') { NS.playItem(it, { start: NS.resumePos(it) }); return false; }
        if (v === 'seen' || v === 'unseen') return NS.markSeen(it, v === 'seen').then(function () { return true; });
        if (v === 'sseen' || v === 'sunseen') return NS.markSeason(season, v === 'sseen').then(function () { return true; });
        return false;
      });
    }
    if (it.t === 'live') {
      var fav = NS.inList(it.k);
      items.push({ label: fav ? 'Ta bort från favoriter' : 'Lägg till i favoriter', icon: fav ? 'check' : 'plus', value: 'fav' });
      items.push({ label: 'Öppna tv-guiden', icon: 'episodes', value: 'guide' });
    } else {
      if (NS.touch) items.push({ label: rowId === 'cw' || NS.state.progress[it.k] ? 'Fortsätt titta' : 'Spela', icon: 'play', value: 'play' });
      if (rowId === 'cw' || NS.state.progress[it.k]) {
        items.push({ label: 'Ta bort från Fortsätt titta', icon: 'x', value: 'forget' });
        items.push({ label: 'Markera som sedd', icon: 'check', value: 'seen' });
      }
      if (it.t === 'movie' && NS.isSeen(it.k)) items.push({ label: 'Markera som osedd', icon: 'x', value: 'unseen' });
      items.push({ label: 'Betygsätt (gillar / inte för mig)', icon: 'thumb', value: 'rate' });
      if (it.t === 'episode' && it.sid) items.push({ label: 'Gå till serien', icon: 'series', value: 'series' });
      else items.push({ label: 'Mer info', icon: 'info', value: 'info' });
      var inl = NS.inList(it.t === 'episode' && it.sid ? 's:' + it.sid : it.k);
      items.push({ label: inl ? 'Ta bort från Min lista' : 'Lägg till i Min lista', icon: inl ? 'check' : 'plus', value: 'list' });
    }
    var title = it.t === 'episode' ? (it.sn || it.n) : it.n;
    var sub = it.t === 'episode' ? NS.epCode(it) + ' ' + it.n : [NS.kindLabel(it), it.y].filter(Boolean).join('  ·  ');
    return NS.menu(title, items, NS.touch ? sub : null, NS.touch ? it.img : null).then(function (v) {
      if (!v) return false;
      if (v === 'play') {
        if (it.t === 'series') NS.router.push(new NS.Detail(it, { autoplay: true }));
        else NS.playItem(it, { start: it.upnext ? 0 : NS.resumePos(it) || it.pos || 0 });
        return false;
      }
      if (v === 'fav') return NS.toggleList(it).then(function () { return true; });
      if (v === 'guide') { NS.router.push(new NS.Guide({ cat: it.cat })); return false; }
      if (v === 'forget') { NS.toast('Borttagen från Fortsätt titta', 'check'); return NS.forget(it).then(function () { return true; }); }
      if (v === 'seen') { NS.toast('Markerad som sedd', 'check'); return NS.markSeen(it).then(function () { return true; }); }
      if (v === 'rate') return NS.rate(it);
      if (v === 'unseen') { NS.toast('Markerad som osedd', 'check'); return NS.markSeen(it, false).then(function () { return true; }); }
      if (v === 'series') { NS.router.push(new NS.Detail({ t: 'series', id: it.sid, k: 's:' + it.sid, n: it.sn || it.n, img: it.img, bd: it.bd })); return false; }
      if (v === 'info') { NS.router.push(new NS.Detail(it)); return false; }
      if (v === 'list') {
        var target = it.t === 'episode' && it.sid ? { t: 'series', id: it.sid, k: 's:' + it.sid, n: it.sn || it.n, img: it.img, bd: it.bd } : it;
        return NS.toggleList(target).then(function () { return true; });
      }
      return false;
    });
  };

  /* ================================================================ WELCOME (first run) */
  function Welcome(err) {
    this.el = h('div', { class: 'screen welcome' });
    this.firstErr = err;
    this.render();
  }
  Welcome.prototype.render = function () {
    var url = NS.lanUrl() + '/setup';
    this.statusEl = h('div', { class: 'status' });
    this.errEl = h('div', { class: 'err' });
    this.titleEl = h('h1', { text: 'Välkommen till din nya tv-app' });
    this.textEl = h('p', { text: 'Skanna koden med mobilen, eller öppna adressen nedan, för att lägga in uppgifterna från din IPTV-leverantör. Tv:n startar av sig själv när allt är klart.' });
    this.el.appendChild(h('div', { class: 'txt' }, [h('div', { class: 'mark' }, NS.nMark()), this.titleEl, this.textEl,
      h('div', { class: 'url' }, h('span', { text: url.replace(/^https?:\/\//, '') })), this.statusEl, this.errEl]));
    this.el.appendChild(h('div', { class: 'qr' }, NS.img('api/qr.svg?text=' + encodeURIComponent(url))));
    if (this.firstErr) this.errEl.textContent = this.firstErr;
  };
  Welcome.prototype.activate = function () {
    var self = this;
    var poll = function () {
      NS.api.status().then(function (st) {
        NS.status = st;
        self.errEl.textContent = st.error ? st.error : '';
        if (st.ready && !st.loading) { clearInterval(self.t); NS.start(st); return; }
        self.statusEl.innerHTML = '';
        if (st.configured) {
          self.titleEl.textContent = 'Hämtar ditt utbud';
          self.textEl.textContent = 'Kanaler, filmer och serier laddas ner från leverantören. Första gången kan det ta en minut.';
          if (st.loading) self.statusEl.appendChild(h('div', { class: 'spinner' }));
          self.statusEl.appendChild(document.createTextNode(st.loading ? (st.stage || 'Laddar…') : st.error ? 'Kontrollera inställningarna i mobilen.' : 'Väntar…'));
        } else {
          self.statusEl.appendChild(h('div', { class: 'spinner' }));
          self.statusEl.appendChild(document.createTextNode('Väntar på inställningarna…'));
        }
      }).catch(function () { self.errEl.textContent = 'Når inte servern. Kontrollera att datorn med appen är igång.'; });
    };
    poll();
    this.t = setInterval(poll, 2500);
  };
  Welcome.prototype.deactivate = function () { clearInterval(this.t); };
  Welcome.prototype.destroy = function () { clearInterval(this.t); };
  Welcome.prototype.onKey = function (a) { if (a === 'back') NS.exitApp(); };
  NS.Welcome = Welcome;

  /* ================================================================ PROFILES */
  /** A profile's own little character (drawn here, one per name): a coloured square with a face. */
  NS.avatarSvg = function (p) {
    if (/^[a-z0-9-]+$/.test(p.avatar || '')) return '<img src="avatars/' + p.avatar + '.svg" alt="" draggable="false">';
    var em = String(p.emoji || '').replace(/[<>&]/g, '');
    if (em && NS.canEmoji()) {
      return '<svg viewBox="0 0 100 100" aria-hidden="true"><text x="50" y="50" dy=".35em" text-anchor="middle" font-size="60" font-family="\'Apple Color Emoji\',\'Segoe UI Emoji\',\'Noto Color Emoji\',sans-serif">' + em + '</text></svg>';
    }
    var n = 0, name = p.name || '?', i;
    for (i = 0; i < name.length; i++) n = (n * 31 + name.charCodeAt(i)) >>> 0;
    var c = p.color || '#35d0a0', ink = '#10141c';
    var eyes = [
      '<circle cx="36" cy="46" r="5" fill="' + ink + '"/><circle cx="64" cy="46" r="5" fill="' + ink + '"/>',
      '<path d="M29 48q7-9 14 0M57 48q7-9 14 0" fill="none" stroke="' + ink + '" stroke-width="4.5" stroke-linecap="round"/>',
      '<ellipse cx="36" cy="46" rx="5" ry="7" fill="' + ink + '"/><ellipse cx="64" cy="46" rx="5" ry="7" fill="' + ink + '"/><circle cx="37.5" cy="43" r="1.8" fill="#fff"/><circle cx="65.5" cy="43" r="1.8" fill="#fff"/>',
      '<path d="M30 42l12 4-12 4M70 42L58 46l12 4" fill="none" stroke="' + ink + '" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/>',
      '<circle cx="36" cy="46" r="6.5" fill="#fff"/><circle cx="64" cy="46" r="6.5" fill="#fff"/><circle cx="37.5" cy="47" r="3.2" fill="' + ink + '"/><circle cx="62.5" cy="47" r="3.2" fill="' + ink + '"/>'
    ];
    var mouths = [
      '<path d="M34 64q16 16 32 0" fill="none" stroke="' + ink + '" stroke-width="4.5" stroke-linecap="round"/>',
      '<path d="M32 62h36q-2 20-18 20t-18-20z" fill="' + ink + '"/><path d="M40 75q10 6 20 0" fill="none" stroke="#ff7a8a" stroke-width="4" stroke-linecap="round"/>',
      '<ellipse cx="50" cy="70" rx="6" ry="8" fill="' + ink + '"/>',
      '<path d="M38 70h24" stroke="' + ink + '" stroke-width="4.5" stroke-linecap="round"/>',
      '<path d="M36 64q14 10 28 0" fill="none" stroke="' + ink + '" stroke-width="4.5" stroke-linecap="round"/><circle cx="28" cy="62" r="4" fill="#ff7a8a" opacity=".6"/><circle cx="72" cy="62" r="4" fill="#ff7a8a" opacity=".6"/>'
    ];
    var top = [
      '', '<path d="M30 26q20-16 40 0" fill="none" stroke="' + ink + '" stroke-width="5" stroke-linecap="round" opacity=".55"/>',
      '<path d="M46 20q4-14 12-8M52 20q10-10 14 0" fill="none" stroke="' + ink + '" stroke-width="4.5" stroke-linecap="round" opacity=".6"/>'
    ];
    return '<svg viewBox="0 0 100 100" aria-hidden="true"><defs><linearGradient id="av' + n + '" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".28"/><stop offset="1" stop-color="#000" stop-opacity=".22"/></linearGradient></defs>' +
      '<rect width="100" height="100" fill="' + c + '"/><rect width="100" height="100" fill="url(#av' + n + ')"/>' +
      top[n % top.length] + eyes[(n >> 3) % eyes.length] + mouths[(n >> 6) % mouths.length] + '</svg>';
  };

  /** The profile's picture as an element, the same everywhere: the picker, the header, Min sida. */
  NS.avatar = function (p, tag, cls) { return h(tag || 'span', { class: 'pav ' + (cls || ''), 'data-p': p.id || '', style: 'background:' + (p.color || '#888'), html: NS.avatarSvg(p) }); };
  /** Choose a profile's picture. Another profile than the one in use, with a PIN: the PIN first. */
  NS.pickAvatar = function (p) {
    var mine = NS.profile && NS.profile.id === p.id;
    (p.hasPin && !mine ? NS.askPin(p, null) : Promise.resolve(true)).then(function (okd) { if (okd) NS.router.push(new AvatarPicker(p)); });
  };
  /** All the pictures in groups, for the finger, the mouse and the remote. A choice is saved at once and goes back. */
  function AvatarPicker(p) {
    var self = this, touch = NS.touch;
    this.p = p;
    this.el = h('div', { class: 'screen avp' });
    var heads = [], cur = p.avatar ? 'a:' + p.avatar : 'e:' + (p.emoji || '');
    this.items = [];
    var tile = function (key, name, pic) {
      var it = { key: key };
      it.el = h('button', { class: 'avt' + (key === cur ? ' on' : ''), type: 'button', 'aria-label': name, title: name, onclick: function () { self.at = it; self.paint(); self.save(it); } }, pic);
      self.items.push(it);
      if (key === cur) self.at = it;
      return it.el;
    };
    var box = h('div', { class: 'avp-body' });
    var group = function (title, els) { var hd = h('h2', { text: title }); heads.push({ t: title, el: hd }); box.appendChild(hd); box.appendChild(h('div', { class: 'avp-grid' }, els)); return hd; };
    var own = [tile('e:', 'Profilens eget ansikte', NS.avatar({ name: p.name, color: p.color }))];
    if (p.emoji && !p.avatar) own.push(tile('e:' + p.emoji, 'Din emoji', NS.avatar({ name: p.name, color: p.color, emoji: p.emoji })));
    group('Din egen', own);
    if (touch && NS.canEmoji()) { // the phone has the whole emoji keyboard
      var inp = h('input', { class: 'emo-own', type: 'text', maxlength: '40', autocomplete: 'off', placeholder: 'Eller skriv en egen emoji' });
      inp.addEventListener('input', function () { var v = inp.value.trim(); if (v) { inp.value = ''; self.save({ key: 'e:' + v }); } });
      box.appendChild(inp);
    }
    (NS.AVATARS || []).forEach(function (g) {
      group(g[0], g[1].split(';').map(function (x) {
        x = x.split('|');
        return tile('a:' + x[0], x[1], h('img', { src: 'avatars/' + x[0] + '.svg', alt: '', loading: 'lazy', decoding: 'async', draggable: 'false' }));
      }));
    });
    this.chips = heads.slice(1).map(function (g) {
      return h('button', { class: 'avp-chip', type: 'button', text: g.t, onclick: function () { self.jump(g); } });
    });
    this.heads = heads.slice(1);
    this.head = h('header', { class: 'avp-head' }, [
      h('div', { class: 'avp-top' }, [
        h('button', { class: 'set-back', type: 'button', 'aria-label': 'Tillbaka', onclick: function () { NS.router.pop(); } }, NS.icon('back')),
        h('h1', { text: 'Välj bild till ' + p.name })]),
      h('div', { class: 'avp-chips' }, this.chips)]);
    this.scroll = h('div', { class: 'avp-scroll' }, [this.head, box]);
    this.el.appendChild(this.scroll);
    this.at = this.at || this.items[0];
    this.chip = -1;
    this.paint();
  }
  AvatarPicker.prototype.activate = function () { if (this.at !== this.items[0]) this.show(this.at.el, 'center'); };
  AvatarPicker.prototype.show = function (el, where) {
    // under the heading that stays at the top, never behind it
    var s = this.scroll, top = this.head.offsetHeight, r = el.getBoundingClientRect(), b = s.getBoundingClientRect();
    var k = b.height / (s.offsetHeight || 1) || 1, y = (r.top - b.top) / k, hgt = r.height / k, pad = hgt * 0.6;
    if (where === 'center') s.scrollTop += y - (s.clientHeight - hgt) / 2;
    else if (where === 'top') s.scrollTop += y - top;
    else if (y < top + pad) s.scrollTop += y - top - pad;
    else if (y + hgt > s.clientHeight - pad) s.scrollTop += y + hgt - s.clientHeight + pad;
  };
  AvatarPicker.prototype.jump = function (g) {
    this.show(g.el, 'top');
    var first = g.el.nextSibling.firstChild;
    this.at = this.items.filter(function (x) { return x.el === first; })[0] || this.at;
    this.chip = -1;
    this.paint();
  };
  AvatarPicker.prototype.paint = function () {
    var self = this, keys = !NS.touch;
    this.items.forEach(function (x) { x.el.classList.toggle('focus', keys && self.chip < 0 && x === self.at); });
    this.chips.forEach(function (c, i) { c.classList.toggle('focus', keys && i === self.chip); });
  };
  AvatarPicker.prototype.save = function (it) {
    var self = this, p = this.p, pt = NS.store.get('pt.' + p.id, '');
    if (this.busy) return;
    this.busy = true;
    NS.api.post('api/profile/' + encodeURIComponent(p.id) + '/emoji?profile=' + encodeURIComponent(p.id) + (pt ? '&pt=' + pt : ''),
      it.key.charAt(0) === 'a' ? { avatar: it.key.slice(2) } : { emoji: it.key.slice(2) }).then(function (r) {
      [p, NS.profile].concat((NS.status && NS.status.profiles) || []).forEach(function (x) { if (x && x.id === p.id) { x.emoji = r.emoji; x.avatar = r.avatar; } });
      // every page already open shows it: the picker, the start page under this one
      [].forEach.call(document.querySelectorAll('.pav[data-p]'), function (e) { if (e.getAttribute('data-p') === p.id) e.innerHTML = NS.avatarSvg(p); });
      if (NS.router.top() === self) NS.router.pop();
    }).catch(function (err) { self.busy = false; NS.toast((err && err.message) || 'Det gick inte att spara', 'info'); });
  };
  AvatarPicker.prototype.onKey = function (a) {
    if (a === 'back') { NS.router.pop(); return; }
    var items = this.items, i = items.indexOf(this.at);
    if (this.chip >= 0) {
      if (a === 'left' && this.chip) this.chip--;
      else if (a === 'right' && this.chip < this.chips.length - 1) this.chip++;
      else if (a === 'down') this.chip = -1;
      else if (a === 'ok') { this.jump(this.heads[this.chip]); return; }
      this.paint();
      return;
    }
    if (a === 'ok') { this.save(this.at); return; }
    var box = function (x) { return x.el.getBoundingClientRect(); }, me = box(this.at), j, t;
    if (a === 'left' && i && Math.abs(box(items[i - 1]).top - me.top) < 4) i--;
    else if (a === 'right' && i < items.length - 1 && Math.abs(box(items[i + 1]).top - me.top) < 4) i++;
    else if (a === 'up' || a === 'down') {
      // the nearest one in the next row, also into the next group
      var d = a === 'up' ? -1 : 1, row = null, best = -1, far = 1e9;
      for (j = i + d; items[j]; j += d) {
        t = box(items[j]);
        if (Math.abs(t.top - me.top) < 4) continue;
        if (row === null) row = t.top;
        if (Math.abs(t.top - row) > 4) break;
        if (Math.abs(t.left - me.left) < far) { far = Math.abs(t.left - me.left); best = j; }
      }
      if (best >= 0) i = best;
      else if (a === 'up') { this.chip = 0; this.scroll.scrollTop = 0; this.paint(); return; }
    }
    this.at = items[i];
    this.paint();
    this.show(this.at.el);
  };
  NS.AvatarPicker = AvatarPicker;

  /**
   * Into a profile: its picture leaves the tile and glides up to where it sits on the start page, while the rest of
   * the picker fades away and the start page fades in under it.
   */
  NS.enterProfile = function (from, screen, make) {
    NS.entering = true; // one profile at a time: a second press on the way in does nothing
    NS.state.myList = {}; NS.state.progress = {}; NS.state.seen = {}; NS.state.likes = {}; NS.state.reminders = []; NS.state.prefs = {}; // never the last one's
    var fly = NS.flyFrom(from);
    if (fly && screen) screen.classList.add('leaving');
    return Promise.all([Promise.race([NS.loadState(), new Promise(function (ok) { setTimeout(ok, 4000); })]), new Promise(function (ok) { setTimeout(ok, fly ? 220 : 0); })]).then(function () {
      NS.entering = false;
      var s = make();
      if (fly) s.el.classList.add('entering');
      NS.router.reset(s);
      if (fly) { fly.to(s.el.querySelector('.avatar-btn, .topnav .avatar b')); setTimeout(function () { s.el.classList.remove('entering'); }, 800); }
      return s;
    });
  };
  NS.flyFrom = function (av) {
    var svg = av && av.querySelector && av.querySelector('svg, img');
    if (!svg || document.body.classList.contains('no-anim') || (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches)) return null;
    var r = av.getBoundingClientRect(), cs = getComputedStyle(av), z = document.createElement('div');
    if (!r.width) return null;
    z.className = 'pf-fly';
    z.style.cssText = 'left:' + r.left + 'px;top:' + r.top + 'px;width:' + r.width + 'px;height:' + r.height + 'px;border-radius:' + cs.borderTopLeftRadius + ';background:' + cs.backgroundColor;
    z.innerHTML = svg.outerHTML;
    document.body.appendChild(z);
    av.style.visibility = 'hidden';
    return { el: z, to: function (target) {
      var end = function () { if (z.parentNode) z.parentNode.removeChild(z); };
      var t = target && target.getBoundingClientRect();
      if (!t || !t.width) { z.classList.add('gone'); setTimeout(end, 400); return; }
      var k = t.width / r.width;
      target.style.opacity = '0';
      void z.offsetWidth;
      z.style.borderRadius = (parseFloat(getComputedStyle(target).borderTopLeftRadius) || 0) / k + 'px';
      z.style.transform = 'translate(' + (t.left - r.left) + 'px,' + (t.top - r.top) + 'px) scale(' + k + ')';
      setTimeout(function () { target.style.opacity = ''; z.classList.add('gone'); setTimeout(end, 220); }, 700);
    } };
  };

  function Profiles(profiles, fromMenu) {
    this.list = profiles;
    this.fromMenu = !!fromMenu;
    var last = NS.store.get('profile', '');
    this.i = Math.max(0, profiles.findIndex(function (p) { return p.id === last; }));
    this.el = h('div', { class: 'screen profiles' });
    this.el.appendChild(h('h1', { text: document.documentElement.classList.contains('m') ? 'Välj din profil' : 'Vem tittar?' }));
    var self = this;
    this.els = profiles.map(function (p, i) {
      return h('div', { class: 'p', onclick: function () { self.i = i; self.pick(); } }, [
        NS.avatar(p, 'div', 'av'),
        // a kids profile in use changes only its own picture
        NS.profile && NS.profile.kids && NS.profile.id !== p.id ? null : h('button', { class: 'pe', type: 'button', 'aria-label': 'Välj bild till ' + p.name, title: 'Välj bild', onclick: function (e) { e.stopPropagation(); if (!NS.entering) NS.pickAvatar(p); } }, NS.icon('pen')),
        p.name, p.kids ? h('span', { class: 'kid', text: 'Barnprofil' }) : p.hasPin ? h('span', { class: 'kid', text: 'Låst med PIN' }) : null
      ]);
    });
    // settings tile at the end (hidden while a kids profile is in use)
    if (!(NS.profile && NS.profile.kids)) {
      this.els.push(h('div', { class: 'p p-gear', onclick: function () { self.i = self.els.length - 1; self.pick(); } }, [
        h('div', { class: 'av' }, NS.icon('settings')), 'Inställningar']));
    }
    this.el.appendChild(h('div', { class: 'plist' }, this.els));
    this.el.appendChild(h('div', { class: 'foot', text: (NS.trailer.tv ? 'Pil ned: välj bild. ' : '') + 'Profiler ändrar du i mobilen: ' + NS.lanUrl().replace(/^https?:\/\//, '') + '/setup' }));
    this.paint();
  }
  Profiles.prototype.paint = function () { var i = this.i, ed = this.edit = this.edit && !!this.els[i].querySelector('.pe'); this.els.forEach(function (e, j) { e.classList.toggle('focus', i === j); e.classList.toggle('pen', i === j && !!ed); }); };
  Profiles.prototype.pick = function () {
    var self = this, p = this.list[this.i];
    if (!p) { NS.router.push(new NS.Settings()); return; }
    if (NS.entering) return;
    var all = (NS.status && NS.status.profiles) || this.list;
    var from = NS.profile || all.filter(function (q) { return q.id === NS.store.get('profile', ''); })[0];
    // leaving a kids profile, or entering a locked one, needs the PIN
    // (the sound is started here, inside the tap itself, when no PIN is asked: that is what lets iPhone play it)
    if (!NS.pinNeeded(p, from) && NS.welcomeSound) NS.welcomeSound();
    (NS.pinNeeded(p, from) ? NS.askPin(p, from) : Promise.resolve(true)).then(function (okd) {
      if (!okd || NS.entering) return;
      NS.profile = p;
      NS.store.set('profile', p.id);
      if (NS.welcomeSound) NS.welcomeSound();
      var tile = self.els[self.i];
      NS.enterProfile(tile && tile.querySelector('.av'), self.el, function () { return new NS.Browse('home'); });
    });
  };
  Profiles.prototype.onKey = function (a) {
    if (a === 'left' && this.i > 0) this.i--;
    else if (a === 'right' && this.i < this.els.length - 1) this.i++;
    else if (a === 'down') this.edit = true; // the pen on the picture
    else if (a === 'up') this.edit = false;
    else if (a === 'ok') return this.edit ? NS.pickAvatar(this.list[this.i]) : this.pick();
    else if (a === 'back') return this.fromMenu ? NS.router.pop() : NS.exitApp();
    this.paint();
  };
  NS.Profiles = Profiles;

  /* ================================================================ BROWSE */
  var PAGES = {
    home: { empty: ['Här är det tomt än så länge', 'Utbudet laddas fortfarande, eller så är alla kategorier dolda. Ändra urvalet i mobilen.'] },
    live: { empty: ['Inga kanaler', 'Leverantören har inga kanaler, eller så är kategorierna dolda i inställningarna.'] },
    movie: { empty: ['Inga filmer', 'Leverantören har inga filmer, eller så är kategorierna dolda i inställningarna.'] },
    series: { empty: ['Inga serier', 'Leverantören har inga serier, eller så är kategorierna dolda i inställningarna.'] },
    mylist: { empty: ['Din lista är tom', 'Välj en film eller serie och tryck på Min lista, så hamnar den här.'] }
  };

  function Browse(page) {
    var self = this;
    this.page = page;
    this.el = h('div', { class: 'screen browse' });
    this.ambient = new NS.Ambient();
    this.el.appendChild(this.ambient.el);
    this.holder = h('div');
    this.el.appendChild(this.holder);
    this.emptyEl = h('div', { class: 'welcome', style: 'display:none;position:absolute;inset:13rem 0 0 0' });
    this.el.appendChild(this.emptyEl);
    var p = NS.profile || { name: '?', color: '#888' };
    this.nav = new NS.TopNav([
      { id: 'profile', avatar: p, label: p.name },
      { id: 'search', icon: 'search' },
      { id: 'home', label: 'Hem' },
      { id: 'live', label: 'Live-tv' },
      { id: 'guide', label: 'Tv-guide' },
      { id: 'movie', label: 'Filmer' },
      { id: 'series', label: 'Serier' },
      { id: 'mylist', label: 'Min lista' }
    ], function (it) { self.navSelect(it); });
    this.el.appendChild(this.nav.el);
    this.mode = 'rows';
    this.load(page);
  }

  Browse.prototype.makeRows = function (rows, bb, keep) {
    var self = this;
    if (this.rows) { this.rows.destroy(); this.rows.el.remove(); }
    this.rows = new NS.RowsView({
      billboard: bb,
      rows: rows,
      onFocus: function (it) { self.focusItem(it); },
      onSelect: function (it, row) { self.select(it, row); },
      onPlay: function (it, row) { self.quickPlay(it, row); },
      onUp: function () { self.setMode('nav'); },
      onDeep: function (d) { self.el.classList.toggle('deep', d); }
    });
    if (keep) this.rows.setRows(rows, keep);
    this.holder.appendChild(this.rows.el);
    this.rows.focus(this.mode === 'rows');
  };

  Browse.prototype.load = function (page, keep) {
    var self = this;
    if (page !== this.page) NS.preview.stop();
    this.page = page;
    this.nav.setActive(page);
    var token = this._tok = {};
    return NS.api.page(page).then(function (res) {
      if (token !== self._tok) return;
      var rows = (res.rows || []).map(function (r) { r.showCount = page !== 'home' && !!r.cat; return r; });
      var bb = null;
      var feat = (res.featured || []);
      self.sportKey = NS.sportKey(res.sport);
      if (res.sport && res.sport.ch) {
        // the favourite team's match takes the billboard while it is on (or about to start)
        bb = new NS.Billboard();
        bb.showSport(res.sport);
        self.bbItem = null;
      } else if (feat.length && page !== 'live' && page !== 'mylist') {
        var same = keep && self.bbItem && feat.some(function (f) { return f.k === self.bbItem.k; });
        var pick = same ? self.bbItem : feat[Math.floor(Math.random() * Math.min(feat.length, 6))];
        self.bbItem = pick;
        bb = new NS.Billboard();
        bb.show(pick);
        infoFor(pick).then(function (info) {
          if (self.rows && self.rows.bb === bb) { bb.show(Object.assign({}, pick, info)); if (self.rows.r < 0) self.ambient.follow(Object.assign({}, pick, info)); }
        }).catch(function () {});
      }
      self.makeRows(rows, bb, keep);
      if (!rows.length && !bb) {
        self.emptyEl.innerHTML = '';
        self.emptyEl.appendChild(h('div', { class: 'txt' }, [h('h1', { text: PAGES[page].empty[0] }), h('p', { text: PAGES[page].empty[1] })]));
        self.emptyEl.style.display = '';
        self.ambient.set(null);
        self.setMode('nav');
      } else {
        self.emptyEl.style.display = 'none';
        if (!keep) self.setMode('rows');
        self.rows.emitFocus();
      }
    }).catch(function (e) {
      if (e.status === 503) { NS.router.reset(new NS.Welcome()); return; }
      NS.toast(e.message || 'Kunde inte hämta sidan', 'info');
    });
  };

  Browse.prototype.setMode = function (m) {
    if (m === 'rows' && this.rows && !this.rows.rows.length && !this.rows.bb) return;
    this.mode = m;
    if (m === 'nav' && this.rows && this.rows.r >= 0) NS.preview.stop();
    this.nav.focus(m === 'nav');
    if (this.rows) this.rows.focus(m === 'rows');
    if (m === 'nav') this.el.classList.remove('deep');
    else if (this.rows) this.rows.layout();
  };

  /** Start a preview of whatever has focus: the billboard, or the focused landscape/expanded card. */
  Browse.prototype.schedulePreview = function (it) {
    NS.preview.stop();
    if (!this.rows || NS.router.top() !== this) return;
    if (it && it.t === 'ext') return; // on another service: nothing to preview here
    if (this.rows.r < 0) {
      if (this.rows.bb) NS.preview.start(it, this.rows.bb.art, { delay: 1500 });
      return;
    }
    var R = this.rows.currentRow();
    var card = this.rows.currentCard();
    if (!R || !card || this.mode !== 'rows') return;
    var f = card.querySelector('.frame');
    var kind = R.def.kind;
    if (kind === 'poster') NS.preview.start(it.t === 'episode' ? Object.assign({}, it, { bd: it.bd }) : it, f, { delay: 2400, before: f.querySelector('.xshade') });
    else if (kind === 'live' && it.mt) NS.preview.stop(); // a match card: no preview of whatever the channel shows now
    else if (kind === 'live') NS.preview.start(it, f, { delay: 1800, before: f.querySelector('.ltag') });
    else if (kind === 'continue') NS.preview.start(it, f, { delay: 2200, before: f.querySelector('.shade') });
  };

  Browse.prototype.focusItem = function (it) {
    var self = this;
    this.schedulePreview(it);
    var cached = (it.t === 'movie' || it.t === 'series') ? infoCache[it.t + ':' + it.id] : null;
    this.ambient.follow(cached ? Object.assign({}, it, cached) : it);
    clearTimeout(this._dwell);
    if (cached) { this.rows.applyInfo(it.k, cached); if (this.rows.r >= 0) this.rows.setInfo(it, cached); return; }
    if (it.t === 'movie' || it.t === 'series') {
      this._dwell = setTimeout(function () {
        infoFor(it).then(function (info) {
          self.rows.applyInfo(it.k, info);
          var cur = self.rows.current();
          if (cur && cur.k === it.k) {
            if (self.rows.r >= 0) self.rows.setInfo(it, info);
            if (info.bd) self.ambient.follow(Object.assign({}, it, info));
          }
        }).catch(function () { /* keep basic */ });
      }, 320);
    }
  };

  Browse.prototype.select = function (it, row) {
    if (it.sport) {
      // second billboard button: the guide while it's on, a reminder before it starts
      var m = it.sport;
      if (m.state === 'live' && m.rec && m.rec.id) { NS.watchRec(m, true); return; }
      if (m.state === 'live' || m.state === 'ended') { NS.router.push(new NS.Guide({ cat: m.ch.cat })); return; }
      NS.toggleReminder(m.ch, { s: m.s, t: m.title });
      if (this.rows && this.rows.bb) { this.rows.bb.showSport(m); this.rows.bb.focus(true); this.rows.bb.sel = 1; this.rows.bb.paintBtns(); }
      return;
    }
    if (it.t === 'cat') { NS.router.push(new NS.Grid(it.type, it.id, it.label)); return; }
    if (it.mt) { NS.openMatchCard(it); return; }
    if (it.t === 'live') {
      var R = this.rows.currentRow();
      NS.playItem(it, { list: R ? R.items : [it], cat: row.cat || null });
      return;
    }
    if (it.t === 'ext') { NS.router.push(new NS.ExtDetail(it)); return; }
    if (row.id === 'cw') { NS.playItem(it, { start: it.upnext ? 0 : it.pos || 0 }); return; }
    if (it.t === 'episode') { NS.playItem(it, { start: NS.resumePos(it) }); return; }
    NS.router.push(new NS.Detail(it));
  };

  /** Play button on the remote: start right away instead of opening details. */
  Browse.prototype.quickPlay = function (it, row) {
    if (it.t === 'ext') { NS.router.push(new NS.ExtDetail(it)); return; }
    // the match: its channel, with the other channels showing it a ▲▼ away
    if (it.sport) { NS.watchMatch(it.sport, it.sport.chans || [it.sport.ch], it.sport.ch.cat); return; }
    if (it.t === 'movie') { NS.playItem(it, { start: NS.resumePos(it) }); return; }
    if (it.t === 'series') { NS.router.push(new NS.Detail(it, { autoplay: true })); return; }
    this.select(it, row || {});
  };

  Browse.prototype.navSelect = function (it) {
    if (it.id === 'search') { NS.router.push(new NS.Search()); return; }
    if (it.id === 'profile') { NS.router.push(new NS.Profiles(NS.status.profiles, true)); return; }
    if (it.id === 'guide') { NS.router.push(new NS.Guide()); return; }
    if (it.id !== this.page) this.load(it.id);
    else this.setMode('rows');
  };

  /** Options for the focused card: red key / info. */
  Browse.prototype.options = function () {
    var self = this;
    var it = this.rows.current();
    var R = this.rows.currentRow();
    if (!it || !R) return;
    NS.cardMenu(it, R.def.id).then(function (changed) {
      if (!changed) return;
      NS.state.dirty = false;
      var r = self.rows.r, col = R.col;
      NS.loadState().then(function () { self.load(self.page, { rowId: R.def.id, k: '', r: r, col: col }); });
    });
  };

  /** A card in "Dina lags matcher": the channel when the match is on, a countdown (with the channel) before it. */
  NS.openMatchCard = function (it) {
    var ch = Object.assign({}, it, { k: String(it.k).split('@')[0] });
    delete ch.mt;
    var mt = it.mt;
    NS.openMatch({ title: mt.t, s: mt.s, e: mt.e, label: mt.label, sides: mt.sides, foreign: mt.foreign, team: { col: mt.col }, ch: ch, chName: ch.n, chans: [ch] });
  };
  Browse.prototype.activate = function (first) {
    var self = this;
    this._clk = NS.clock(this.nav.clockEl);
    // the match starts, ends or a new one comes up: swap the billboard (only when nobody is down in the rows)
    clearInterval(this._sportT);
    this._sportT = setInterval(function () {
      if (NS.router.top() !== self || (self.page !== 'home' && self.page !== 'live')) return;
      NS.api.get('api/sport').then(function (r) {
        if (NS.sportKey(r.match) === self.sportKey || NS.router.top() !== self) return;
        if (self.rows && self.rows.r >= 0 && self.mode === 'rows' && self.sportKey) return;
        var R = self.rows ? self.rows.currentRow() : null;
        self.load(self.page, { rowId: R ? R.def.id : '__bb', k: '', r: self.rows ? self.rows.r : 0, col: R ? R.col : 0 });
      }).catch(function () {});
    }, 60000);
    if (this.rows) this.rows.focus(this.mode === 'rows');
    if (!first && NS.state.dirty) {
      NS.state.dirty = false;
      var R = this.rows ? this.rows.currentRow() : null;
      var cur = this.rows ? this.rows.current() : null;
      var r = this.rows ? this.rows.r : 0;
      NS.loadState().then(function () {
        self.load(self.page, { rowId: R ? R.def.id : '__bb', k: cur ? cur.k : '', r: r, col: R ? R.col : 0 });
      });
    } else if (!first && this.rows) {
      this.rows.refreshLive();
      var c = this.rows.current();
      if (c) this.schedulePreview(c);
    }
  };
  Browse.prototype.deactivate = function () { clearInterval(this._clk); clearInterval(this._sportT); NS.preview.stop(); };
  Browse.prototype.destroy = function () { clearInterval(this._clk); clearInterval(this._sportT); NS.preview.stop(); if (this.rows) this.rows.destroy(); };

  Browse.prototype.onKey = function (a) {
    if (this.mode === 'nav') {
      if (a === 'down') { this.setMode('rows'); if (this.rows) this.rows.emitFocus(); return; }
      if (a === 'back') {
        if (this.page !== 'home') { this.load('home'); return; }
        NS.exitApp();
        return;
      }
      this.nav.onKey(a);
      return;
    }
    if (a === 'back') {
      var top = this.rows.top();
      if (this.rows.r > top) { this.rows.go(top); return; }
      this.setMode('nav');
      return;
    }
    if (a === 'char:s' || a === 'yellow') { NS.router.push(new NS.Search()); return; }
    if (a === 'red') { this.options(); return; }
    if (a === 'green') { var c0 = this.rows.current(); if (c0 && c0.t === 'live') NS.toggleList(c0); return; }
    if (a === 'blue' || a === 'info') {
      var cur = this.rows.current();
      var R0 = this.rows.currentRow();
      if (cur && R0 && (R0.def.id === 'cw' || cur.t === 'live')) { this.options(); return; }
      if (cur && (cur.t === 'movie' || cur.t === 'series')) { NS.router.push(new NS.Detail(cur)); return; }
    }
    this.rows.onKey(a);
  };
  NS.Browse = Browse;

  /* ================================================================ DETAIL */
  function Detail(item, opts) {
    var self = this;
    this.item = item;
    this.opts = opts || {};
    this.info = infoCache[item.t + ':' + item.id] || null;
    this.el = h('div', { class: 'screen detail' + (item.t === 'series' ? ' series' : '') });
    this.ambient = new NS.Ambient();
    this.el.appendChild(this.ambient.el);
    this.bgs = [h('div', { class: 'dbg' }), h('div', { class: 'dbg' })];
    this.el.appendChild(this.bgs[0]);
    this.el.appendChild(this.bgs[1]);
    this.bgi = 0;
    this.pvHost = h('div', { class: 'dpv' });
    this._onTr = function () { if (NS.router.top() === self && self.btns) self.render(); };
    document.addEventListener('nsk-trailer', this._onTr);
    this.el.appendChild(this.pvHost);
    this.el.appendChild(h('div', { class: 'dbg-shade' }));
    this.el.appendChild(h('div', { class: 'dbg-left' }));
    this.el.appendChild(h('div', { class: 'ep-hint' }, ['Håll ', h('kbd', { text: 'OK' }), ' för fler val (sedd, hela säsongen)']));
    this.infoEl = h('div', { class: 'dinfo' });
    this.el.appendChild(this.infoEl);
    this.zone = 'btns';
    this.bi = 0;
    this.rows = new NS.RowsView({
      className: 'rowsonly', scroll: false, info: false, expand: false,
      onFocus: function (it, row) { self.rowFocus(it, row); },
      onSelect: function (it, row) { self.rowSelect(it, row); },
      onUp: function () { self.setZone('btns'); }
    });
    this.rows.focus(false);
    this.el.appendChild(this.rows.el);
    this.render();
    this.fetch();
    // the download button follows the server (queued, % done, saved)
    this._dlSig = '';
    this._unDl = NS.dl ? NS.dl.onChange(function () {
      if (NS.router.top() !== self) return;
      var sig = self.dlSig();
      if (sig !== self._dlSig) { self._dlSig = sig; self.render(); }
    }) : null;
  }

  /** What the download button shows: the movie, or the chosen season of a series. */
  Detail.prototype.dlList = function () {
    var d = this.data();
    if (d.t === 'movie') return [d];
    var se = d.seasons && d.seasons[this.season || 0];
    return se ? se.eps : [];
  };
  Detail.prototype.dlSig = function () {
    var self = this;
    return this.dlList().map(function (e) { var x = NS.dl.get(self.data().t === 'movie' ? 'movie' : 'episode', e.id); return x ? x.status + ':' + Math.round(x.pct || 0) : '-'; }).join(',');
  };
  Detail.prototype.dlBtn = function () {
    var self = this, d = this.data();
    var list = this.dlList();
    if (!NS.dl || !NS.dl.on || !list.length) return null;
    var type = d.t === 'movie' ? 'movie' : 'episode';
    var st = list.map(function (e) { return NS.dl.get(type, e.id); });
    var done = st.filter(function (x) { return x && x.status === 'done'; }).length;
    var run = st.filter(function (x) { return x && (x.status === 'downloading' || x.status === 'queued'); });
    var err = st.filter(function (x) { return x && x.status === 'error'; }).length;
    var one = type === 'movie';
    if (done === list.length) return { id: 'dl', icon: 'check', label: one ? 'Nedladdad' : 'Säsongen nedladdad' };
    if (run.length) {
      var act = run.filter(function (x) { return x.status === 'downloading'; })[0];
      return { id: 'dl', icon: 'download', label: act ? 'Laddar ner ' + Math.round(act.pct) + '%' : 'Köad för nedladdning', sub: one ? '' : done + ' av ' + list.length };
    }
    if (err && one) return { id: 'dl', icon: 'download', label: 'Försök ladda ner igen' };
    return { id: 'dl', icon: 'download', label: one ? 'Ladda ner' : 'Ladda ner säsongen', sub: !one && done ? done + ' av ' + list.length : '' };
  };

  Detail.prototype.fetch = function () {
    var self = this;
    var it = this.item;
    NS.api.get('api/similar/' + it.t + '/' + encodeURIComponent(it.id)).then(function (r) {
      self.similar = r.items || [];
      if (self.info || it.t === 'movie') self.buildRows();
    }).catch(function () {});
    infoFor(this.item).then(function (info) {
      self.info = info;
      self.render();
      self.buildRows();
      // also on Netflix/Max/Disney+/Prime? (handy when this copy is poor or missing episodes)
      if (info.tmdb && NS.svc.enabled && !(NS.profile && NS.profile.kids)) {
        NS.api.get('api/services/where/' + (it.t === 'series' ? 'tv' : 'movie') + '/' + info.tmdb).then(function (r) {
          if (r.svc && r.svc.length) { self.svcWhere = r.svc; self.render(); }
        }).catch(function () {});
      }
      if (self.opts.autoplay) { self.opts.autoplay = false; self.press(); return; }
      self.preview();
    }).catch(function () {
      if (self.item.t === 'series') NS.toast('Kunde inte hämta avsnitten', 'info');
      self.buildRows();
    });
  };

  Detail.prototype.data = function () { return this.info ? Object.assign({}, this.item, this.info) : this.item; };

  /** Which episode "Play" means: the most recently watched one, else S1:A1. */
  Detail.prototype.target = function () {
    var d = this.data();
    if (!d.seasons || !d.seasons.length) return null;
    var best = null, bestTs = 0;
    d.seasons.forEach(function (s) {
      s.eps.forEach(function (e) {
        var p = NS.state.progress[e.k];
        if (p && p.ts > bestTs) { best = e; bestTs = p.ts; }
      });
    });
    return best || d.seasons[0].eps[0];
  };

  Detail.prototype.setBg = function (u) {
    if (!u || u === this.bgUrl) return;
    this.bgUrl = u;
    var self = this;
    var im = new Image();
    im.onload = function () {
      if (self.bgUrl !== u) return;
      self.bgi = 1 - self.bgi;
      var a = self.bgs[self.bgi], b = self.bgs[1 - self.bgi];
      a.className = 'dbg' + (im.naturalHeight > im.naturalWidth * 0.9 ? ' poster' : '');
      a.style.backgroundImage = 'url("' + im.src.replace(/"/g, '%22') + '")';
      void a.offsetWidth;
      a.classList.add('on');
      b.classList.remove('on');
    };
    im.src = NS.imgSrc(u);
  };

  Detail.prototype.preview = function () {
    if (this.zone === 'rows') return; // down among the episodes (also back from one): nothing starts behind them
    if (NS.router.top() !== this || this.pvItem === this.item.k && NS.preview.active()) return;
    this.pvItem = this.item.k;
    var d = this.data();
    var t = d.t === 'series' ? this.target() : null;
    var sub = t ? Object.assign({}, t, { t: 'episode' }) : d;
    if (d.t === 'series' && !t) return;
    var self = this;
    NS.warm(sub, NS.resumePos(sub)); // the file is read, and made ready if it must be converted: Play starts at once
    NS.trailer.start(d, this.pvHost, function () { if (NS.router.top() !== self) return; NS.cool(); NS.preview.start(sub, self.pvHost, { delay: 1000 }); }); // no trailer: a piece of the film itself, which needs the connection
  };

  Detail.prototype.render = function () {
    var self = this;
    var d = this.data();
    this.setBg(d.bd || d.img);
    this.ambient.follow(d);
    var info = this.infoEl;
    info.innerHTML = '';
    info.appendChild(h('div', { class: 'kind' }, [NS.nMark(), NS.kindLabel(d)]));
    info.appendChild(h('h1', { class: d.n.length > 22 ? 'long' : null, text: d.n }));
    info.appendChild(NS.metaEl(d));
    if (this.svcWhere) info.appendChild(h('div', { class: 'svc-line' }, [h('span', { text: 'Finns även på' }), NS.svcChips(this.svcWhere)]));
    if (d.p) info.appendChild(h('div', { class: 'desc', text: d.p }));
    if (d.cast || d.dir) {
      info.appendChild(h('div', { class: 'cast' }, [d.cast ? h('b', { text: 'Medverkande ' }) : null, d.cast || '', d.dir ? h('b', { text: (d.cast ? '    ' : '') + 'Regi ' }) : null, d.dir || '']));
    }
    var btns = [];
    if (d.t === 'movie') {
      var pos = NS.resumePos(d);
      var p = NS.state.progress[d.k];
      btns.push({ id: 'play', icon: 'play', label: pos ? 'Fortsätt titta' : 'Spela', sub: pos && p ? NS.left(pos, p.dur) : '' });
      if (pos) btns.push({ id: 'restart', icon: 'restart', label: 'Från början' });
      if (d.versions && d.versions.length > 1) {
        if (!this.ver) this.ver = NS.bestVersion(d.versions);
        btns.push({ id: 'ver', icon: 'settings', label: 'Version: ' + (this.ver.q || 'Standard') });
      }
    } else {
      var t = this.target();
      if (t) {
        var tp = NS.state.progress[t.k];
        var resume = tp && tp.pos > 15 && !tp.upnext;
        var first = t === d.seasons[0].eps[0] && !tp;
        btns.push({ id: 'play', icon: 'play', label: first ? 'Spela upp serie' : (resume ? 'Fortsätt ' : 'Spela ') + NS.epCode(t), sub: resume && tp.dur ? NS.left(tp.pos, tp.dur) : '' });
        if (resume) btns.push({ id: 'restart', icon: 'restart', label: 'Från början' });
      } else if (!this.info) {
        btns.push({ id: 'wait', icon: 'play', label: 'Hämtar avsnitt…' });
      }
    }
    var inl = NS.inList(d.k);
    btns.push({ id: 'list', icon: inl ? 'check' : 'plus', label: 'Min lista' });
    var lk = NS.likeOf(d.k);
    var dlb = this.dlBtn();
    if (dlb) btns.push(dlb);
    if (d.t === 'movie' || d.t === 'series') btns.push({ id: 'rate', icon: lk === -1 ? 'thumbdown' : 'thumb', label: lk === 1 ? 'Gillar' : lk === -1 ? 'Inte för mig' : 'Betygsätt' });
    var prog = d.t === 'movie' ? NS.state.progress[d.k] : (this.target() ? NS.state.progress[this.target().k] : null);
    if (prog) btns.push({ id: 'more', icon: 'episodes', label: 'Fler val' });
    var snd = NS.trailer.tvSound(this.pvHost); // the TV has no pointer for the trailer's own button; last, so that nothing moves
    if (snd) btns.push({ id: 'snd', icon: snd === 'on' ? 'audio' : 'mute', label: snd === 'on' ? 'Ljud på' : 'Ljud av' });
    this.btns = btns;
    this.btnEls = btns.map(function (b, i) {
      return h('div', { class: 'btn', onclick: function () { self.bi = i; self.setZone('btns'); self.press(); } }, [NS.icon(b.icon), b.label, b.sub ? h('span', { class: 'sub', text: b.sub }) : null]);
    });
    info.appendChild(h('div', { class: 'btns' }, this.btnEls));
    if (this.bi >= btns.length) this.bi = 0;
    this.paintBtns();
  };

  Detail.prototype.paintBtns = function () {
    var self = this;
    this.btnEls.forEach(function (e, i) { e.classList.toggle('focus', self.zone === 'btns' && i === self.bi); });
  };

  Detail.prototype.buildRows = function () {
    var self = this;
    var d = this.data();
    if (d.t === 'series') {
      var seasons = d.seasons || [];
      if (!seasons.length) { this.rows.setRows([]); return; }
      var t = this.target();
      var si = Math.max(0, seasons.findIndex(function (s) { return s.eps.indexOf(t) >= 0; }));
      this.season = si;
      var pills = seasons.map(function (s, i) { return { k: 'season' + i, label: s.name, value: i }; });
      var eps = seasons[si].eps;
      var rows = [];
      if (seasons.length > 1) rows.push({ id: 'seasons', kind: 'pill', items: pills, selected: si });
      else rows.push({ id: 'seasons', kind: 'pill', items: [{ k: 'season0', label: 'Avsnitt', value: 0 }], selected: 0 });
      rows.push({ id: 'eps', kind: 'episode', items: eps });
      if (this.similar && this.similar.length) rows.push({ id: 'more', title: 'Mer som detta', kind: 'poster', items: this.similar });
      this.rows.setRows(rows);
      this.rows.rows[1].col = Math.max(0, eps.indexOf(t));
      this.rows.rows[0].col = si;
      this.rows.r = 1;
      this.rows.layout();
      return;
    }
    if (this.similar && this.similar.length) {
      this.rows.setRows([{ id: 'more', title: 'Mer som detta', kind: 'poster', items: this.similar }]);
      this.rows.focus(this.zone === 'rows');
    }
  };

  Detail.prototype.setZone = function (z) {
    var self = this;
    if (z === 'rows' && !this.rows.rows.length) return;
    this.zone = z;
    if (z === 'btns') { this.el.classList.remove('deep'); this.el.classList.remove('eps-focus'); this.rows.el.style.transform = ''; }
    this.rows.focus(z === 'rows');
    var cr = this.rows.currentRow();
    this.el.classList.toggle('eps-focus', z === 'rows' && !!cr && cr.def.id === 'eps');
    this.paintBtns();
    if (z === 'rows') this.rows.layout();
    clearTimeout(this._trT);
    if (z === 'btns') this._trT = setTimeout(function () { if (self.zone !== 'btns' || NS.router.top() !== self) return; NS.trailer.resume(self.item, self.pvHost); if (!self.pvItem && self.info) self.preview(); }, 700); // up again: the trailer goes on
  };

  Detail.prototype.rowFocus = function (it, row) {
    var self = this;
    var deep = row.id === 'more' && this.data().t === 'series';
    if (deep) NS.trailer.stop(this.pvHost);
    this.el.classList.toggle('deep', deep);
    var R = this.rows.currentRow();
    this.rows.el.style.transform = deep && R ? 'translateY(' + (-R.y - 47) + 'rem)' : '';
    clearTimeout(this._prep);
    this.el.classList.toggle('eps-focus', row.id === 'eps' && this.zone === 'rows');
    if (row.id === 'eps' && it && it.t === 'episode') this._prep = setTimeout(function () { NS.api.post('api/prepare/episode/' + encodeURIComponent(it.id) + (it.ext ? '?ext=' + it.ext : ''), {}).catch(function () {}); }, 900);
    if (row.id === 'seasons') {
      clearTimeout(this._st);
      this._st = setTimeout(function () {
        if (self.season === it.value) return;
        self.season = it.value;
        var d = self.data();
        row.selected = it.value;
        self.rows.repaintRow(0);
        self.rows.setRowItems(1, d.seasons[it.value].eps, 0);
      }, 220);
    }
  };

  Detail.prototype.rowSelect = function (it, row) {
    if (row.id === 'seasons') { this.rows.go(1); return; }
    if (it.t === 'episode') { this.playEpisode(it, NS.resumePos(it)); return; }
    NS.router.push(new NS.Detail(it));
  };

  Detail.prototype.playEpisode = function (ep, start) {
    var d = this.data();
    NS.playItem(Object.assign({}, ep, { sn: d.n, bd: d.bd }), { start: start || 0, series: d });
  };

  Detail.prototype.press = function () {
    var self = this;
    var b = this.btns[this.bi];
    if (!b) return;
    var d = this.data();
    if (b.id === 'list') { NS.toggleList(this.item).then(function () { self.render(); }); return; }
    if (b.id === 'rate') { NS.rate(d).then(function (ch) { if (ch) self.render(); }); return; }
    if (b.id === 'more') {
      var it = d.t === 'movie' ? d : Object.assign({}, this.target(), { sn: d.n, sid: d.id });
      NS.cardMenu(it, 'cw').then(function (changed) { if (changed) NS.loadState().then(function () { self.render(); self.buildRows(); }); });
      return;
    }
    if (b.id === 'wait') return;
    if (b.id === 'snd') { NS.trailer.toggle(); return; }
    if (b.id === 'dl') {
      var one = d.t === 'movie';
      var type = one ? 'movie' : 'episode';
      var todo = this.dlList().filter(function (e) { var x = NS.dl.get(type, e.id); return !x || x.status === 'error'; });
      if (!todo.length) { NS.toast(one ? 'Finns redan på servern – spelas därifrån' : 'Hela säsongen är redan nedladdad eller köad', 'info'); return; }
      var ver = this.ver;
      NS.dl.add(todo.map(function (e) { return NS.dl.req(one ? Object.assign({}, e, ver ? { ext: ver.ext || e.ext } : {}) : Object.assign({}, e, { sn: d.n }), one && ver ? { id: ver.id, ext: ver.ext || e.ext } : {}); }));
      return;
    }
    if (b.id === 'ver') {
      NS.menu('Välj version', d.versions.map(function (v) { return { label: NS.versionLabel(v), icon: self.ver && self.ver.id === v.id ? 'check' : null, value: v }; }),
        'Samma titel finns i flera kvaliteter hos leverantören.').then(function (v) { if (v) { self.ver = v; self.render(); } });
      return;
    }
    if (d.t === 'movie') {
      var pv = this.ver ? Object.assign({}, d, { vid: this.ver.id, ext: this.ver.ext || d.ext }) : d;
      NS.playItem(pv, { start: b.id === 'restart' ? 0 : NS.resumePos(d) });
    } else {
      var t = this.target();
      if (!t) return;
      var p = NS.state.progress[t.k];
      this.playEpisode(t, b.id === 'restart' || !p || p.upnext ? 0 : p.pos);
    }
  };

  Detail.prototype.activate = function (first) {
    var self = this;
    if (first) { if (this.info) this.preview(); return; }
    this.pvItem = null;
    NS.loadState().then(function () {
      self.render();
      self.preview();
      if (self.data().t === 'series') {
        var keepZone = self.zone;
        self.buildRows();
        self.setZone(keepZone);
      }
    });
  };
  Detail.prototype.deactivate = function () { NS.preview.stop(); NS.trailer.stop(); NS.cool(NS.warmKeep); this.pvItem = null; };
  Detail.prototype.destroy = function () { document.removeEventListener('nsk-trailer', this._onTr); NS.preview.stop(); NS.trailer.stop(); NS.cool(); this.rows.destroy(); if (this._unDl) this._unDl(); };

  Detail.prototype.onKey = function (a) {
    if (a === 'back') { NS.router.pop(); return; }
    if (this.zone === 'btns') {
      if (a === 'left' && this.bi > 0) this.bi--;
      else if (a === 'right' && this.bi < this.btns.length - 1) this.bi++;
      else if (a === 'down') { this.setZone('rows'); if (this.zone === 'rows') NS.trailer.stop(this.pvHost); return; }
      else if (a === 'ok') { this.press(); return; }
      else if (a === 'play' || a === 'playpause') { this.bi = 0; this.press(); return; }
      this.paintBtns();
      return;
    }
    if (a === 'red') {
      var R = this.rows.currentRow();
      var it = R && R.def.items[R.col];
      if (R && R.def.id === 'eps' && it) {
        var self = this;
        var d = this.data();
        NS.cardMenu(Object.assign({}, it, { sn: d.n, bd: d.bd }), 'eps', R.def.items).then(function (ch) { if (ch) { self.render(); self.rows.repaintRow(self.rows.r); } });
        return;
      }
    }
    this.rows.onKey(a);
  };
  NS.Detail = Detail;

  /* ================================================================ SEARCH */
  var KB = [
    ['a', 'b', 'c', 'd', 'e', 'f'], ['g', 'h', 'i', 'j', 'k', 'l'], ['m', 'n', 'o', 'p', 'q', 'r'], ['s', 't', 'u', 'v', 'w', 'x'],
    ['y', 'z', 'å', 'ä', 'ö', '0'], ['1', '2', '3', '4', '5', '6'],
    ['7', '8', '9', { v: ' ', label: 'Mellanslag', span: 3 }],
    [{ v: 'del', label: 'Radera', span: 3, icon: 'del' }, { v: 'clear', label: 'Rensa', span: 3 }]
  ];

  function Search() {
    var self = this;
    this.q = '';
    this.el = h('div', { class: 'screen search' });
    this.queryEl = h('div', { class: 'query' });
    var keysEl = h('div', { class: 'keys' });
    this.grid = KB.map(function (row, r) {
      var c0 = 0;
      return row.map(function (k) {
        var key = typeof k === 'string' ? { v: k, label: k, span: 1 } : k;
        key.c0 = c0; c0 += key.span; key.r = r;
        key.el = h('div', { class: 'key' + (key.span > 1 ? ' wide' : ''), style: key.span > 1 ? 'grid-column: span ' + key.span : null, onclick: function () { self.focusKey(key); self.type(key.v); } },
          [key.icon ? NS.icon(key.icon) : null, key.icon ? null : key.label]);
        keysEl.appendChild(key.el);
        return key;
      });
    });
    this.kr = 0; this.kc = 0;
    this.el.appendChild(h('div', { class: 'kb' }, [this.queryEl, keysEl]));
    this.hint = h('div', { class: 'hint' }, [h('b', { text: 'Sök' }), 'Skriv några bokstäver för att hitta kanaler, filmer och serier.']);
    this.el.appendChild(this.hint);
    this.rows = new NS.RowsView({
      className: 'rowsonly', info: false, expand: false,
      onSelect: function (it, row) { self.select(it, row); },
      onLeft: function () { self.setZone('kb'); },
      onUp: function () { }
    });
    this.rows.focus(false);
    this.el.appendChild(this.rows.el);
    this.zone = 'kb';
    this.run = NS.debounce(this.search.bind(this), 350);
    this.search();
    this.paint();
  }
  Search.prototype.focusKey = function (k) { this.kr = k.r; this.kc = this.grid[k.r].indexOf(k); this.setZone('kb'); };
  Search.prototype.paint = function () {
    var self = this;
    this.grid.forEach(function (row, r) { row.forEach(function (k, c) { k.el.classList.toggle('focus', self.zone === 'kb' && r === self.kr && c === self.kc); }); });
    this.queryEl.innerHTML = '';
    this.queryEl.appendChild(NS.icon('search'));
    if (this.q) this.queryEl.appendChild(h('span', { text: this.q }));
    if (this.zone === 'kb') this.queryEl.appendChild(h('span', { class: 'caret' }));
    if (!this.q) this.queryEl.appendChild(h('span', { class: 'ph', text: 'Titel, kanal eller namn' }));
  };
  Search.prototype.setZone = function (z) {
    if (z === 'rows' && !this.rows.rows.length) return;
    this.zone = z;
    this.rows.focus(z === 'rows');
    if (z === 'rows') this.rows.layout();
    this.paint();
  };
  Search.prototype.type = function (v) {
    if (v === 'del') this.q = this.q.slice(0, -1);
    else if (v === 'clear') this.q = '';
    else if (this.q.length < 40) this.q += v;
    this.paint();
    this.run();
  };
  Search.prototype.search = function () {
    var self = this;
    var q = this.q.trim();
    if (!q) {
      // nothing typed yet: suggestions instead of an empty screen
      this.hint.style.display = 'none';
      Promise.all([NS.api.list('movie', 'top', 0, 20), NS.api.list('series', 'recent', 0, 20),
        NS.svc.enabled ? NS.api.get('api/services/suggest', 30000).catch(function () { return null; }) : null]).then(function (r) {
        if (self.q.trim()) return;
        var rows = [];
        if (r[0].items && r[0].items.length) rows.push({ id: 's-top', title: 'Förslag: högst betyg', kind: 'poster', items: r[0].items });
        if (r[1].items && r[1].items.length) rows.push({ id: 's-new', title: 'Nya serier', kind: 'poster', items: r[1].items });
        if (r[2] && r[2].items && r[2].items.length) rows.push({ id: 's-svc', title: 'Föreslaget på dina tjänster', kind: 'poster', items: r[2].items });
        self.rows.setRows(rows);
        self.rows.focus(self.zone === 'rows');
        if (!rows.length) self.showHint('Sök', 'Skriv några bokstäver för att hitta kanaler, filmer, serier, skådespelare och genrer.');
      }).catch(function () { self.showHint('Sök', 'Skriv några bokstäver för att hitta kanaler, filmer, serier, skådespelare och genrer.'); });
      return;
    }
    // titles on the streaming services, alongside the library (comes a moment later)
    var ext = NS.svc.enabled ? NS.api.get('api/services/search?q=' + encodeURIComponent(q)).catch(function () { return { items: [] }; }) : Promise.resolve({ items: [] });
    NS.api.search(q).then(function (r) {
      if (self.q.trim() !== q) return;
      var rows = [];
      ext.then(function (x) {
        if (self.q.trim() !== q || !x.items || !x.items.length) return;
        var cur = self.rows.currentRow(), ci = self.rows.current();
        var all = self.rows.rows.map(function (R) { return R.def; }).filter(function (d) { return d.id !== 's-ext'; });
        all.push({ id: 's-ext', title: 'På dina tjänster', kind: 'poster', items: x.items });
        self.rows.setRows(all, cur ? { rowId: cur.def.id, k: ci ? ci.k : '' } : null);
        self.rows.focus(self.zone === 'rows');
        self.hint.style.display = 'none';
      });
      if (r.live.length) rows.push({ id: 's-live', title: 'Kanaler', kind: 'live', items: r.live });
      // titles first; then what matched on actors/director or genre, in its own row so the match makes sense
      var byTitle = function (l) { return l.filter(function (x) { return !x.why; }); };
      var byPeople = r.movie.concat(r.series).filter(function (x) { return x.why === 'people'; });
      var byGenre = r.movie.concat(r.series).filter(function (x) { return x.why === 'genre'; });
      if (byTitle(r.movie).length) rows.push({ id: 's-movie', title: 'Filmer', kind: 'poster', items: byTitle(r.movie) });
      if (byTitle(r.series).length) rows.push({ id: 's-series', title: 'Serier', kind: 'poster', items: byTitle(r.series) });
      if (byPeople.length) rows.push({ id: 's-people', title: 'Med ”' + q + '” bland medverkande eller regi', kind: 'poster', items: byPeople });
      if (byGenre.length) rows.push({ id: 's-genre', title: 'Genre: ' + q, kind: 'poster', items: byGenre });
      self.rows.setRows(rows);
      self.rows.focus(self.zone === 'rows');
      if (!rows.length) self.showHint('Inga träffar', 'Inget matchar ”' + q + '”' + (NS.svc.enabled ? ' i biblioteket. Letar på dina tjänster…' : '. Prova ett kortare ord eller en annan stavning.'));
      else self.hint.style.display = 'none';
    }).catch(function (e) { self.showHint('Sökningen misslyckades', e.message); });
  };
  Search.prototype.showHint = function (t, p) {
    this.hint.innerHTML = '';
    this.hint.appendChild(h('b', { text: t }));
    this.hint.appendChild(document.createTextNode(p));
    this.hint.style.display = '';
  };
  Search.prototype.select = function (it, row) {
    if (it.t === 'live') { NS.playItem(it, { list: row.items }); return; }
    if (it.t === 'ext') { NS.router.push(new NS.ExtDetail(it)); return; }
    NS.router.push(new NS.Detail(it));
  };
  Search.prototype.destroy = function () { this.rows.destroy(); };
  Search.prototype.onKey = function (a, e) {
    var key = e && e.key;
    // Esc (computer keyboard) always leaves search
    if (key === 'Escape') { NS.router.pop(); return; }
    // Backspace / the remote's Back: erase one letter, like a keyboard; with nothing left it leaves search
    if (a === 'back') {
      if (this.zone === 'rows') { this.setZone('kb'); return; }
      if (this.q) { this.type('del'); return; }
      NS.router.pop();
      return;
    }
    if (key === ' ' && this.zone === 'kb') { this.type(' '); return; }
    if (key && key.length === 1 && /[0-9a-zåäöéü\-:&']/i.test(key) && a.indexOf('char:') !== 0 && a.indexOf('num') !== 0 && a !== 'left' && a !== 'right') { this.type(key.toLowerCase()); return; }
    if (a.indexOf('num') === 0) { this.type(a.slice(3)); return; }
    if (a.indexOf('char:') === 0) { this.type(a.slice(5)); return; }
    if (this.zone === 'rows') { this.rows.onKey(a); return; }
    var row = this.grid[this.kr];
    var key = row[this.kc];
    if (a === 'left') { if (this.kc > 0) this.kc--; }
    else if (a === 'right') { if (this.kc < row.length - 1) this.kc++; else { this.setZone('rows'); return; } }
    else if (a === 'up' || a === 'down') {
      var nr = this.kr + (a === 'up' ? -1 : 1);
      if (nr >= 0 && nr < this.grid.length) {
        var target = this.grid[nr];
        var idx = target.findIndex(function (k) { return key.c0 >= k.c0 && key.c0 < k.c0 + k.span; });
        this.kr = nr; this.kc = idx < 0 ? target.length - 1 : idx;
      }
    } else if (a === 'ok') { this.type(key.v); return; }
    this.paint();
  };
  NS.Search = Search;

  /* ================================================================ SETTINGS */
  function Settings() {
    var self = this;
    var touch = NS.touch, on = !!NS.profile; // (opened from "Vem tittar?" before a profile is chosen: nothing of a profile's own)
    this.el = h('div', { class: 'screen settings' });
    this.el.appendChild(h('div', { class: 'set-top' }, [
      this.backEl = h('button', { class: 'set-back', type: 'button', 'aria-label': 'Tillbaka', onclick: function () { NS.router.pop(); } }, NS.icon('back')),
      h('h1', { text: 'Inställningar' })]));
    this.items = [
      on && { id: 'profile', icon: 'user', label: 'Byt profil' },
      on && { id: 'avatar', icon: 'smile', label: 'Välj profilbild' },
      on && { id: 'team', icon: 'star', label: 'Favoritlag' },
      on && { id: 'subs', icon: 'sub', label: 'Undertexter' },
      { id: 'refresh', icon: 'refresh', label: 'Uppdatera utbudet' },
      touch ? { id: 'setup', icon: 'settings', label: 'Leverantör, profiler och kategorier' } : { id: 'phone', icon: 'phone', label: 'Ändra i mobilen' },
      { id: 'about', icon: 'info', label: 'Om appen' },
      !touch && { id: 'exit', icon: 'power', label: 'Avsluta' }
    ].filter(Boolean);
    this.i = touch ? -1 : 0; // a finger has chosen nothing yet
    this.els = this.items.map(function (it, i) {
      return h('div', { class: 'mi', onclick: function () { self.i = touch && self.i === i && !/refresh|team|subs/.test(it.id) ? -1 : i; self.paint(); self.press(); } }, [NS.icon(it.icon), it.label]);
    });
    this.el.appendChild(h('div', { class: 'menu' }, this.els));
    this.panel = h('div', { class: 'panel' });
    this.el.appendChild(this.panel);
    this.paint();
  }
  Settings.prototype.paint = function () {
    var self = this;
    this.els.forEach(function (e, i) { e.classList.toggle('focus', i === self.i && !self.onBack); });
    var it = this.items[this.i];
    var p = this.panel;
    p.innerHTML = '';
    if (!it) { p.remove(); return; }
    if (NS.touch) this.els[this.i].parentNode.insertBefore(p, this.els[this.i].nextSibling); // right under what was tapped
    var st = NS.status || {};
    if (it.id === 'avatar') {
      p.appendChild(h('h2', { text: 'Välj profilbild' }));
      p.appendChild(h('p', { text: 'Seriefigurer, hjältar, djur, monster, robotar och mycket mer. Bilden syns på alla dina skärmar.' }));
      p.appendChild(NS.avatar(NS.profile, 'div', 'set-av'));
    } else if (it.id === 'profile') {
      p.appendChild(h('h2', { text: 'Profil: ' + (NS.profile ? NS.profile.name : '') }));
      p.appendChild(h('p', { text: 'Varje profil har en egen lista, egen historik och egen ”Fortsätt titta”. Barnprofiler visar bara barnkategorier.' }));
    } else if (it.id === 'team') {
      var tm = NS.teamNames();
      p.appendChild(h('h2', { text: 'Favoritlag: ' + tm }));
      p.appendChild(h('p', { text: 'När tv-guiden visar en match med laget, som pågår eller börjar inom en timme, syns den högst upp på startsidan. Tryck OK där för att byta till kanalen.' }));
      p.appendChild(h('p', { class: 'soft', text: 'Tryck OK för att välja lag. Gäller profilen ' + (NS.profile ? NS.profile.name : '') + '.' }));
    } else if (it.id === 'subs') {
      var sl = NS.pref('sub');
      p.appendChild(h('h2', { text: 'Undertexter: ' + (sl ? NS.langName(sl) : 'Av') }));
      p.appendChild(h('p', { text: 'Det här språket väljs automatiskt när en film eller serie har det. Talar filmen redan samma språk visas bara texten för utländska repliker.' }));
      p.appendChild(h('p', { class: 'soft', text: 'Byter du undertext i spelaren sparas valet här, för profilen ' + (NS.profile ? NS.profile.name : '') + '.' }));
    } else if (it.id === 'refresh') {
      p.appendChild(h('h2', { text: 'Uppdatera utbudet' }));
      p.appendChild(h('p', { text: 'Hämtar kanaler, filmer, serier och tv-guide från leverantören på nytt. Det sker också automatiskt två gånger per dygn.' }));
      if (this.refreshing) p.appendChild(h('p', {}, [h('span', { class: 'spinner', style: 'display:inline-block;vertical-align:middle;margin-right:1.6rem' }), this.refreshing]));
    } else if (it.id === 'phone') {
      var url = NS.lanUrl() + '/setup';
      p.appendChild(h('h2', { text: 'Ändra inställningar i mobilen' }));
      p.appendChild(h('p', { text: 'Där byter du leverantör, lägger till profiler och väljer vilka kategorier som ska synas.' }));
      p.appendChild(h('p', { text: url }));
      p.appendChild(h('div', { class: 'qr' }, NS.img('api/qr.svg?text=' + encodeURIComponent(url))));
    } else if (it.id === 'about') {
      p.appendChild(h('h2', { text: (st.appName || 'Norrsken') + ' ' + (st.version || '') }));
      var c = st.counts || {};
      var dl = h('dl');
      var row = function (k, v) { dl.appendChild(h('dt', { text: k })); dl.appendChild(h('dd', { text: v })); };
      row('Kanaler', String(c.live || 0));
      row('Filmer', String(c.movie || 0));
      row('Serier', String(c.series || 0));
      row('Tv-guide', st.epg && st.epg.count ? st.epg.count + ' program' : st.epg && st.epg.loading ? 'laddas…' : 'saknas');
      row('Senast uppdaterat', st.at ? new Date(st.at).toLocaleString('sv-SE') : '–');
      row('MKV och undertexter', st.ffmpeg ? 'Ja' : 'Nej (ffmpeg saknas på servern)');
      row('Server', NS.lanUrl().replace(/^https?:\/\//, ''));
      p.appendChild(dl);
      p.appendChild(h('p', { class: 'soft set-lic', text: 'Profilbilder: Fluent Emoji av Microsoft (MIT), Adventurer och Lorelei av Lisa Wischofsky (CC BY 4.0, CC0), Custom Avatar av Ashley Seo (CC BY 4.0) och Bottts av Pablo Stanley.' }));
    } else if (it.id === 'exit') {
      p.appendChild(h('h2', { text: 'Avsluta appen' }));
      p.appendChild(h('p', { text: 'Du kommer tillbaka till tv:ns startskärm.' }));
    }
  };
  Settings.prototype.press = function () {
    var self = this;
    var it = this.items[this.i];
    if (!it) return;
    if (it.id === 'avatar') NS.pickAvatar(NS.profile);
    else if (it.id === 'setup') location.href = 'setup';
    else if (it.id === 'profile') NS.router.reset(new Profiles(NS.status.profiles));
    else if (it.id === 'team') NS.pickTeam().then(function (ch) { if (ch) { NS.state.dirty = true; self.paint(); } });
    else if (it.id === 'subs') NS.pickSubLang().then(function (ch) { if (ch) self.paint(); });
    else if (it.id === 'exit') NS.exitApp();
    else if (it.id === 'refresh' && !this.refreshing) {
      this.refreshing = 'Startar…';
      this.paint();
      NS.api.post('api/refresh', {}).then(function () {
        var poll = function () {
          NS.api.status().then(function (st) {
            NS.status = st;
            if (st.loading) { self.refreshing = st.stage || 'Laddar…'; self.paint(); self._t = setTimeout(poll, 1200); return; }
            self.refreshing = null;
            self.paint();
            NS.state.dirty = true;
            NS.toast(st.error ? st.error : 'Utbudet är uppdaterat', st.error ? 'info' : 'check');
          });
        };
        self._t = setTimeout(poll, 800);
      });
    }
  };
  Settings.prototype.activate = function () {
    var self = this;
    NS.api.status().then(function (st) { NS.status = st; self.paint(); }).catch(function () {});
    NS.loadTeams().then(function () { self.paint(); });
  };
  Settings.prototype.destroy = function () { clearTimeout(this._t); };
  Settings.prototype.onKey = function (a) {
    if (a === 'back') { NS.router.pop(); return; }
    if (this.onBack) { // the arrow at the top
      if (a === 'ok') { NS.router.pop(); return; }
      if (a === 'down') this.onBack = false;
    } else if (a === 'up' && this.i > 0) this.i--;
    else if (a === 'up' && this.i === 0) this.onBack = !!this.backEl.offsetParent; // (hidden where there is no pointer)
    else if (a === 'down' && this.i < this.items.length - 1) this.i++;
    else if (a === 'ok') { this.press(); return; }
    this.backEl.classList.toggle('kf', !!this.onBack);
    this.paint();
  };
  NS.Settings = Settings;
})();
