/*
 * Norrsken – the streaming-style start screen (Netflix-inspired) for every device: phone, iPad, iMac and the TV.
 * It is only the browsing: every list comes from the server (the provider's films, series, channels, the TV guide,
 * Min lista, what you were watching, the favourite team's matches) and everything plays in the app's own player
 * (hls.js / mpegts / the screen's own <video>, pause on live TV, match recordings, AirPlay in the player).
 * The classic screens are still there: ?ui=classic (or "Klassisk design" in the profile menu) brings them back.
 */
(function () {
  'use strict';
  var NS = window.NS;
  var h = NS.h;

  var classic = /[?&]ui=classic/.test(location.search) || (!/[?&]ui=(ny|new|stream)/.test(location.search) && NS.store.get('ui', '') === 'classic');
  if (/[?&]ui=(ny|new|stream)/.test(location.search)) NS.store.set('ui', '');
  if (/[?&]ui=classic/.test(location.search)) NS.store.set('ui', 'classic');
  if (classic) return;

  var ClassicBrowse = NS.Browse;

  /* ---------------------------------------------------------------- which device */
  var UA = navigator.userAgent || '';
  var TV_UA = /Titan|SmartTV|SMART-TV|Web0S|WebOS|Tizen|HbbTV|NetCast|Android TV|AFT[A-Z]|BRAVIA|Philips|CrKey|\bTV\b/i;
  var finePointer = !!(window.matchMedia && matchMedia('(pointer: fine)').matches);
  var hoverAny = !!(window.matchMedia && matchMedia('(any-hover: hover)').matches);
  /** A TV: a TV browser, or a big screen with no mouse and no touch (the remote's arrows are all there is). */
  function looksLikeTv() {
    if (/[?&]tv=1/.test(location.search)) return true;
    if (/[?&]tv=0/.test(location.search)) return false;
    if (NS.touch) return false;
    if (TV_UA.test(UA)) return true;
    return !finePointer && !hoverAny && window.innerWidth >= 960;
  }
  var mouseSeen = false;
  var phone = function () { return window.innerWidth <= 640; };

  /* ---------------------------------------------------------------- little helpers */
  function svgIcon(name) { return NS.icon(name); }
  function btn(cls, kids, onClick, attrs) {
    var a = Object.assign({ class: cls, 'data-f': '', tabindex: '0', type: 'button' }, attrs || {});
    var b = h('button', a, kids);
    b.addEventListener('click', function (e) { e.stopPropagation(); onClick(e); });
    return b;
  }
  function pic(src, cls) {
    var im = h('img', { class: cls || '', alt: '', loading: 'lazy', decoding: 'async' });
    im.onerror = function () { im.style.display = 'none'; if (im.parentNode) im.parentNode.classList.add('noimg'); };
    im.src = src;
    return im;
  }
  function yearOf(it) { return it.y ? String(it.y) : ''; }
  function ratingEl(it) { return it.r ? h('span', { class: 'match-score', text: '★ ' + (Math.round(it.r * 10) / 10) }) : null; }
  function durText(min) { if (!min) return ''; min = Math.round(min); return min >= 60 ? Math.floor(min / 60) + ' t ' + (min % 60) + ' min' : min + ' min'; }
  function compact(list) { return list.filter(function (x) { return !!x; }); }
  function progressOf(it) {
    var pr = NS.state.progress[it.k];
    var pos = it.pos || (pr && pr.pos) || 0, dur = it.dur || (pr && pr.dur) || 0;
    return dur > 0 && pos > 0 ? Math.min(100, pos / dur * 100) : 0;
  }
  function progressEl(pct) { return h('div', { class: 'progress-track' }, h('div', { class: 'progress-fill', style: 'width:' + Math.max(2, Math.round(pct)) + '%' })); }
  function teamBall(side) {
    if (!side) return h('span', { class: 'tb' });
    var b = NS.teamBadge({ n: side.n, col: side.col || ['#444', '#fff'], ab: side.ab, img: side.img, flag: side.flag }, 'tb');
    return b;
  }
  /** Category names without the provider's prefixes: "Series: Nordic 4K" → "Nordic 4K", "Sweden - Nationella" → "Nationella". */
  function niceCat(name) {
    var s0 = String(name || '');
    var t = s0.replace(/^\s*(?:live|series|serier|movies?|films?|filmer|vod|tv|channels?|kanaler)\s*[:|\-–»]\s*/i, '')
      .replace(/^\s*(?:sweden|sverige|swe|se)\s*[:|\-–»]\s*/i, '')
      .replace(/\s*[([](?:se|swe|sv)[)\]]\s*$/i, '').trim();
    return t || s0;
  }
  var WD = ['sön', 'mån', 'tis', 'ons', 'tor', 'fre', 'lör'];
  /**
   * A channel's name for people. Event channels ("[TV4Play] (5/12) 15:00 IF Björklöven - Luleå HF") become
   * the service ("TV4 Play"), the event ("IF Björklöven – Luleå HF") and when ("lör 5/12 15:00").
   */
  function niceCh(name) {
    var s0 = String(name || ''), tag = '';
    var s1 = s0.replace(/\[([^\]]+)\]\s*/g, function (m, t) { if (!tag) tag = t; return ''; }).trim();
    tag = tag.replace(/([a-z0-9])(?=[A-Z][a-z])/g, '$1 ');
    var m = /^\((\d{1,2})\/(\d{1,2})\)\s*(\d{1,2})[:.](\d{2})\s*[-–:|]?\s*(.+)$/.exec(s1);
    if (!m) return { n: s1 || s0 };
    var now = new Date(), d = new Date(now.getFullYear(), +m[2] - 1, +m[1], +m[3], +m[4]);
    if (d - now > 200 * 86400000) d.setFullYear(d.getFullYear() - 1);
    if (now - d > 200 * 86400000) d.setFullYear(d.getFullYear() + 1);
    return { n: tag || 'Evenemang', ev: { t: m[5].replace(/\s+-\s+/g, ' – '), when: WD[d.getDay()] + ' ' + m[1] + '/' + m[2] + ' ' + m[3] + ':' + m[4], at: +d } };
  }
  NS.niceCat = niceCat;
  NS.niceCh = niceCh;
  /** "Nytt hos oss" / "Nya avsnitt": added (or a series updated) in the last two weeks. */
  function newLabel(it) {
    if (!it.add || Date.now() / 1000 - it.add > 14 * 86400) return '';
    return it.t === 'series' ? 'Nya avsnitt' : it.t === 'movie' ? 'Nytt hos oss' : '';
  }
  function liveNow(it) {
    var e = NS.epgFor(it.id);
    return e && e.now ? e.now : null;
  }

  /* ================================================================ the screen */
  var TABS = [
    { id: 'home', label: 'Hem', icon: 'home' },
    { id: 'series', label: 'Serier', icon: 'series' },
    { id: 'movie', label: 'Filmer', icon: 'film' },
    { id: 'live', label: 'Live-tv', icon: 'live' },
    { id: 'guide', label: 'Tv-guide', icon: 'guide' },
    { id: 'mylist', label: 'Min lista', icon: 'list' }
  ];

  function Stream(page) {
    var self = this;
    this.page = page === 'movies' ? 'movie' : page || 'home';
    this.el = h('div', { class: 'screen ns2' });
    this.tv = looksLikeTv();
    this.el.classList.toggle('tv', this.tv);
    this.build();
    this.applyScale();
    this._resize = function () { self.applyScale(); };
    window.addEventListener('resize', this._resize);
    this._mouse = function () { if (!mouseSeen) { mouseSeen = true; if (self.tv && !TV_UA.test(UA) && !/[?&]tv=1/.test(location.search)) self.setTv(false); } };
    this.el.addEventListener('mousemove', this._mouse);
    this._epg = function () { self.paintLive(); };
    document.addEventListener('nsk-epg', this._epg);
    this.load(this.page);
  }

  /** The whole layout bigger: on a TV sized to the screen (seen from the sofa), on a big computer screen (iMac) some. */
  Stream.prototype.applyScale = function () {
    var z = this.tv ? Math.max(1, Math.min(2.2, window.innerWidth / 1280)) : NS.touch ? 1 : Math.max(1, Math.min(1.5, window.innerWidth / 1700));
    this.el.style.zoom = z === 1 ? '' : String(z);
    // vh/vw inside a zoomed box would be zoomed too: the stylesheet uses these instead
    this.el.style.setProperty('--vw', (window.innerWidth / z / 100) + 'px');
    this.el.style.setProperty('--vh', (window.innerHeight / z / 100) + 'px');
  };
  Stream.prototype.setTv = function (on) {
    if (this.tv === on) return;
    this.tv = on;
    this.el.classList.toggle('tv', on);
    this.applyScale();
  };

  Stream.prototype.build = function () {
    var self = this;
    var p = NS.profile || { name: '?', color: '#888' };
    var appName = (NS.status && NS.status.appName) || 'Norrsken';
    var nameParts = /^norr(.+)$/i.exec(appName);

    // TV: the menu on the left
    this.side = h('aside', { class: 'tv-sidebar', 'aria-label': 'Meny' });
    var sideItems = [{ id: 'search', label: 'Sök', icon: 'search' }].concat(TABS).concat([{ id: 'profile', label: p.name }]);
    sideItems.forEach(function (t) {
      var kids = t.id === 'profile' ? [NS.avatar(p, 'span', 'av'), h('span', { text: t.label })]
        : [svgIcon(t.icon), h('span', { text: t.label })];
      var b = btn('tv-nav-item', kids, function () { self.navTo(t.id); }, { 'data-tab': t.id, 'data-zone': 'side' });
      self.side.appendChild(b);
    });

    this.main = h('div', { class: 'ns2-main scrollable' });
    // the header
    this.header = h('header', { class: 'top-header' });
    var logo = btn('logo', nameParts ? ['NORR', h('span', { text: nameParts[1].toUpperCase() })] : [appName.toUpperCase()], function () { self.navTo('home'); });
    this.nav = h('nav', { class: 'desktop-nav', 'aria-label': 'Huvudmeny' });
    TABS.forEach(function (t) { self.nav.appendChild(btn('nav-link', t.label, function () { self.navTo(t.id); }, { 'data-tab': t.id })); });
    this.searchBox = h('div', { class: 'search-box' });
    this.searchInput = h('input', { type: 'search', placeholder: 'Titlar, kanaler, skådespelare…', 'aria-label': 'Sök', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', 'data-f': '' });
    var sBtn = btn('s-btn', svgIcon('search'), function () {
      if (!self.searchBox.classList.contains('open')) { self.toggleSearch(true); return; }
      closeSearch();
    }, { 'aria-label': 'Sök' });
    // closing the box also leaves its results, back to the page it was opened on
    var closeSearch = function () { self.searchInput.value = ''; self.toggleSearch(false); self.load(self.page === 'search' ? self.fromPage || 'home' : self.page); };
    this.searchBox.appendChild(sBtn);
    this.searchBox.appendChild(this.searchInput);
    var doSearch = NS.debounce(function () { self.search(self.searchInput.value); }, 280);
    this.searchInput.addEventListener('input', doSearch);
    this.searchInput.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') closeSearch();
      if (e.key === 'ArrowDown') { e.preventDefault(); self.searchInput.blur(); self.move('down'); }
    });
    this.airBtn = btn('icon-btn', svgIcon('airplay'), function () { self.airplay(); }, { id: 'airplay-btn', title: 'AirPlay och Cast', 'aria-label': 'AirPlay' });
    this.clockEl = h('span', { class: 'clock' });
    var avatar = this.avatarBtn = btn('avatar-btn pav', '', function () { self.profileMenu(); }, { 'data-p': p.id || '', style: 'background:' + (p.color || '#888'), title: p.name || '', 'aria-label': 'Profil' });
    avatar.innerHTML = NS.avatarSvg(p);
    // the phone: a small mark and the page's name, as the phone apps do
    this.mTitle = h('span', { class: 'm-title', text: 'Hem' });
    var mBrand = btn('m-brand', [h('span', { class: 'm-mark' }, NS.nMark()), this.mTitle], function () { self.navTo('home'); }, { 'aria-label': appName });
    this.header.appendChild(h('div', { class: 'brand-group' }, [logo, mBrand, this.nav]));
    this.header.appendChild(h('div', { class: 'header-actions' }, [this.searchBox, this.clockEl, this.airBtn, avatar]));
    // under the header: the page's name and its categories (computer, iPad, TV) / quick choices (phone)
    this.sub = h('div', { class: 'sub-nav' });
    this.chips = h('div', { class: 'm-chips' });
    this.header.appendChild(this.chips);
    this.main.appendChild(this.header);
    this.main.appendChild(this.sub);
    this.view = h('main', { class: 'main-content' });
    this.main.appendChild(this.view);
    var lastY = 0;
    this.main.addEventListener('scroll', function () {
      var y = self.main.scrollTop;
      self.header.classList.toggle('scrolled', y > 24);
      if (y > 400 && self.heroTr && !self.modalItem) NS.trailer.stop(self.heroTr.bg);
      else if (y < 200 && self.heroTr && !self.modalItem) NS.trailer.resume(self.heroTr.it, self.heroTr.bg);
      // the phone's chips go away while scrolling down and come back on the way up
      if (Math.abs(y - lastY) > 6) { self.chips.classList.toggle('away', y > 60 && y > lastY); lastY = y; }
    }, { passive: true });

    // the phone: tabs at the bottom
    this.tabbar = h('nav', { class: 'mobile-tabbar', 'aria-label': 'Meny' });
    [{ id: 'home', label: 'Hem', icon: 'home' }, { id: 'live', label: 'Kanaler', icon: 'live' }, { id: 'search', label: 'Sök', icon: 'search' }, { id: 'mylist', label: 'Min lista', icon: 'list' }].forEach(function (t) {
      self.tabbar.appendChild(btn('tab-item', [svgIcon(t.icon), h('span', { text: t.label })], function () { self.navTo(t.id); }, { 'data-tab': t.id }));
    });

    // details window / bottom sheet, and the AirPlay window
    this.modalBg = h('div', { class: 'modal-backdrop' });
    this.modal = h('div', { class: 'detail-modal', role: 'dialog', 'aria-modal': 'true' });
    this.modalBg.appendChild(this.modal);
    this.modalBg.addEventListener('click', function (e) { if (e.target === self.modalBg) self.closeModal(); });
    // scrolled down to the episodes: the trailer is out of sight, so it ends (and is not heard)
    this.modal.addEventListener('scroll', function () { if (self.artEl && self.modal.scrollTop > self.artEl.clientHeight) NS.trailer.stop(self.artEl); else if (self.artEl && self.modalItem && self.modal.scrollTop < self.artEl.clientHeight / 2) NS.trailer.resume(self.modalItem, self.artEl); }, { passive: true });

    this.el.appendChild(this.side);
    this.el.appendChild(this.main);
    this.el.appendChild(this.tabbar);
    this.el.appendChild(this.modalBg);
  };

  var PAGE_NAME = { home: 'Hem', series: 'Serier', movie: 'Filmer', live: 'Kanaler', mylist: 'Min lista', search: 'Sök' };
  /** The phone's quick choices, and on the film and series pages the page's name with its categories. */
  Stream.prototype.paintNav = function (id, cats) {
    var self = this;
    this.mTitle.textContent = PAGE_NAME[id] || 'Hem';
    this.chips.innerHTML = '';
    this.chips.classList.remove('away');
    var catBtn = function (cls) { return btn(cls, ['Kategorier', h('span', { class: 'chev', text: '▾' })], function () { self.pickCat(id, cats); }); };
    if (id === 'series' || id === 'movie') {
      this.chips.appendChild(btn('chip x', '✕', function () { self.navTo('home'); }, { 'aria-label': 'Tillbaka till Hem' }));
      this.chips.appendChild(btn('chip on', PAGE_NAME[id], function () { self.navTo(id); }));
      if (cats && cats.length) this.chips.appendChild(catBtn('chip'));
    } else if (id === 'live') {
      this.chips.appendChild(btn('chip', 'Tv-guide', function () { self.navTo('guide'); }));
      this.chips.appendChild(btn('chip', 'Favoriter', function () { self.navTo('mylist'); }));
    } else if (id === 'home') {
      [['series', 'Serier'], ['movie', 'Filmer'], ['guide', 'Tv-guide']].forEach(function (c) { self.chips.appendChild(btn('chip', c[1], function () { self.navTo(c[0]); })); });
      this.chips.appendChild(btn('chip', ['Kategorier', h('span', { class: 'chev', text: '▾' })], function () { self.pickHomeCats(); }));
    }
    this.sub.innerHTML = '';
    this.sub.classList.toggle('on', id === 'series' || id === 'movie');
    if (id === 'series' || id === 'movie') {
      this.sub.appendChild(h('h1', { class: 'sub-title', text: PAGE_NAME[id] }));
      if (cats && cats.length) this.sub.appendChild(catBtn('sub-cats'));
    }
  };

  /** All the categories of films or series, in a list over the page (finger, mouse and remote alike). */
  Stream.prototype.pickCat = function (type, cats, pick, on) {
    var self = this;
    if (!cats || !cats.length) return;
    var list = h('div', { class: 'cat-list' });
    var bg = h('div', { class: 'cat-sheet', role: 'dialog', 'aria-modal': 'true' }, [list]);
    var close = function () { bg.remove(); self._air = null; if (self._back && (self.tv || self._keys)) self.focusEl(self._back, true); };
    this._back = document.activeElement;
    this._air = { close: close, el: bg };
    bg.addEventListener('click', function (e) { if (e.target === bg || e.target === list) close(); });
    var mixed = type === 'home';
    cats.forEach(function (c) {
      list.appendChild(btn('cat-item', niceCat(c.label) + (mixed ? (c.type === 'series' ? '  · serier' : '  · filmer') : ''), function () { close(); if (pick) pick(c.id); else NS.router.push(new NS.Grid(c.type, c.id, niceCat(c.label))); }));
      if (on && c.id === on) list.lastChild.classList.add('on');
    });
    bg.appendChild(btn('cat-close', '✕', close, { 'aria-label': 'Stäng' }));
    this.el.appendChild(bg);
    var here = list.querySelector('.on'), first = here || list.querySelector('[data-f]');
    if (here) here.scrollIntoView({ block: 'center' });
    if (first && (this.tv || this._keys)) this.focusEl(first, true);
  };

  /** From the start page: the series' and films' categories together (fetched when asked for). */
  Stream.prototype.pickHomeCats = function () {
    var self = this;
    var get = function (t) { return NS.api.page(t).then(function (r) { var out = []; (r.rows || []).forEach(function (x) { if (x.kind === 'pill') out = out.concat(x.items.filter(function (i) { return i.t === 'cat'; })); }); return out; }).catch(function () { return []; }); };
    Promise.all([get('series'), get('movie')]).then(function (a) { self.pickCat('home', a[0].concat(a[1])); });
  };

  Stream.prototype.markTab = function (id) {
    var all = this.el.querySelectorAll('[data-tab]');
    for (var i = 0; i < all.length; i++) all[i].classList.toggle('active', all[i].getAttribute('data-tab') === id);
  };

  /** A menu choice: a list of its own, or one of the app's other screens (guide, search on the TV, profiles). */
  Stream.prototype.navTo = function (id) {
    if (id === 'guide') { NS.router.push(new NS.Guide()); return; }
    if (id === 'profile') { this.profileMenu(); return; }
    if (id === 'search') {
      // the TV has no keyboard: the app's own search with its on-screen keyboard
      if (this.tv) { NS.router.push(new NS.Search()); return; }
      this.toggleSearch(true);
      this.load('search');
      return;
    }
    this.searchInput.value = '';
    this.toggleSearch(false);
    this.load(id);
  };

  Stream.prototype.toggleSearch = function (on) {
    if (on === undefined) on = !this.searchBox.classList.contains('open');
    this.searchBox.classList.toggle('open', on);
    this.header.classList.toggle('searching', on); // a tablet: the box needs the room the menu has
    if (on) { var i = this.searchInput; setTimeout(function () { try { i.focus(); } catch (e) { /* ignore */ } }, 30); }
  };

  /* ---------------------------------------------------------------- loading the lists */
  Stream.prototype.load = function (page) {
    var self = this;
    if (page === 'movies') page = 'movie';
    this.page = page;
    clearTimeout(this._heroT);
    if (this.heroTr) NS.trailer.stop(this.heroTr.bg);
    this.heroTr = null;
    this.markTab(page);
    var tok = this._tok = {};
    if (page === 'search') { this.renderSearch(null, this.searchInput.value); if (this.searchInput.value) this.search(this.searchInput.value); return Promise.resolve(); }
    if (!this.view.firstChild) this.view.appendChild(h('div', { class: 'loading', text: 'Laddar…' }));
    return NS.api.page(page).then(function (res) {
      if (tok !== self._tok) return;
      self.res = res;
      self.sportKey = NS.sportKey(res.sport);
      if (page === 'live') self.renderLive(res);
      else if (page === 'mylist') self.renderMyList(res);
      else self.renderBrowse(res);
      self.main.scrollTop = 0;
      self.focusFirst();
    }).catch(function (e) {
      if (e && e.status === 503) { NS.router.reset(new NS.Welcome()); return; }
      NS.toast((e && e.message) || 'Kunde inte hämta listan', 'info');
    });
  };

  Stream.prototype.focusFirst = function () {
    if (!this.tv && !this._keys) return; // with a mouse or a finger nothing needs a focus to start with
    var f = this.view.querySelector('.hero [data-f], .content-row [data-f], .epg-section [data-f]');
    if (f) this.focusEl(f, true);
  };

  /* ---------------------------------------------------------------- start page, films, series */
  Stream.prototype.renderBrowse = function (res) {
    var self = this;
    this.view.innerHTML = '';
    var all = (res.rows || []).filter(function (r) { return r.items && r.items.length; });
    var cats = [];
    var rows = all.filter(function (r) { if (r.kind === 'pill') { cats = cats.concat(r.items.filter(function (x) { return x.t === 'cat'; })); return false; } return true; });
    this.paintNav(this.page, cats);
    var hero = null;
    if (res.sport && res.sport.ch && (this.page === 'home')) hero = this.sportHero(res.sport);
    else {
      var feat = res.featured || [];
      var pick = feat.length ? feat[Math.floor(Math.random() * Math.min(feat.length, 6))] : null;
      if (!pick) { // no featured title: the first film or series in the lists
        for (var i = 0; i < rows.length && !pick; i++) { var x = rows[i].items[0]; if (x && (x.t === 'movie' || x.t === 'series')) pick = x; }
      }
      if (pick) hero = this.titleHero(pick);
    }
    if (hero) this.view.appendChild(hero);
    this.heroTr = hero && hero._trailer || null;
    this.heroTrailer();
    var box = h('div', { class: 'rows-container' + (hero ? '' : ' flat') });
    rows.forEach(function (r) { box.appendChild(self.row(r)); });
    if (!rows.length && !hero) box.appendChild(h('div', { class: 'epg-section' }, h('p', { class: 'empty', text: this.page === 'home' ? 'Utbudet laddas fortfarande, eller så är alla kategorier dolda.' : 'Inget att visa här.' })));
    this.view.appendChild(box);
    this.paintLive();
  };

  /** The trailer of the billboard's title, by itself, in its backdrop (not on the phone: a poster is there). Stops when scrolled past. */
  Stream.prototype.heroTrailer = function () {
    var self = this, x = this.heroTr;
    clearTimeout(this._heroT);
    if (!x) return;
    this._heroT = setTimeout(function () {
      if (self.heroTr !== x || NS.router.top() !== self || self.modalItem || self._air || !x.bg.clientWidth || self.main.scrollTop > 200) return;
      NS.trailer.start(x.it, x.bg);
    }, 2000);
  };

  /** The billboard: a film or series, its backdrop behind, its text fetched when it comes. */
  Stream.prototype.titleHero = function (it) {
    var self = this;
    var sec = h('section', { class: 'hero' });
    var bg = h('div', { class: 'hero-backdrop' });
    var card = h('div', { class: 'mobile-hero-card' });
    var content = h('div', { class: 'hero-content' });
    sec.appendChild(bg); sec.appendChild(h('div', { class: 'hero-vignette-left' })); sec.appendChild(h('div', { class: 'hero-vignette-bottom' }));
    sec.appendChild(content); sec.appendChild(card);
    var shown = it;
    card.addEventListener('click', function () { self.openDetail(shown); }); // once: paint() runs again when the text comes
    var paint = function (d) {
      shown = d;
      var art = d.bd || d.img || '';
      bg.style.backgroundImage = art ? 'url("' + String(art).replace(/"/g, '%22') + '")' : '';
      var cardArt = d.img || d.bd;
      card.style.backgroundImage = cardArt ? 'url("' + String(cardArt).replace(/"/g, '%22') + '")' : '';
      // a poster has the title in the picture: the text title only when there is none (or it does not load)
      card.classList.remove('has-art');
      if (d.img) { var probe = new Image(); probe.onload = function () { card.classList.add('has-art'); }; probe.src = d.img; }
      var kind = d.t === 'series' ? 'Serie' : 'Film';
      var meta = function () { return h('div', { class: 'hero-meta' }, compact([ratingEl(d), yearOf(d) ? h('span', { text: yearOf(d) }) : null, d.age ? h('span', { class: 'age-badge', text: d.age }) : null, d.dur ? h('span', { text: durText(d.dur) }) : null, d.q ? h('span', { class: 'age-badge', text: d.q }) : null, d.g ? h('span', { text: String(d.g).split(',').slice(0, 2).join(' • ') }) : null])); };
      var inList = NS.inList(d.k);
      content.innerHTML = '';
      content.appendChild(h('div', { class: 'hero-badge' }, [NS.nMark(), kind === 'Serie' ? 'Serie' : 'Utvald film']));
      content.appendChild(h('h1', { class: 'hero-title', text: d.n }));
      content.appendChild(meta());
      if (d.p) content.appendChild(h('p', { class: 'hero-desc', text: d.p }));
      content.appendChild(h('div', { class: 'hero-buttons' }, [
        btn('btn-play', [svgIcon('play'), progressOf(d) ? 'Fortsätt' : 'Spela'], function () { self.play(d); }),
        btn('btn-info', [svgIcon('info'), 'Mer info'], function () { self.openDetail(d); })
      ]));
      NS.trailer.tvButton();
      card.innerHTML = '';
      card.appendChild(h('div', { class: 'hero-badge' }, [NS.nMark(), kind]));
      card.appendChild(h('h1', { class: 'hero-title', text: d.n }));
      card.appendChild(meta());
      if (newLabel(d)) card.appendChild(h('div', { class: 'hero-note', text: newLabel(d) }));
      card.appendChild(h('div', { class: 'hero-buttons' }, [
        btn('btn-play', [svgIcon('play'), d.t === 'series' ? 'Spela upp serie' : progressOf(d) ? 'Fortsätt' : 'Spela upp'], function () { self.play(d); }),
        btn('btn-info', [svgIcon(inList ? 'check' : 'plus'), 'Min lista'], function () { NS.toggleList(d).then(function () { paint(d); }); })
      ]));
    };
    paint(it);
    sec._trailer = { it: it, bg: bg };
    if (it.t === 'movie' || it.t === 'series') NS.infoFor(it).then(function (info) { if (sec.isConnected !== false) paint(Object.assign({}, it, info)); }).catch(function () {});
    return sec;
  };

  /** The favourite team's match on the billboard: live, recorded, or about to start. */
  Stream.prototype.sportHero = function (m) {
    var self = this;
    var sec = h('section', { class: 'hero sport' });
    var c1 = (m.team && m.team.col && m.team.col[0]) || '#7a1020';
    var sides = m.sides || [];
    var c2 = (sides[1] && sides[1].col && sides[1].col[0]) || '#123a20';
    if (sides[0] && sides[0].col && sides[0].col[0]) c1 = sides[0].col[0];
    var grad = 'linear-gradient(110deg,' + c1 + ' 0%,rgba(20,20,20,.9) 46%,rgba(20,20,20,.9) 54%,' + c2 + ' 100%)';
    sec.appendChild(h('div', { class: 'hero-backdrop', style: 'background:' + grad }));
    sec.appendChild(h('div', { class: 'hero-vignette-left' }));
    sec.appendChild(h('div', { class: 'hero-vignette-bottom' }));
    var live = m.state === 'live';
    var rec = m.rec && m.rec.id;
    var badge = function () {
      return h('div', { class: 'hero-badge' }, compact([
        live ? h('span', { class: 'live-mark', text: 'Live nu' }) : h('span', { class: 'n-mark', text: m.state === 'ended' ? 'Slut' : 'Börjar ' + NS.fmtClock(m.s) }),
        m.label || (m.team && m.team.name) || ''
      ]));
    };
    var title = function () {
      if (m.home && m.away && sides.length === 2) return h('h1', { class: 'hero-title hero-teams' }, [h('span', { class: 'team' }, [teamBall(sides[0]), h('span', { text: m.home })]), h('span', { class: 'vs', text: '–' }), h('span', { class: 'team' }, [teamBall(sides[1]), h('span', { text: m.away })])]);
      return h('h1', { class: 'hero-title', text: m.title });
    };
    var meta = function () {
      return h('div', { class: 'hero-meta' }, compact([
        h('span', { text: (m.chName || (m.ch && m.ch.n) || '') }),
        h('span', { text: NS.fmtClock(m.s) + '–' + NS.fmtClock(m.e) }),
        m.arena ? h('span', { text: m.arena }) : null,
        rec ? h('span', { class: 'live-dot', text: m.rec.recording === false ? 'Inspelad' : 'Spelas in' }) : (m.autoRec ? h('span', { class: 'live-dot', text: 'Spelas in automatiskt' }) : null),
        !rec && m.recWait ? h('span', { text: m.recWait }) : null
      ]));
    };
    var buttons = function () {
      var b = [];
      if (live || (m.state === 'ended' && rec)) {
        b.push(btn('btn-play', [svgIcon('play'), m.state === 'ended' ? 'Spela upp' : 'Titta live'], function () { self.watchMatch(m, true); }));
        if (rec && live) b.push(btn('btn-info', [svgIcon('restart'), 'Från start'], function () { NS.watchRec(m, false); }));
      } else {
        var on = NS.hasReminder(m.ch.id, m.s);
        b.push(btn('btn-play', [svgIcon(on ? 'belloff' : 'bell'), on ? 'Påminnelse på' : 'Påminn mig'], function () { NS.toggleReminder(m.ch, { s: m.s, t: m.title }); self.load(self.page); }));
      }
      b.push(btn('btn-info', [svgIcon('info'), 'Om matchen'], function () { NS.openMatch(m); }));
      return h('div', { class: 'hero-buttons' }, b);
    };
    var content = h('div', { class: 'hero-content' }, compact([badge(), title(), meta(), m.d ? h('p', { class: 'hero-desc', text: m.d }) : null, buttons()]));
    sec.appendChild(content);
    var card = h('div', { class: 'mobile-hero-card', style: 'background:' + grad });
    [badge(), title(), meta(), buttons()].forEach(function (x) { card.appendChild(x); });
    sec.appendChild(card);
    return sec;
  };

  Stream.prototype.watchMatch = function (m, edge) {
    if (m.rec && m.rec.id) { NS.watchRec(m, edge && m.rec.recording !== false); return; }
    NS.watchMatch(m, m.chans || [m.ch], m.ch.cat);
  };

  /** One row of cards, with arrows on a computer and an "all" link when the list goes on. */
  Stream.prototype.row = function (r) {
    var self = this;
    var sec = h('section', { class: 'content-row' });
    var head = h('div', { class: 'row-header' }, h('h2', { class: 'row-title', text: niceCat(r.title || '') }));
    var first = r.items[0] || {};
    var type = first.t === 'episode' ? 'series' : first.t;
    if (r.cat && r.total > r.items.length && (type === 'movie' || type === 'series' || type === 'live')) {
      head.appendChild(btn('row-more', 'Visa alla ›', function () { NS.router.push(new NS.Grid(type, r.cat, niceCat(r.title))); }));
    }
    sec.appendChild(head);
    var wrap = h('div', { class: 'row-wrapper' });
    var sc = h('div', { class: 'row-scroller' });
    r.items.forEach(function (it, i) { sc.appendChild(self.card(it, r, i)); });
    if (!NS.touch) {
      wrap.appendChild(btn('row-arrow prev', '‹', function () { sc.scrollBy({ left: -sc.clientWidth * 0.8, behavior: 'smooth' }); }, { 'aria-label': 'Föregående', tabindex: '-1', 'data-f': null }));
      wrap.appendChild(sc);
      wrap.appendChild(btn('row-arrow next', '›', function () { sc.scrollBy({ left: sc.clientWidth * 0.8, behavior: 'smooth' }); }, { 'aria-label': 'Nästa', tabindex: '-1', 'data-f': null }));
    } else wrap.appendChild(sc);
    sec.appendChild(wrap);
    return sec;
  };

  /** A card for one item; what it looks like follows the kind of row. */
  Stream.prototype.card = function (it, r, idx) {
    var self = this;
    var kind = r.kind;
    var open = function () { self.select(it, r); };
    var c;
    if (kind === 'pill') {
      c = btn('epg-pill', it.label || it.n || '', open);
      return c;
    }
    if (it.t === 'live' && it.mt) {
      var mt = it.mt, s = mt.sides || [];
      var col = function (x) { return x && x.col && x.col[0] ? x.col[0] : '#333'; };
      c = btn('ch-card match', [
        h('span', { class: 'card-tag', text: Date.now() >= mt.s && Date.now() < mt.e ? 'Live' : NS.dayLabel ? NS.dayLabel(mt.s) + ' ' + NS.fmtClock(mt.s) : NS.fmtClock(mt.s) }),
        s.length === 2 ? h('div', { class: 'sides' }, [teamBall(s[0]), teamBall(s[1])]) : h('div', { class: 'logo-box' }, h('span', { class: 'ln', text: mt.t })),
        h('div', { class: 'ch-info' }, [h('div', { class: 'ch-now', text: mt.t }), h('div', { class: 'ch-meta', text: compact([mt.ch, NS.fmtClock(mt.s) + '–' + NS.fmtClock(mt.e), mt.comp]).join(' · ') })])
      ], open, { style: '--c1:' + col(s[0]) + ';--c2:' + col(s[1]) });
      return c;
    }
    if (it.t === 'live') {
      var nc = niceCh(it.n);
      c = btn('ch-card', [
        h('span', { class: 'card-tag', text: nc.ev ? (nc.ev.at > Date.now() ? nc.ev.when : 'Live') : 'Live' }),
        h('div', { class: 'logo-box' }, it.img ? pic(it.img) : h('span', { class: 'ln', text: nc.n })),
        h('div', { class: 'ch-info' }, nc.ev ? [h('div', { class: 'ch-now', text: nc.ev.t }), h('div', { class: 'ch-meta', text: nc.n + ' · ' + nc.ev.when })]
          : [h('div', { class: 'ch-now', 'data-now': it.id, text: '' }), h('div', { class: 'ch-meta', text: (it.num ? it.num + '  ' : '') + nc.n }), h('div', { class: 'ch-prog', 'data-prog': it.id })])
      ], open, { 'data-ch': it.id, 'aria-label': nc.ev ? nc.ev.t : nc.n });
      return c;
    }
    if (kind === 'top10') {
      c = btn('top10-card', [h('div', { class: 'top10-rank', text: String(idx + 1) }), h('div', { class: 'top10-poster' }, compact([it.img ? pic(it.img) : h('span', { class: 'fb', text: it.n }), newLabel(it) ? h('span', { class: 'new-label', text: newLabel(it) }) : null]))], open, { 'aria-label': (idx + 1) + '. ' + it.n });
      return c;
    }
    var land = kind === 'continue' || kind === 'episode' || it.t === 'episode';
    var title = it.t === 'episode' ? (it.sn || it.n) : it.n;
    var art = land ? (it.bd || it.img) : (it.img || it.bd);
    var pct = progressOf(it);
    var sub = it.t === 'episode' ? NS.epCode(it) + (it.n && it.n !== it.sn ? ' ' + it.n : '') : compact([it.y ? String(it.y) : '', it.r ? '★ ' + (Math.round(it.r * 10) / 10) : '']).join(' • ');
    if (kind === 'continue' && it.dur && it.pos && !it.upnext) sub = NS.left ? NS.left(it.pos, it.dur) : sub;
    if (it.upnext) sub = 'Nästa: ' + sub;
    c = btn('media-card' + (land ? '' : ' poster') + (art ? '' : ' noimg'), compact([
      h('span', { class: 'fb', style: 'background:' + NS.fallbackBg(title), text: title }),
      art ? pic(art) : null,
      newLabel(it) && !land && kind !== 'continue' ? h('span', { class: 'new-label', text: newLabel(it) }) : null,
      it.q === '4K' ? h('span', { class: 'card-tag q', text: '4K' }) : null,
      h('div', { class: 'card-overlay' }, compact([
        h('div', { class: 'card-title', text: title }),
        sub ? h('div', { class: 'card-sub', text: sub }) : null,
        pct ? progressEl(pct) : null
      ]))
    ]), open, { 'aria-label': title });
    if (it.t === 'ext' && it.svc && NS.svcChips) c.appendChild(NS.svcChips(it.svc.slice(0, 2), 'on-card'));
    return c;
  };

  /** What is on now on each channel card (the guide's now/next arrives a little later). */
  Stream.prototype.paintLive = function () {
    var now = Date.now();
    var ids = [];
    var nodes = this.el.querySelectorAll('[data-now]');
    for (var i = 0; i < nodes.length; i++) {
      var id = nodes[i].getAttribute('data-now');
      var p = NS.epgFor(id);
      if (!p) { ids.push(id); continue; }
      var cur = p.now;
      nodes[i].textContent = cur ? cur.t : '';
      var next = nodes[i].parentNode.querySelector('[data-next]');
      if (next) next.textContent = p.next ? 'Sedan ' + NS.fmtClock(p.next.s) + ' • ' + p.next.t : '';
      var bar = nodes[i].parentNode.querySelector('[data-prog]');
      if (bar) {
        bar.innerHTML = '';
        if (cur && cur.e > cur.s) bar.appendChild(progressEl(Math.max(0, Math.min(100, (now - cur.s) / (cur.e - cur.s) * 100))));
      }
      var time = nodes[i].parentNode.querySelector('[data-time]');
      if (time) time.textContent = cur ? NS.fmtClock(cur.s) + '–' + NS.fmtClock(cur.e) : '';
    }
    if (ids.length) NS.needEpg(ids);
  };

  /** One channel in a list: logo, name, what is on now and next (an event channel: the event and when). */
  Stream.prototype.chRow = function (ch, onClick) {
    var nc = niceCh(ch.n);
    var name = (ch.num ? ch.num + '  ' : '') + nc.n;
    var logo = h('div', { class: 'channel-logo' }, ch.img ? pic(ch.img) : h('span', { text: nc.n }));
    var info = nc.ev
      ? [h('div', { class: 'epg-channel-line' }, [h('span', { text: name }), h('span', { class: 'live-dot' + (nc.ev.at > Date.now() ? ' soon' : ''), text: nc.ev.at > Date.now() ? nc.ev.when : 'Live' })]),
        h('div', { class: 'epg-program', text: nc.ev.t }), h('div', { class: 'epg-next', text: nc.ev.when })]
      : [h('div', { class: 'epg-channel-line' }, [h('span', { text: name }), h('span', { class: 'live-dot', 'data-time': '', text: 'Live' })]),
        h('div', { class: 'epg-program', 'data-now': ch.id, text: '' }), h('div', { class: 'epg-next', 'data-next': '', text: '' }), h('div', { 'data-prog': ch.id })];
    var b = btn('epg-card', [logo, h('div', { class: 'epg-info' }, info)], onClick, { 'aria-label': nc.ev ? nc.ev.t : nc.n });
    b._item = ch;
    return b;
  };

  /* ---------------------------------------------------------------- live TV */
  Stream.prototype.renderLive = function (res) {
    var self = this;
    this.view.innerHTML = '';
    // the server sends the channels of the first categories only: the others have a total, and are fetched when chosen
    var rows = (res.rows || []).filter(function (r) { return r.items && (r.items.length || (r.cat && r.total)); });
    var matchRow = rows.filter(function (r) { return r.id === 'matches'; })[0];
    var cats = rows.filter(function (r) { return r.id !== 'matches'; });
    var key = NS.pkey('ns2LiveCat');
    var want = this.liveCat || NS.store.get(key, '');
    var cur = cats.filter(function (r) { return r.id === want; })[0] || cats[0];
    this.liveCat = cur ? cur.id : '';
    this.paintNav('live');
    var sec = h('section', { class: 'epg-section' });
    var pills = h('div', { class: 'epg-pills' });
    var goCat = function (id) { self.liveCat = id; NS.store.set(key, id); self.renderLive(res); var a = self.view.querySelector('.epg-pill.active'); if (a) { try { a.scrollIntoView({ inline: 'center', block: 'nearest' }); } catch (e) { /* old browser */ } if (self.tv || self._keys) self.focusEl(a, true); } };
    // hundreds of categories: all of them in one list as well
    // (beside the scrolling row, never over it: the remote walks through the row)
    var bar = h('div', { class: 'epg-bar' });
    if (cats.length > 4) bar.appendChild(btn('epg-pill all', ['Alla kategorier', h('span', { class: 'chev', text: ' ▾' })], function () { self.pickCat('live', cats.map(function (r) { return { id: r.id, label: r.title }; }), goCat, cur && cur.id); }));
    cats.forEach(function (r) {
      var b = btn('epg-pill' + (r === cur ? ' active' : ''), niceCat(r.title), function () { goCat(r.id); });
      pills.appendChild(b);
    });
    sec.appendChild(h('div', { class: 'epg-header' }, [
      h('div', {}, [h('h1', { text: 'Live-tv' }), h('p', { text: 'Kanalerna och vad som går nu' })]),
      h('div', { style: 'display:flex;gap:10px;align-items:center;flex-wrap:wrap' }, [btn('btn-info', [svgIcon('guide'), 'Tv-guide'], function () { NS.router.push(new NS.Guide({ cat: cur && cur.cat })); })])
    ]));
    bar.appendChild(pills);
    sec.appendChild(bar);
    if (matchRow) { var mr = this.row(matchRow); mr.className += ' in-sec'; sec.appendChild(mr); }
    var grid = h('div', { class: 'epg-grid', style: 'margin-top:18px' });
    var items = cur ? cur.items : [];
    var all = cur && cur.total > items.length;
    if (cur && !items.length) {
      grid.appendChild(h('div', { class: 'spinner' }));
      NS.api.list('live', cur.cat, 0, 40).then(function (r) {
        cur.items = r.items || [];
        if (!cur.items.length) cur.total = 0;
        if (self.liveCat !== cur.id || !grid.isConnected) return;
        var a = document.activeElement, back = a && a.classList && a.classList.contains('epg-pill');
        var x = pills.scrollLeft;
        self.renderLive(res);
        var np = self.view.querySelector('.epg-pills'); if (np) np.scrollLeft = x;
        var act = self.view.querySelector('.epg-pill.active'); if (back && act && (self.tv || self._keys)) self.focusEl(act, true);
      }).catch(function () { grid.innerHTML = ''; grid.appendChild(btn('btn-info', 'Försök igen', function () { self.renderLive(res); })); });
    }
    items.forEach(function (ch) { grid.appendChild(self.chRow(ch, function () { NS.playItem(ch, { list: items, cat: cur.cat || null }); })); });
    sec.appendChild(grid);
    if (all) sec.appendChild(h('div', { style: 'margin-top:18px' }, btn('btn-info', 'Alla ' + cur.total + ' kanaler ›', function () { NS.router.push(new NS.Grid('live', cur.cat, niceCat(cur.title))); })));
    if (!cats.length) sec.appendChild(h('p', { class: 'empty', text: 'Leverantören har inga kanaler, eller så är kategorierna dolda i inställningarna.' }));
    this.view.appendChild(sec);
    this.paintLive();
  };

  /* ---------------------------------------------------------------- Min lista */
  Stream.prototype.renderMyList = function (res) {
    var self = this;
    this.view.innerHTML = '';
    this.paintNav('mylist');
    var sec = h('section', { class: 'epg-section' });
    sec.appendChild(h('div', { class: 'epg-header' }, h('div', {}, [h('h1', { text: 'Min lista' }), h('p', { text: 'Filmer, serier och kanaler du har sparat' })])));
    var rows = (res.rows || []).filter(function (r) { return r.items && r.items.length; });
    if (!rows.length) sec.appendChild(h('p', { class: 'empty', text: 'Din lista är tom. Välj en film eller serie och tryck på Min lista, så hamnar den här.' }));
    rows.forEach(function (r) {
      if (rows.length > 1) sec.appendChild(h('h2', { class: 'sec-title', text: r.title }));
      var live = r.items[0] && r.items[0].t === 'live';
      var g = h('div', { class: 'epg-grid' + (live ? '' : ' posters') });
      r.items.forEach(function (it, i) { g.appendChild(self.card(it, { kind: live ? 'live' : 'poster', id: r.id, items: r.items }, i)); });
      sec.appendChild(g);
    });
    this.view.appendChild(sec);
    this.paintLive();
  };

  /* ---------------------------------------------------------------- search */
  Stream.prototype.search = function (q) {
    var self = this;
    q = String(q || '').trim();
    if (this.page !== 'search') { this.fromPage = this.page; this.page = 'search'; this.markTab('search'); }
    if (q.length < 2) { this.renderSearch(null, q); return; }
    var tok = this._stok = {};
    NS.api.search(q).then(function (r) { if (tok === self._stok) self.renderSearch(r, q); }).catch(function () { self.renderSearch({}, q); });
  };
  Stream.prototype.renderSearch = function (r, q) {
    var self = this;
    this.view.innerHTML = '';
    this.paintNav('search');
    var sec = h('section', { class: 'epg-section', style: 'padding-top:12px' });
    if (phone()) {
      // the phone has no search box in the header: one at the top of the page
      var inp = h('input', { type: 'search', class: 'm-search', placeholder: 'Sök filmer, serier, kanaler', value: q || '', 'data-f': '', style: 'width:100%;padding:12px 14px;border-radius:8px;border:1px solid var(--line);background:#222;color:#fff;font:inherit;font-size:16px;margin-bottom:16px;user-select:text' });
      inp.addEventListener('input', NS.debounce(function () { self.searchInput.value = inp.value; self.search(inp.value); }, 300));
      sec.appendChild(inp);
      if (!r) setTimeout(function () { try { inp.focus(); } catch (e) { /* ignore */ } }, 50);
    }
    if (!r) {
      sec.appendChild(h('p', { class: 'empty', text: q ? 'Skriv minst två bokstäver.' : 'Sök efter titlar, kanaler och skådespelare.' }));
      this.view.appendChild(sec);
      return;
    }
    sec.appendChild(h('h2', { style: 'font-size:20px;margin:0 0 6px', text: 'Sökresultat för "' + q + '"' }));
    var any = false;
    var groups = [['live', 'Kanaler'], ['series', 'Serier'], ['movie', 'Filmer'], ['episode', 'Avsnitt'], ['ext', 'På dina tjänster']];
    groups.forEach(function (g) {
      var list = r[g[0]] || [];
      if (!list.length) return;
      any = true;
      sec.appendChild(h('h3', { class: 'sec-title', text: g[1] }));
      var live = g[0] === 'live';
      var grid = h('div', { class: 'epg-grid' + (live ? '' : ' posters') });
      list.slice(0, 40).forEach(function (it, i) {
        if (live) {
          grid.appendChild(self.chRow(it, function () { NS.playItem(it, { list: list, cat: null }); }));
        } else grid.appendChild(self.card(it, { kind: g[0] === 'episode' ? 'episode' : 'poster', id: 'search', items: list }, i));
      });
      sec.appendChild(grid);
    });
    if (!any) sec.appendChild(h('p', { class: 'empty', text: 'Inga träffar.' }));
    this.view.appendChild(sec);
    this.paintLive();
  };

  /* ---------------------------------------------------------------- choosing something */
  Stream.prototype.select = function (it, r) {
    r = r || {};
    if (it.t === 'cat') { NS.router.push(new NS.Grid(it.type, it.id, it.label)); return; }
    if (it.mt) { NS.openMatchCard(it); return; }
    if (it.t === 'live') { NS.playItem(it, { list: r.items || [it], cat: r.cat || null }); return; }
    if (it.t === 'ext') { NS.router.push(new NS.ExtDetail(it)); return; }
    if (r.id === 'cw') { NS.playItem(it, { start: it.upnext ? 0 : it.pos || 0 }); return; }
    if (it.t === 'episode') { NS.playItem(it, { start: NS.resumePos(it) }); return; }
    this.openDetail(it);
  };
  /** The play button: a film from where you were, a series at the episode to watch next. */
  Stream.prototype.play = function (it) {
    var self = this;
    if (it.t === 'movie') { NS.playItem(it, { start: NS.resumePos(it) }); return; }
    if (it.t === 'series') {
      NS.infoFor(it).then(function (info) {
        var ep = self.nextEpisode(info);
        if (ep) NS.playItem(Object.assign({}, ep, { sn: info.n, bd: info.bd }), { start: NS.resumePos(ep) });
        else self.openDetail(it);
      }).catch(function () { self.openDetail(it); });
      return;
    }
    this.select(it, {});
  };
  /** The episode to go on with: one half watched, else the one after the last seen, else the first. */
  Stream.prototype.nextEpisode = function (info) {
    var eps = [];
    (info.seasons || []).forEach(function (s) { eps = eps.concat(s.eps || []); });
    if (!eps.length) return null;
    var last = -1;
    for (var i = 0; i < eps.length; i++) {
      var pr = NS.state.progress[eps[i].k];
      if (pr && pr.pos > 0 && !NS.isDone(pr.pos, pr.dur, 'episode')) return eps[i];
      if ((pr && NS.isDone(pr.pos, pr.dur, 'episode')) || NS.isSeen(eps[i].k)) last = i;
    }
    return eps[last + 1] || eps[0];
  };

  /* ---------------------------------------------------------------- details window */
  Stream.prototype.openDetail = function (it) {
    var self = this;
    this._back = document.activeElement;
    this.modal.innerHTML = '';
    this.modal.scrollTop = 0;
    this.modalBg.classList.add('open');
    this.modalItem = it;
    if (NS.preview && NS.preview.stop) NS.preview.stop(); // the page behind: quiet, and off the provider's connection
    this.artEl = h('div', { class: 'mh-art' });
    this.heroEl = h('div', { class: 'modal-hero' }, this.artEl); // stays through every repaint: the trailer in it goes on
    this.modal.appendChild(this.heroEl);
    this.paintDetail(it, null);
    NS.trailer.start(it, this.artEl);
    var warm = function (d) {
      var v = d.t === 'movie' ? NS.bestVersion(d.versions) : null;
      var e = d.t === 'movie' ? Object.assign({}, d, v && v.id !== d.id ? { vid: v.id, ext: v.ext || d.ext } : {}) : self.nextEpisode(d);
      if (e) NS.warm(d.t === 'movie' ? e : Object.assign({}, e, { t: 'episode' }), NS.resumePos(e));
    };
    NS.infoFor(it).then(function (info) { if (self.modalItem === it) { self.paintDetail(it, info); warm(Object.assign({}, it, info)); } }).catch(function () { /* keep what the list had */ });
  };
  Stream.prototype.paintDetail = function (it, info) {
    var self = this;
    var d = info ? Object.assign({}, it, info) : it;
    var keepScroll = this.modal.scrollTop;
    var hero = this.heroEl;
    Array.prototype.slice.call(this.modal.children).forEach(function (x) { if (x !== hero) x.remove(); });
    this.modal.insertBefore(btn('modal-close', '×', function () { self.closeModal(); }, { 'aria-label': 'Stäng' }), hero);
    var art = d.bd || d.img || '';
    var inList = NS.inList(d.k);
    var pct = progressOf(d);
    var heroBtns = [
      btn('btn-play', [svgIcon('play'), d.t === 'series' ? 'Spela' : pct ? 'Fortsätt' : 'Spela'], function () { self.closeModal(true); self.play(d); }),
      btn('btn-info', [svgIcon(inList ? 'check' : 'plus'), inList ? 'I min lista' : 'Min lista'], function () { NS.toggleList(d).then(function () { self.paintDetail(it, info); }); })
    ];
    if (pct && d.t === 'movie') heroBtns.splice(1, 0, btn('btn-info', [svgIcon('restart'), 'Från början'], function () { self.closeModal(true); NS.playItem(d, { start: 0 }); }));
    // everything else the classic page has (versions, download, trailer, actors, rating): one step away
    heroBtns.push(btn('btn-info', [svgIcon('more'), 'Mer'], function () { self.closeModal(); NS.router.push(new NS.Detail(it)); }));
    if (art) this.artEl.style.backgroundImage = 'url("' + String(art).replace(/"/g, '%22') + '")';
    var old = hero.querySelector('.modal-hero-content');
    if (old) old.remove();
    hero.appendChild(h('div', { class: 'modal-hero-content' }, [h('h2', { text: d.n }), h('div', { class: 'hero-buttons' }, heroBtns)]));
    var body = h('div', { class: 'modal-body' });
    var facts = compact([
      d.g ? h('div', {}, [h('b', { text: 'Genre: ' }), d.g]) : null,
      d.cast ? h('div', {}, [h('b', { text: 'Skådespelare: ' }), String(d.cast).split(',').slice(0, 5).join(', ')]) : null,
      d.dir ? h('div', {}, [h('b', { text: 'Regi: ' }), d.dir]) : null,
      d.catName ? h('div', {}, [h('b', { text: 'Kategori: ' }), d.catName]) : null
    ]);
    body.appendChild(h('div', { class: 'modal-grid' }, [
      h('div', {}, [
        h('div', { class: 'hero-meta' }, compact([ratingEl(d), yearOf(d) ? h('span', { text: yearOf(d) }) : null, d.age ? h('span', { class: 'age-badge', text: d.age }) : null, d.dur ? h('span', { text: durText(d.dur) }) : null, d.seasons ? h('span', { text: d.seasons.length + (d.seasons.length === 1 ? ' säsong' : ' säsonger') }) : null, d.q ? h('span', { class: 'age-badge', text: d.q }) : null])),
        h('p', { text: d.p || (info ? 'Ingen beskrivning.' : 'Laddar…') }),
        pct && d.t === 'movie' ? h('div', { style: 'max-width:320px;margin-top:12px' }, progressEl(pct)) : null
      ].filter(Boolean)),
      h('div', { class: 'modal-facts' }, facts)
    ]));
    if (d.seasons && d.seasons.length) body.appendChild(this.episodes(d));
    this.modal.appendChild(body);
    NS.trailer.tvButton();
    this.modal.scrollTop = keepScroll;
    if (this.tv || this._keys) {
      var f = this.modal.querySelector('.btn-play');
      if (f && (!this._focus || !this.modal.contains(this._focus))) this.focusEl(f, true);
    }
  };
  Stream.prototype.episodes = function (d) {
    var self = this;
    var box = h('div', { class: 'episodes-list' });
    var seasons = d.seasons;
    var next = this.nextEpisode(d);
    var si = this.seasonIdx;
    if (si === undefined || this.seasonFor !== d.k) {
      si = 0;
      if (next) seasons.forEach(function (s, i) { if ((s.eps || []).indexOf(next) >= 0) si = i; });
    }
    this.seasonFor = d.k; this.seasonIdx = si;
    var head = h('div', { class: 'episodes-head' }, h('h3', { text: 'Avsnitt' }));
    if (seasons.length > 1) {
      var pills = h('div', { class: 'epg-pills' });
      seasons.forEach(function (s, i) { pills.appendChild(btn('epg-pill' + (i === si ? ' active' : ''), s.name || 'Säsong ' + s.n, function () { self.seasonIdx = i; var old = box; var nb = self.episodes(d); old.parentNode.replaceChild(nb, old); var a = nb.querySelector('.epg-pill.active'); if (a && (self.tv || self._keys)) self.focusEl(a, true); })); });
      head.appendChild(pills);
    }
    box.appendChild(head);
    (seasons[si].eps || []).forEach(function (ep) {
      var pr = NS.state.progress[ep.k];
      var pct = pr && pr.dur ? pr.pos / pr.dur * 100 : 0;
      var seen = NS.isSeen(ep.k) || (pr && NS.isDone(pr.pos, pr.dur, 'episode'));
      var thumb = h('div', { class: 'ep-thumb' }, compact([ep.img ? pic(ep.img) : null, pct ? progressEl(pct) : null]));
      box.appendChild(btn('episode-item', [
        h('div', { class: 'ep-num', text: seen ? '✓' : String(ep.ep || '') }),
        thumb,
        h('div', { class: 'ep-text' }, [h('div', { class: 'ep-line' }, [h('span', { text: ep.n || ('Avsnitt ' + ep.ep) }), h('span', { text: ep.dur ? durText(ep.dur) : '' })]), ep.p ? h('p', { text: ep.p }) : null].filter(Boolean))
      ], function () { self.closeModal(true); NS.playItem(Object.assign({}, ep, { sn: d.n, bd: d.bd }), { start: NS.resumePos(ep) }); }));
    });
    return box;
  };
  Stream.prototype.closeModal = function (played) {
    if (!this.modalBg.classList.contains('open')) return false;
    NS.trailer.stop();
    NS.cool(played);
    this.heroEl = null;
    this.modalBg.classList.remove('open');
    this.modal.innerHTML = '';
    this.modalItem = null;
    this.seasonIdx = undefined;
    if (this._back && this.el.contains(this._back) && (this.tv || this._keys)) this.focusEl(this._back, true);
    return true;
  };

  /* ---------------------------------------------------------------- AirPlay / Cast */
  /**
   * AirPlay starts from the player: Safari hands the stream itself to the Apple TV (the player's own AirPlay button
   * switches to the stream form the TV can take). Here: when a player is open its picker; otherwise say how.
   */
  Stream.prototype.airplay = function () {
    var self = this;
    var pl = null;
    for (var i = NS.router.stack.length - 1; i >= 0; i--) if (NS.router.stack[i] instanceof NS.Player) { pl = NS.router.stack[i]; break; }
    if (pl && pl.airplay) { pl.airplay(); return; }
    var v = document.createElement('video');
    var hasAir = !!(v.webkitShowPlaybackTargetPicker || window.WebKitPlaybackTargetAvailabilityEvent);
    var cast = !!(window.chrome && window.chrome.cast && window.cast && window.cast.framework);
    var cw = null;
    var rows = (this.res && this.res.rows) || [];
    rows.forEach(function (r) { if (r.id === 'cw' && r.items.length && !cw) cw = r.items[0]; });
    var box = h('div', { class: 'airplay-modal', role: 'dialog', 'aria-modal': 'true' });
    var bg = h('div', { class: 'modal-backdrop open', style: 'z-index:600' }, box);
    var close = function () { bg.remove(); self._air = null; if (self._back && (self.tv || self._keys)) self.focusEl(self._back, true); };
    this._back = document.activeElement;
    this._air = { close: close, el: bg };
    bg.addEventListener('click', function (e) { if (e.target === bg) close(); });
    box.appendChild(h('div', { style: 'display:flex;justify-content:space-between;align-items:center' }, [h('h3', { text: hasAir ? 'AirPlay' : cast ? 'Casta' : 'Spela på en annan skärm' }), btn('modal-close', '×', close, { style: 'position:static' })]));
    if (hasAir) {
      box.appendChild(h('p', { text: 'Starta det du vill se och tryck på AirPlay-knappen i spelaren. Norrsken skickar då strömmen direkt till din Apple TV eller AirPlay-tv, så bilden kommer i full kvalitet.' }));
    } else if (cast) {
      box.appendChild(h('p', { text: 'Starta det du vill se och välj din Chromecast i spelaren.' }));
    } else {
      box.appendChild(h('p', { text: 'Den här webbläsaren har inte AirPlay. Använd Safari på iPhone, iPad eller Mac – eller öppna Norrsken direkt på tv:n.' }));
    }
    var b = [];
    if (cw && hasAir) b.push(btn('btn-play', [svgIcon('play'), 'Fortsätt: ' + (cw.t === 'episode' ? cw.sn || cw.n : cw.n)], function () { close(); self.select(cw, { id: 'cw' }); }));
    b.push(btn('btn-info', 'Stäng', close));
    box.appendChild(h('div', { class: 'row-btns' }, b));
    this.el.appendChild(bg);
    if (this.tv || this._keys) this.focusEl(box.querySelector('.row-btns [data-f]'), true);
  };

  /* ---------------------------------------------------------------- profile */
  Stream.prototype.profileMenu = function () {
    var self = this;
    var kids = !!(NS.profile && NS.profile.kids);
    var items = [
      { label: 'Byt profil', icon: 'user', value: 'profiles' },
      { label: 'Välj profilbild', icon: 'smile', value: 'avatar' },
      kids ? null : { label: 'Favoritlag', icon: 'star', value: 'team' },
      { label: 'Tv-guide', icon: 'guide', value: 'guide' },
      NS.openDownloads ? { label: 'Nedladdningar', icon: 'download', value: 'downloads' } : null,
      kids ? null : { label: NS.touch ? 'Min sida och inställningar' : 'Inställningar', icon: 'settings', value: 'settings' },
      { label: 'Klassisk design', icon: 'refresh', value: 'classic' }
    ].filter(Boolean);
    NS.menu((NS.profile && NS.profile.name) || 'Profil', items).then(function (v) {
      if (v === 'profiles') NS.router.push(new NS.Profiles(NS.status.profiles, true));
      else if (v === 'avatar') NS.pickAvatar(NS.profile);
      else if (v === 'guide') NS.router.push(new NS.Guide());
      else if (v === 'downloads') NS.openDownloads();
      else if (v === 'settings') NS.router.push(NS.touch && NS.MMe ? new NS.MMe() : new NS.Settings());
      else if (v === 'team') NS.pickTeam().then(function (ch) { if (ch) { NS.state.dirty = true; self.load(self.page); } });
      else if (v === 'classic') { NS.store.set('ui', 'classic'); location.reload(); }
    }).catch(function () {});
  };

  /* ---------------------------------------------------------------- remote control / keyboard */
  Stream.prototype.layer = function () {
    if (this._air) return this._air.el;
    if (this.modalBg.classList.contains('open')) return this.modal;
    return this.el;
  };
  Stream.prototype.focusables = function () {
    var root = this.layer();
    var all = root.querySelectorAll('[data-f]');
    var out = [];
    for (var i = 0; i < all.length; i++) {
      var e = all[i];
      if (e.getAttribute('tabindex') === '-1') continue;
      if (root === this.el && this.modalBg.contains(e)) continue;
      if (!e.offsetWidth && !e.offsetHeight) continue; // hidden (another device's menu)
      out.push(e);
    }
    return out;
  };
  Stream.prototype.focusEl = function (e, quiet) {
    if (!e) return;
    if (this._focus && this._focus !== e) this._focus.classList.remove('kf');
    this._focus = e;
    try { e.focus({ preventScroll: true }); } catch (x) { try { e.focus(); } catch (y) { /* ignore */ } }
    if (!this.tv) e.classList.add('kf');
    this.reveal(e, quiet);
  };
  /** Bring the focused card into view: along its row, and the row a third of the way down the screen. */
  Stream.prototype.reveal = function (e) {
    if (this.side.contains(e)) return;
    // The TV layout is zoomed. Newer browsers measure in pixels on the screen, older ones (the Philips TV) inside the
    // zoom, while scrolling always counts inside it: k turns a measured distance into a scrolled one on both.
    var k = this.main.offsetWidth ? this.main.getBoundingClientRect().width / this.main.offsetWidth : 1;
    if (!(k > 0.2)) k = 1;
    var cl = e.closest ? e.closest('.cat-list') : null;
    if (cl) { // the list of categories: the chosen one always in the middle, clear of the cross at the bottom
      var c = cl.getBoundingClientRect(), q = e.getBoundingClientRect();
      cl.scrollTop += ((q.top + q.height / 2) - (c.top + c.height * 0.42)) / k;
      return;
    }
    var sc = e.closest ? e.closest('.row-scroller, .epg-pills') : null;
    var er = e.getBoundingClientRect();
    if (sc) {
      var s = sc.getBoundingClientRect(), pad = s.width * 0.04 + 8 * k;
      if (er.left < s.left + pad) sc.scrollLeft -= (s.left + pad - er.left) / k;
      else if (er.right > s.right - pad) sc.scrollLeft += (er.right - (s.right - pad)) / k;
    }
    var box = this.modalBg.contains(e) ? this.modal : this.main;
    if (box === this.main && e.closest && e.closest('.hero')) { this.main.scrollTop = 0; return; }
    if (box === this.main && this.header.contains(e)) return;
    var br = box.getBoundingClientRect();
    var H = br.height / k, top = (er.top - br.top) / k, bottom = (er.bottom - br.top) / k;
    if (box !== this.main) { if (top < 70 || bottom > H - 20) box.scrollTop += top - 60; return; }
    // under the header (it lies over the list), with the row's own title in view
    var row = e.closest ? e.closest('.content-row') : null;
    var head = row ? (row.getBoundingClientRect().top - br.top) / k : top - 16;
    var min = this.header.offsetHeight + 6;
    if (head >= min && bottom <= H - 20) return;
    box.scrollTop += Math.max(Math.min(top - H * 0.3, head - min), bottom - (H - 20));
  };

  /** The nearest focusable in the direction pressed. */
  Stream.prototype.move = function (dir) {
    var list = this.focusables();
    var cur = this._focus && list.indexOf(this._focus) >= 0 ? this._focus : null;
    if (!cur) { // nothing chosen yet: the page itself first, not the menus around it
      var view = this.view;
      var f0 = list.filter(function (e) { return view.contains(e); })[0] || list.filter(function (e) { return !e.closest('.tv-sidebar'); })[0] || list[0];
      this.focusEl(f0); return true;
    }
    var a = cur.getBoundingClientRect();
    var ax = a.left + a.width / 2, ay = a.top + a.height / 2;
    var best = null, bestD = Infinity;
    var inSide = this.side.contains(cur);
    // up from a row: the row above first, though it is scrolled out of sight and the header (always on the screen) is
    // nearer; the header only from the top row
    var noHead = dir === 'up' && this.view.contains(cur) ? this.header : null, headBest = null, headD = Infinity;
    for (var i = 0; i < list.length; i++) {
      var e = list[i];
      if (e === cur) continue;
      var b = e.getBoundingClientRect();
      var bx = b.left + b.width / 2, by = b.top + b.height / 2;
      var dx = bx - ax, dy = by - ay;
      var main, cross;
      if (dir === 'left') { if (b.right > a.left + 4 && !(dx < -4)) continue; main = -dx; cross = Math.abs(dy); if (b.bottom < a.top || b.top > a.bottom) cross += 2000; }
      else if (dir === 'right') { if (b.left < a.right - 4 && !(dx > 4)) continue; main = dx; cross = Math.abs(dy); if (b.bottom < a.top || b.top > a.bottom) cross += 2000; }
      else if (dir === 'up') { if (b.bottom > a.top + 4 && !(dy < -4)) continue; main = -dy; cross = Math.abs(dx); }
      else { if (b.top < a.bottom - 4 && !(dy > 4)) continue; main = dy; cross = Math.abs(dx); }
      if (main <= 0) continue;
      // inside the side menu only up and down move; out of it, right goes to the page
      if (inSide && (dir === 'up' || dir === 'down') && !this.side.contains(e)) continue;
      if (!inSide && this.side.contains(e) && dir !== 'left') continue;
      // up/down: the next row first (its nearest card), not something far to the side in a row further away
      var d = (dir === 'up' || dir === 'down') ? main * 1 + cross * 0.35 : main + cross * 2;
      if (noHead && noHead.contains(e)) { if (d < headD) { headD = d; headBest = e; } continue; }
      if (d < bestD) { bestD = d; best = e; }
    }
    if (!best) best = headBest;
    if (best && !inSide && this.side.contains(best)) best = this.side.querySelector('.tv-nav-item.active') || best;
    if (best) {
      // down/up into a row: the card that is in view at the left, as the TV apps do
      if ((dir === 'up' || dir === 'down') && best.closest && best.closest('.row-scroller') && (!cur.closest || best.closest('.row-scroller') !== cur.closest('.row-scroller'))) {
        var row = best.closest('.row-scroller');
        var kids = row.querySelectorAll('[data-f]');
        var rr = row.getBoundingClientRect();
        var pick = null, pd = Infinity;
        for (var k = 0; k < kids.length; k++) { var kb = kids[k].getBoundingClientRect(); if (kb.right < rr.left || kb.left > rr.right) continue; var dd = Math.abs(kb.left + kb.width / 2 - ax); if (dd < pd) { pd = dd; pick = kids[k]; } }
        if (pick) best = pick;
      }
      this.focusEl(best);
      return true;
    }
    if (dir === 'left' && this.tv && !inSide && !this._air && !this.modalBg.classList.contains('open')) {
      var act = this.side.querySelector('.tv-nav-item.active') || this.side.querySelector('[data-f]');
      this.focusEl(act);
      return true;
    }
    return false;
  };

  Stream.prototype.onKey = function (a, e) {
    var arrows = a === 'up' || a === 'down' || a === 'left' || a === 'right';
    if (arrows) {
      // the remote's arrows on a big screen with no mouse: the TV layout
      this._keys = true;
      if (!this.tv && !mouseSeen && !NS.touch && window.innerWidth >= 960 && !finePointer) this.setTv(true);
      this.move(a);
      return;
    }
    if (a === 'ok') {
      this._keys = true;
      var f = this._focus && this.layer().contains(this._focus) ? this._focus : null;
      if (f) { if (f.tagName === 'INPUT') f.focus(); else f.click(); } else this.move('down');
      return;
    }
    if (a === 'back') {
      if (this._air) { this._air.close(); return; }
      if (this.closeModal()) return;
      if (this.searchBox.classList.contains('open') && this.searchInput.value) { this.searchInput.value = ''; this.toggleSearch(false); this.load('home'); return; }
      if (this.tv && this._focus && !this.side.contains(this._focus)) { this.focusEl(this.side.querySelector('.tv-nav-item.active') || this.side.querySelector('[data-f]')); return; }
      if (this.page !== 'home') { this.load('home'); return; }
      if (NS.exitApp) NS.exitApp();
      return;
    }
    var cur = this._focus;
    var it = cur && cur._item;
    if ((a === 'play' || a === 'playpause') && it) { this.play(it); return; }
    if ((a === 'red' || a === 'info') && it && NS.cardMenu) {
      var self = this;
      NS.cardMenu(it, cur._rowId || '').then(function (changed) { if (changed) { NS.state.dirty = false; NS.loadState().then(function () { self.load(self.page); }); } });
      return;
    }
    if (a === 'green' || a === 'guide') { NS.router.push(new NS.Guide()); return; }
    if (a === 'chup' || a === 'chdn') { this.main.scrollTop += (a === 'chdn' ? 1 : -1) * this.main.clientHeight * 0.8; return; }
    if (a && a.indexOf('char:') === 0 && !this.tv) { this.toggleSearch(true); this.searchInput.value += a.slice(5); this.search(this.searchInput.value); }
  };

  /* ---------------------------------------------------------------- life cycle */
  Stream.prototype.activate = function (first) {
    var self = this;
    this._clk = NS.clock(this.clockEl);
    clearInterval(this._live);
    this._live = setInterval(function () { if (NS.router.top() === self) self.paintLive(); }, 30000);
    // the match starts, ends, or another comes up: a new billboard (when nobody is in a details window)
    clearInterval(this._sportT);
    this._sportT = setInterval(function () {
      if (NS.router.top() !== self || self.page !== 'home' || self.modalItem) return;
      NS.api.get('api/sport').then(function (r) {
        if (NS.sportKey(r.match) === self.sportKey || NS.router.top() !== self || self.modalItem) return;
        var y = self.main.scrollTop;
        self.load(self.page).then(function () { self.main.scrollTop = y; });
      }).catch(function () {});
    }, 60000);
    if (!first && NS.state.dirty) {
      // something was watched or saved: the lists (continue watching, Min lista) again, at the same place
      NS.state.dirty = false;
      var y = this.main.scrollTop;
      var had = this._focus;
      var label = had && had.getAttribute('aria-label');
      NS.loadState().then(function () {
        if (self.page === 'search') { self.search(self.searchInput.value); return; }
        self.load(self.page).then(function () {
          self.main.scrollTop = y;
          if (label && (self.tv || self._keys)) { var same = self.view.querySelector('[aria-label="' + label.replace(/"/g, '\\"') + '"]'); if (same) self.focusEl(same, true); }
        });
      });
    } else if (!first) {
      this.paintLive();
      this.heroTrailer();
      if (this._focus && (this.tv || this._keys)) this.focusEl(this._focus, true);
    }
  };
  Stream.prototype.deactivate = function () { clearTimeout(this._heroT); NS.trailer.stop(); clearInterval(this._clk); clearInterval(this._live); clearInterval(this._sportT); };
  Stream.prototype.destroy = function () {
    this.deactivate();
    document.removeEventListener('nsk-epg', this._epg);
    window.removeEventListener('resize', this._resize);
  };

  // remember the item and row on each card (for the play key and the options menu)
  var origCard = Stream.prototype.card;
  Stream.prototype.card = function (it, r, idx) { var c = origCard.call(this, it, r, idx); c._item = it; c._rowId = r && r.id; return c; };

  NS.Stream = Stream;
  NS.ClassicBrowse = ClassicBrowse;
  NS.Browse = Stream;
  // the phone's "open the live list" (from a menu or a match): this screen's live tab
  NS.mOpenLive = function (cat) {
    if (cat) NS.store.set(NS.pkey('ns2LiveCat'), 'live:' + cat);
    while (NS.router.stack.length > 1) { var s = NS.router.stack.pop(); if (s.destroy) s.destroy(); s.el.remove(); }
    var b = NS.router.stack[0];
    if (b) { b.el.classList.remove('hidden'); if (b.load) b.load('live'); if (b.activate) b.activate(false); }
  };
})();
