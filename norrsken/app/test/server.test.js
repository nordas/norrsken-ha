'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const mock = require('./mock-provider').create({ mediaDir: path.join(__dirname, 'media') });
let base = '';
let app;
let prov = '';

const get = async (p, opts) => { const r = await fetch(base + p, opts); return { status: r.status, headers: r.headers, json: r.headers.get('content-type')?.includes('json') ? await r.json() : null, r }; };
const post = (p, body) => get(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const sleep = (ms) => new Promise(ok => setTimeout(ok, ms));
async function until(fn, ms = 15000) {
  const t0 = Date.now();
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('timeout waiting'); await sleep(100); }
}

before(async () => {
  prov = await mock.listen();
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'nsk-'));
  process.env.PORT = '0';
  process.env.NSK_SETUP_OPEN = '1'; // the setup PIN has its own test (pin.test.js)
  app = require('../server');
  await new Promise(ok => app.server.listen(0, '127.0.0.1', ok));
  base = 'http://127.0.0.1:' + app.server.address().port;
});

after(async () => { if (app.server.closeAllConnections) app.server.closeAllConnections(); app.server.close(); await mock.close(); });

test('unconfigured status', async () => {
  const { json } = await get('/api/status');
  assert.equal(json.configured, false);
  assert.equal(json.ready, false);
  assert.ok(Array.isArray(json.profiles));
});

test('connection test rejects bad password and accepts good one', async () => {
  const badr = await post('/api/setup/test', { source: 'xtream', xtream: { server: prov, username: 'demo', password: 'wrong' } });
  assert.match(badr.json.error, /Fel användarnamn/);
  assert.ok(!badr.json.error.includes('wrong'));
  const good = await post('/api/setup/test', { source: 'xtream', xtream: { server: prov + '/player_api.php', username: 'demo', password: mock.PASS } });
  assert.equal(good.json.ok, true);
  assert.equal(good.json.maxConnections, 2);
});

test('save xtream config and load catalog', async () => {
  const r = await post('/api/setup', { source: 'xtream', xtream: { server: prov, username: 'demo', password: mock.PASS }, profiles: [{ id: 'p1', name: 'Oskar', kids: false }, { id: 'p2', name: 'Barn', kids: true }] });
  assert.equal(r.json.ok, true);
  assert.equal(r.json.config.xtream.hasPassword, true);
  assert.equal(r.json.config.xtream.password, undefined);
  const st = await until(async () => { const s = (await get('/api/status')).json; return s.ready && !s.loading && s; });
  assert.deepEqual(st.counts, { live: 23, movie: 67, series: 18 });
});

test('home page hides adult, cleans names, splits years', async () => {
  const { json } = await get('/api/page/home?profile=p1');
  assert.ok(json.rows.length >= 4);
  const all = json.rows.flatMap(r => r.items);
  assert.ok(!all.some(i => /xxx/i.test(i.n)), 'adult hidden');
  const live = json.rows.find(r => r.kind === 'live' && r.id !== 'matches');
  assert.ok(live, 'has a live row');
  assert.ok(live.items.some(i => i.n === 'SVT1 HD'), 'prefix stripped');
  const mr = json.rows.find(r => r.id === 'matches');
  assert.ok(mr && mr.items[0].mt && mr.items[0].mt.t && mr.items[0].k.includes('@'), 'the favourite teams\' matches as a row');
  const mv = all.find(i => i.t === 'movie');
  assert.ok(mv.y > 1990 && !/\(\d{4}\)/.test(mv.n), 'year split from title');
  assert.ok(!all.some(i => i._u || i._f), 'private fields stripped');
});

test('kids profile sees only kids categories', async () => {
  const { json } = await get('/api/page/live?profile=p2');
  assert.ok(json.rows.length >= 1);
  assert.ok(json.rows.every(r => /barn/i.test(r.title)), json.rows.map(r => r.title).join(','));
  const s = (await get('/api/search?q=svt&profile=p2')).json;
  assert.equal(s.live.length, 0);
});

test('list pagination and categories', async () => {
  const cats = (await get('/api/cats/movie?profile=p1')).json;
  assert.ok(cats.length === 5);
  const page = (await get('/api/list?type=movie&cat=all&offset=10&limit=5&profile=p1')).json;
  assert.equal(page.items.length, 5);
  assert.equal(page.total, 64); // the two 4K copies are grouped with their titles
});

test('search folds diacritics', async () => {
  const s = (await get('/api/search?q=malmfalt&profile=p1')).json;
  assert.ok(s.movie.some(i => i.n.startsWith('Malmfälten')));
  const t = (await get('/api/search?q=svt&profile=p1')).json;
  assert.ok(t.live.length >= 3);
});

test('movie and series details', async () => {
  const m = (await get('/api/info/movie/1001')).json;
  assert.match(m.p, /detaljanropet/);
  assert.equal(m.dur, 40);
  assert.ok(m.bd.startsWith('http'));
  const s = (await get('/api/info/series/5003')).json;
  assert.equal(s.seasons.length, 3);
  assert.equal(s.seasons[0].eps[0].n, 'Kapitel 1');
  assert.equal(s.seasons[0].eps[0].sid, '5003');
});

test('EPG from gzipped XMLTV prefers Swedish titles', async () => {
  await until(async () => (await get('/api/status')).json.epg.count > 0);
  const e = (await get('/api/epg/now?ids=100,101')).json;
  assert.ok(e['100'].now.t, 'has now');
  assert.ok(!/\(en\)/.test(e['100'].now.t), 'sv title preferred');
  assert.ok(e['100'].next.s > e['100'].now.s);
  const g = (await get('/api/epg/channel/100?hours=4')).json;
  assert.ok(g.length >= 8);
});

test('live stream through proxy: redirect + playlist rewrite + segments', async () => {
  const all = (await get('/api/stream/live/100')).json;
  assert.equal(all.live, true);
  assert.ok(all.sources[0].direct && /^http:\/\/127\.0\.0\.1/.test(all.sources[0].url), 'direct source first');
  const s = { sources: all.sources.filter(x => !x.direct) };
  assert.equal(s.sources[0].kind, 'hls');
  assert.equal(s.sources[1].kind, 'ts');
  const pl = await fetch(base + s.sources[0].url);
  assert.equal(pl.headers.get('access-control-allow-origin'), '*');
  const text = await pl.text();
  assert.match(text, /#EXT-X-MAP:URI="\/px\//);
  const seg = text.split('\n').find(l => l.startsWith('/px/'));
  const sr = await fetch(base + seg);
  assert.equal(sr.status, 200);
  assert.ok((await sr.arrayBuffer()).byteLength > 1000);
  const ts = await fetch(base + s.sources[1].url);
  const buf = Buffer.from(await ts.arrayBuffer());
  assert.equal(buf[0], 0x47, 'mpeg-ts sync byte');
});

test('proxy refuses unknown hosts, and hand-made tokens', async () => {
  // a real (encrypted) token, but for a host the server never handed out
  const r = await fetch(base + '/px/' + app.proxy.token('http://example.com/x'));
  assert.equal(r.status, 403);
  // a plain token for a host it did hand out: refused too, addresses can't be made up
  const ok = (await (await fetch(base + '/api/stream/live/100')).json()).sources.find(x => !x.direct);
  const plain = Buffer.from(app.proxy.untoken(ok.url.split('/')[2])).toString('base64url');
  assert.equal((await fetch(base + '/px/' + plain + '/x')).status, 403);
});

test('vod: range through proxy, probe, remux, subtitles', async () => {
  const conv = (await get('/api/stream/movie/1001')).json; // MPEG-4 + AC3: this screen can't play it
  assert.equal(conv.sources[0].kind, 'remux', 'unplayable file starts with the converter');
  assert.equal(conv.media.a, 'ac3');
  const mp4all = (await get('/api/stream/movie/1002?caps=vp9,opus')).json;
  assert.equal(mp4all.sources[0].kind, 'file');
  assert.equal(mp4all.sources[0].direct, true);
  const mp4 = { sources: mp4all.sources.filter(x => !x.direct) };
  const rr = await fetch(base + mp4.sources[0].url, { headers: { Range: 'bytes=100-199' } });
  assert.equal(rr.status, 206);
  assert.match(rr.headers.get('content-range'), /^bytes 100-199\//);
  assert.equal((await rr.arrayBuffer()).byteLength, 100);

  const mkv = (await get('/api/stream/movie/1000?caps=vp9,opus')).json; // i=0 → mkv
  assert.equal(mkv.ext, 'mkv');
  assert.equal(mkv.sources[0].needs, 'video/x-matroska', 'direct MKV only if the TV can play it');
  assert.equal(mkv.sources[1].kind, 'remux');
  mkv.sources = mkv.sources.filter(x => x.kind === 'remux');
  const pr = (await get('/api/probe?t=' + mkv.t)).json;
  assert.equal(pr.audio.length, 2);
  assert.equal(pr.audio[0].label, 'Svenska');
  assert.equal(pr.subs.length, 2);
  assert.ok(pr.subs[0].text);
  assert.ok(pr.dur > 35);
  const pl = await (await fetch(base + mkv.sources[0].url + '&ss=5&a=1&caps=vp9,opus')).text();
  assert.match(pl, /#EXT-X-MAP:URI="\/rx\/\w+\/init\.mp4"/, 'converted HLS playlist');
  const seg = pl.split('\n').find(l => l.startsWith('/rx/'));
  const sr = await fetch(base + seg);
  assert.equal(sr.status, 200);
  assert.ok((await sr.arrayBuffer()).byteLength > 1000);
  const sv = await (await fetch(base + '/subs?t=' + mkv.t + '&s=0')).text();
  assert.match(sv, /WEBVTT/);
  assert.match(sv, /svensk undertext/);
  const late = await (await fetch(base + '/subs?t=' + mkv.t + '&s=1&ss=15')).text();
  assert.match(late, /(00:)?00:20\.0\d\d --> (00:)?00:25\.0\d\d/, 'film time, also when the conversion started further in');
  // the subtitles come from the conversion itself: without one, no second connection to the provider is opened
  const ffm = require('../lib/ffmpeg');
  ffm.stopAll();
  const none = await fetch(base + '/subs?t=' + mkv.t + '&s=0');
  assert.equal(none.status, 409);
});

test('a film is made ready while its page is open: Play takes it over, closing the page ends it, another stream ends it', async () => {
  app.store.config.options.matchRec = false; // the mock's team always plays now: nothing would be made ready
  const ff = require('../lib/ffmpeg');
  // (an earlier test may have the library loading again)
  const go = async (id) => { for (let i = 0; ; i++) { app._streamIdle(); const r = (await post('/api/prepare/movie/' + id + '?warm=1&ss=0&caps=vp9,opus&dev=aaaaaaaa', {})).json; if (!r.skipped || i > 40) return r; await new Promise(x => setTimeout(x, 250)); } };
  const ready = async () => { for (let i = 0; i < 100 && ![...ff._sessions.values()].some(s => fs.existsSync(path.join(s.dir, 's00000.m4s'))); i++) await new Promise(r => setTimeout(r, 100)); return [...ff._sessions.values()]; };
  assert.equal((await go('1001')).skipped, false);
  let s = await ready();
  assert.equal(s.length, 1); assert.equal(s[0].warm, true);
  const st = (await get('/api/stream/movie/1001?caps=vp9,opus')).json;
  assert.equal(st.sources[0].kind, 'remux');
  assert.equal(s[0].dead, false, 'Play does not end what was made ready');
  const t0 = Date.now();
  const pl = await (await fetch(base + st.sources[0].url + '&ss=0&a=0&caps=vp9,opus')).text();
  assert.match(pl, /EXTINF/);
  assert.ok(Date.now() - t0 < 400, 'at once: ' + (Date.now() - t0) + ' ms');
  assert.equal(ff._sessions.size, 1); assert.equal([...ff._sessions.values()][0], s[0]); assert.equal(s[0].warm, false);
  await post('/api/prepare/stop?dev=aaaaaaaa', {});
  assert.equal(s[0].dead, false, 'what plays is not ended by a page that closes');
  await go('1001'); s = await ready();
  await post('/api/prepare/stop?dev=aaaaaaaa', {});
  assert.equal(s[0].dead, true); assert.equal(ff._sessions.size, 0);
  await go('1001'); s = await ready();
  await get('/api/stream/live/100?dev=aaaaaaaa');
  assert.equal(s[0].dead, true, 'a channel takes the connection');
  assert.equal((await post('/api/prepare/movie/1001?warm=1&caps=vp9,opus', {})).json.skipped, true, 'a channel plays: nothing is made ready');
  delete app.store.config.options.matchRec;
  app._streamIdle();
});

test('progress, continue watching and next episode', async () => {
  const s = (await get('/api/info/series/5000')).json;
  const ep = s.seasons[0].eps[0];
  await post('/api/state/p1/progress', { item: { ...ep, sn: s.n }, pos: 300, dur: 1200 });
  let home = (await get('/api/page/home?profile=p1')).json;
  let cw = home.rows.find(r => r.id === 'cw');
  assert.equal(cw.items[0].k, ep.k);
  assert.equal(cw.items[0].sn, s.n);
  await post('/api/state/p1/progress', { item: { ...ep, sn: s.n }, pos: 1190, dur: 1200 });
  home = (await get('/api/page/home?profile=p1')).json;
  cw = home.rows.find(r => r.id === 'cw');
  assert.equal(cw.items.length, 1);
  assert.equal(cw.items[0].k, s.seasons[0].eps[1].k, 'up next is episode 2');
  assert.equal(cw.items[0].upnext, true);
  const st = (await get('/api/state/p1')).json;
  assert.ok(st.progress[s.seasons[0].eps[1].k]);
  // other profile unaffected
  const other = (await get('/api/page/home?profile=p2')).json;
  assert.ok(!other.rows.some(r => r.id === 'cw'));
});

test('my list and recent channels', async () => {
  const m = (await get('/api/item/movie/1003')).json;
  await post('/api/state/p1/mylist', { item: m, on: true });
  await post('/api/state/p1/recent', { item: (await get('/api/item/live/101')).json });
  const home = (await get('/api/page/home?profile=p1')).json;
  assert.equal(home.rows.find(r => r.id === 'ml').items[0].k, 'm:1003');
  assert.equal(home.rows.find(r => r.id === 'rc').items[0].k, 'l:101');
  const ml = (await get('/api/page/mylist?profile=p1')).json;
  assert.equal(ml.rows[0].items[0].k, 'm:1003');
  await post('/api/state/p1/mylist', { item: m, on: false });
  const st = (await get('/api/state/p1')).json;
  assert.equal(st.myList.length, 0);
});

test('hidden categories', async () => {
  const cats = (await get('/api/setup/categories')).json;
  const sport = cats.live.find(c => /SPORT/.test(c.name));
  await post('/api/setup/categories', { live: [sport.id] });
  const page = (await get('/api/page/live?profile=p1')).json;
  assert.ok(!page.rows.some(r => /sport/i.test(r.title)));
  await post('/api/setup/categories', { live: [] });
});

test('pin-locked profile: unlock gives a token, playback needs it, kids need a parent pin to leave', async () => {
  const cfg = (await get('/api/setup')).json;
  const profiles = cfg.profiles.map(p => ({ id: p.id, name: p.name, color: p.color, kids: p.kids }));
  profiles[0].pin = '1234';
  await post('/api/setup', { source: 'xtream', xtream: { server: prov, username: 'demo', password: '' }, profiles });
  await until(async () => { const s = (await get('/api/status')).json; return s.ready && !s.loading && s; });
  const st = (await get('/api/status')).json;
  assert.equal(st.parentPin, true);
  assert.equal(st.profiles[0].hasPin, true);
  assert.equal(JSON.stringify(st).includes('1234'), false);
  const live = (await get('/api/list?type=live&cat=all&limit=1&profile=p1')).json.items[0];
  assert.equal((await get('/api/stream/live/' + live.id + '?profile=p1')).status, 401);
  assert.equal((await post('/api/profile/p1/unlock', { pin: '0000' })).status, 403);
  const u = await post('/api/profile/p1/unlock', { pin: '1234' });
  assert.ok(u.json.token);
  assert.equal((await get('/api/stream/live/' + live.id + '?profile=p1&pt=' + u.json.token)).status, 200);
  // leaving the kids profile for an unlocked adult profile still needs a parent's PIN
  profiles.push({ id: 'p3', name: 'Gäst', kids: false });
  await post('/api/setup', { source: 'xtream', xtream: { server: prov, username: 'demo', password: '' }, profiles });
  assert.equal((await post('/api/profile/p3/unlock', { pin: '', from: 'p2' })).status, 403);
  assert.equal((await post('/api/profile/p3/unlock', { pin: '1234', from: 'p2' })).status, 200);
  assert.equal((await post('/api/profile/p3/unlock', { pin: '' })).status, 200);
  // wrong guesses lock that profile only: a child guessing at one profile doesn't lock the others
  for (let i = 0; i < 5; i++) assert.equal((await post('/api/profile/p1/unlock', { pin: '000' + i })).status, 403);
  assert.equal((await post('/api/profile/p1/unlock', { pin: '1234' })).status, 429, 'p1 locked after five wrong');
  assert.equal((await post('/api/profile/p3/unlock', { pin: '1234', from: 'p2' })).status, 200, 'p3 still opens');
  // back to no PIN for the remaining tests
  await post('/api/setup', { source: 'xtream', xtream: { server: prov, username: 'demo', password: '' }, profiles: profiles.slice(0, 2).map((p, i) => i ? p : Object.assign({}, p, { pin: '' })) });
  await until(async () => { const s = (await get('/api/status')).json; return s.ready && !s.loading && s; });
});

test('catch-up timestamps use the provider time zone', () => {
  const { tsStamp } = require('../lib/provider');
  const t = Date.UTC(2026, 0, 15, 22, 30);
  assert.equal(tsStamp(t, 'UTC'), '2026-01-15:22-30');
  assert.equal(tsStamp(t, 'Europe/Stockholm'), '2026-01-15:23-30');
  assert.equal(tsStamp(t, 'America/New_York'), '2026-01-15:17-30');
});

test('same title in 4K: grouped as versions, shown once', async () => {
  const r = (await get('/api/search?q=norrsken&profile=p1')).json;
  const hits = r.movie.filter(m => m.n === 'Norrsken');
  assert.equal(hits.length, 1);
  const info = (await get('/api/info/movie/' + hits[0].id + '?profile=p1')).json;
  assert.ok(info.versions && info.versions.length === 2);
  assert.equal(info.versions[0].q, '4K');
  assert.equal(info.versions[0].id, '1097');
});

test('search: actors from the series list, and one typo is forgiven', async () => {
  const r = (await get('/api/search?q=gruvstr%C3%B6m&profile=p1')).json;
  assert.equal(r.series.length, 1);
  const t = (await get('/api/search?q=kebnekase&profile=p1')).json;
  assert.ok(t.movie.some(m => m.n.startsWith('Kebnekaise')));
});

test('refresh works again after a load that came from the cache', async () => {
  const before = (await get('/api/status')).json.at;
  await sleep(20);
  await post('/api/refresh', {});
  await until(async () => { const s = (await get('/api/status')).json; return !s.loading && s.at > before && s; });
});

test('catch-up: archive stream as TS and HLS, played through the proxy', async () => {
  const start = Math.floor(Date.now() / 1000) - 3600;
  const r = (await get('/api/stream/live/100?profile=p1&start=' + start + '&dur=30')).json;
  assert.equal(r.catchup, true);
  const kinds = r.sources.map(x => x.kind);
  assert.ok(kinds.includes('ts') && kinds.includes('hls'));
  assert.ok(r.sources.every(x => !x.url.includes(mock.PASS)) || r.sources.some(x => x.direct));
  const prox = r.sources.find(x => x.kind === 'ts' && !x.direct);
  assert.equal((await get(prox.url)).status, 200);
  // a channel without an archive just plays live
  const noArc = (await get('/api/stream/live/110?profile=p1&start=' + start + '&dur=30')).json;
  assert.ok(!noArc.catchup);
});

test('recommendations learn from likes and what was watched', async () => {
  const none = (await get('/api/recommend?profile=p2')).json.items;
  assert.equal(none.length, 0);
  const s = (await get('/api/list?type=series&cat=all&limit=1&profile=p1')).json.items[0];
  await post('/api/state/p1/like', { k: s.k, v: 1 });
  const rec = (await get('/api/recommend?profile=p1')).json.items;
  assert.ok(rec.length > 0);
  assert.ok(!rec.some(x => x.k === s.k), 'the liked title itself is not suggested');
  assert.ok(rec.some(x => /Eftersom du sett/.test(x.because || '')));
  const st = (await get('/api/state/p1')).json;
  assert.equal(st.likes[s.k], 1);
  await post('/api/state/p1/like', { k: s.k, v: 0 });
});

test('qr code svg', async () => {
  const r = await fetch(base + '/api/qr.svg?text=' + encodeURIComponent('http://192.168.1.2:8787/setup'));
  assert.equal(r.headers.get('content-type'), 'image/svg+xml');
  assert.match(await r.text(), /^<svg/);
});

test('static files and setup page', async () => {
  const r = await fetch(base + '/setup');
  assert.equal(r.status, 200);
  const t = await fetch(base + '/../server.js');
  assert.notEqual(t.status, 200);
});

test('m3u source with series grouping and url-tvg epg', async () => {
  const url = prov + '/get.php?username=demo&password=' + encodeURIComponent(mock.PASS) + '&type=m3u_plus';
  await post('/api/setup', { source: 'm3u', m3u: { url, epgUrl: '' } });
  const st = await until(async () => { const s = (await get('/api/status')).json; return s.ready && !s.loading && s.counts.movie === 10 && s; });
  assert.equal(st.counts.live, 23);
  assert.equal(st.counts.series, 1);
  const series = (await get('/api/list?type=series&cat=all&profile=p1')).json.items[0];
  assert.equal(series.n, 'Isvägen');
  const info = (await get('/api/info/series/' + series.id)).json;
  assert.equal(info.seasons[0].eps.length, 3);
  const epStream = (await get('/api/stream/episode/' + info.seasons[0].eps[0].id)).json;
  assert.ok(epStream.sources.length);
  const live = (await get('/api/stream/live/' + (await get('/api/list?type=live&cat=all&profile=p1')).json.items[0].id)).json;
  assert.equal(live.sources[0].kind, 'hls');
  await until(async () => { const s = (await get('/api/status')).json; return !s.epg.loading && s.epg.count > 0; });
});

test('pasting an xtream get.php link switches to xtream when asked', async () => {
  const url = prov + '/get.php?username=demo&password=' + encodeURIComponent(mock.PASS) + '&type=m3u_plus';
  const r = await post('/api/setup', { source: 'm3u', m3u: { url }, preferXtream: true });
  assert.equal(r.json.config.source, 'xtream');
  assert.equal(r.json.config.xtream.username, 'demo');
  await until(async () => { const s = (await get('/api/status')).json; return s.ready && !s.loading && s.counts.movie === 67; });
});

test('an M3U or guide link that fails never shows its account (status, log)', async () => {
  const logs = [];
  const orig = console.error;
  console.error = (...a) => { logs.push(a.join(' ')); };
  try {
    const url = 'http://anna:Hemligt%20PW9@127.0.0.1:1/list.m3u?password=Hemligt2';
    await post('/api/setup', { source: 'm3u', m3u: { url, epgUrl: 'http://127.0.0.1:1/epg.xml?token=Hemligt3' } });
    const st = await until(async () => { const s = (await get('/api/status')).json; return !s.loading && s.error && s; }, 30000);
    const all = JSON.stringify(st) + logs.join('\n');
    assert.doesNotMatch(all, /Hemligt/, all.slice(0, 400));
  } finally { console.error = orig; }
});

test('a profile chooses its emoji: one emoji only, kept when the profiles are saved from a page that does not know it', async () => {
  const set = (id, emoji) => post('/api/profile/' + id + '/emoji', { emoji });
  const of = async (id) => (await get('/api/status')).json.profiles.find(p => p.id === id).emoji;
  for (const e of ['🦊', '🇸🇪', '❤️', '👨‍👩‍👧', '1️⃣', '👍🏽']) { assert.equal((await set('p1', e)).status, 200, e); assert.equal(await of('p1'), e); }
  for (const e of ['<b>', 'abc', '🦊🦊', '🦊<']) assert.equal((await set('p1', e)).status, 400, e);
  assert.equal(await of('p1'), '👍🏽');
  assert.equal((await set('finns-inte', '🦊')).status, 404);
  await post('/api/setup', { profiles: (await get('/api/status')).json.profiles.map(p => ({ id: p.id, name: p.name, color: p.color, kids: p.kids, emoji: 'fel' })) });
  assert.equal(await of('p1'), '👍🏽', 'a mistyped one does not remove the old');
  const st = (await get('/api/status')).json;
  await post('/api/setup', { profiles: st.profiles.map(p => ({ id: p.id, name: p.name, color: p.color, kids: p.kids })) });
  assert.equal(await of('p1'), '👍🏽');
  assert.equal((await set('p1', '')).status, 200);
  assert.equal(await of('p1'), '');
});

test('a profile chooses a picture: only one that ships with the app, instead of the emoji, and /setup keeps it', async () => {
  const set = (id, b) => post('/api/profile/' + id + '/emoji', b);
  const of = async (id) => { const p = (await get('/api/status')).json.profiles.find(x => x.id === id); return [p.avatar, p.emoji]; };
  assert.equal((await set('p1', { emoji: '🦊' })).status, 200);
  assert.equal((await set('p1', { avatar: 'alien' })).status, 200);
  assert.deepEqual(await of('p1'), ['alien', '']);
  for (const a of ['finns-inte', '../js/core', 'alien.svg', 'Alien', '<b>']) assert.equal((await set('p1', { avatar: a })).status, 400, a);
  assert.deepEqual(await of('p1'), ['alien', '']);
  await post('/api/setup', { profiles: (await get('/api/status')).json.profiles.map(p => ({ id: p.id, name: p.name, color: p.color, kids: p.kids })) });
  assert.deepEqual(await of('p1'), ['alien', '']);
  assert.equal((await fetch(base + '/avatars/alien.svg')).headers.get('content-type').split(';')[0], 'image/svg+xml');
  assert.equal((await set('p1', { emoji: '' })).status, 200);
  assert.deepEqual(await of('p1'), ['', '']);
});

test('every picture in the list exists, and has a name', () => {
  const win = {}; new Function('window', fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'avatars.js'), 'utf8'))({ NS: win });
  const all = win.AVATARS.flatMap(g => g[1].split(';').map(x => x.split('|')));
  assert.ok(all.length >= 300, String(all.length));
  for (const [id, name] of all) assert.ok(name && fs.existsSync(path.join(__dirname, '..', 'public', 'avatars', id + '.svg')), id);
  assert.equal(new Set(all.map(x => x[0])).size, all.length);
});

test('ffmpeg is looked for, not run: a server slow at starting does not lose it (every film failed until the next restart)', () => {
  const ff = require('../lib/ffmpeg');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nsk-ff-'));
  const slow = path.join(dir, 'ffslow');
  fs.writeFileSync(slow, '#!/bin/sh\nsleep 20\n', { mode: 0o755 });
  const t0 = Date.now();
  assert.equal(ff._installed(slow), true);
  assert.ok(Date.now() - t0 < 500, 'the program is not run');
  assert.equal(ff._installed(path.join(dir, 'saknas')), false);
  assert.equal(ff._installed(dir), false, 'a folder is not a program');
  assert.equal(ff.has(), true);
});

test('names and lengths from the provider: what is left of a prefix, and minutes sent as hours', () => {
  const { cleanName } = require('../lib/util');
  const { durSecs } = require('../lib/provider');
  assert.equal(cleanName('-NC:Superman', true), 'Superman');
  assert.equal(cleanName('300: Rise of an Empire', true), '300: Rise of an Empire');
  assert.equal(durSecs({ duration: '129:20:00' }), 129 * 60 + 20);
  assert.equal(durSecs({ duration_secs: 465600 }), 7760);
  assert.equal(durSecs({ duration_secs: 7760 }), 7760);
});

