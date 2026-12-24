'use strict';
/* 1.24: "Spela på hubben": a made-up Home Assistant with a Nest Hub, and an account with ONE connection. */
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { execFileSync } = require('child_process');

const mock = require('./mock-provider').create({ mediaDir: path.join(__dirname, 'media') });
const ff = require('../lib/ffmpeg');
const cast = require('../lib/cast');
let one = false, app, base, front, ha, open = new Set(), most = 0, calls = [], hub = {}, failPlay = false;
const HUB = 'media_player.nesthubaf67';
const sleep = (ms) => new Promise(ok => setTimeout(ok, ms));
const until = async (fn, ms = 12000) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('timeout: ' + fn); await sleep(40); } };
const get = async (p) => { const r = await fetch(base + p); return { status: r.status, json: await r.json().catch(() => null) }; };
const post = async (p, b) => { const r = await fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b || {}) }); return { status: r.status, json: await r.json().catch(() => null) }; };
const play = (b, q = 'profile=p1&dev=aaaaaaaa') => post('/api/cast/play?' + q, { device: HUB, ...b });
const onHub = () => base + new URL(calls.filter(c => c.s === 'play_media').pop().b.media_content_id).pathname;
const probe = (file) => JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_streams', file]).toString()).streams;
async function firstPiece() {
  const r = await fetch(onHub()); const text = await r.text();
  assert.equal(r.headers.get('access-control-allow-origin'), '*');
  assert.match(r.headers.get('content-type'), /mpegurl/);
  const u = text.split('\n').find(l => l && l[0] !== '#');
  const s = await fetch(base + u);
  assert.equal(s.status, 200); assert.equal(s.headers.get('content-type'), 'video/mp2t'); assert.equal(s.headers.get('access-control-allow-origin'), '*');
  const f = path.join(os.tmpdir(), 'nsk-piece-' + Math.random() + '.ts');
  fs.writeFileSync(f, Buffer.from(await s.arrayBuffer()));
  return { text, streams: probe(f) };
}

before(async () => {
  front = http.createServer((q, r) => {
    if (q.url.startsWith('/player_api.php')) { const e = r.end.bind(r); r.end = (b) => e(b ? String(b).replace('"max_connections":"2"', '"max_connections":"1"') : b); }
    if (/^\/(movie|series|live)\/[^/]+\/[^/]+\/(\d+)/.test(q.url)) { const me = q.url + Math.random(); open.add(me); /* ffmpeg opens the next place in a file just before it closes the last: two that both stay are two */ const with_ = [...open]; setTimeout(() => { most = Math.max(most, with_.filter(x => open.has(x)).length); }, 600); r.on('close', () => open.delete(me)); }
    mock.server.emit('request', q, r);
  });
  ha = http.createServer(async (q, r) => {
    let b = ''; for await (const c of q) b += c;
    assert.equal(q.headers.authorization, 'Bearer hemlig');
    const j = b ? JSON.parse(b) : null;
    r.setHeader('Content-Type', 'application/json');
    if (q.url === '/api/template') return r.end(one ? '["' + HUB + '", "off", "Google Nest Hub", "NestHubAF67"]\n' : ['["' + HUB + '", "off", "Google Nest Hub", "NestHubAF67"]', '', '["media_player.kok", "off", "Google Nest Mini", "Kök"]', '["media_player.tv", "unavailable", "Chromecast Ultra", "Tv"]'].join('\n'));
    if (q.url === '/api/states/' + HUB) return r.end(JSON.stringify(hub));
    const m = /^\/api\/services\/media_player\/(\w+)$/.exec(q.url);
    if (!m) { r.statusCode = 404; return r.end('{}'); }
    if (m[1] === 'play_media' && failPlay) { r.statusCode = 500; return r.end('{}'); }
    calls.push({ s: m[1], b: j });
    if (m[1] === 'play_media') hub = { state: 'playing', attributes: { app_id: 'CC1AD845', media_content_id: j.media_content_id, media_position: 0, media_position_updated_at: new Date().toISOString(), volume_level: 0.2 } };
    r.end('[]');
  });
  await mock.listen();
  await new Promise(ok => front.listen(0, '127.0.0.1', ok));
  await new Promise(ok => ha.listen(0, '127.0.0.1', ok));
  process.env.NSK_HA_API = 'http://127.0.0.1:' + ha.address().port + '/api';
  process.env.SUPERVISOR_TOKEN = 'hemlig'; process.env.NSK_CAST_TICK = '3600000';
  process.env.PUBLIC_URL = 'http://192.168.85.51:8787';
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'nsk-c-'));
  process.env.NSK_PAUSE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'nsk-cp-'));
  process.env.PORT = '0'; process.env.NSK_SETUP_OPEN = '1'; process.env.NSK_SWEHOCKEY = '0';
  app = require('../server');
  await new Promise(ok => app.server.listen(0, '127.0.0.1', ok));
  base = 'http://127.0.0.1:' + app.server.address().port;
  await post('/api/setup', { source: 'xtream', xtream: { server: 'http://127.0.0.1:' + front.address().port, username: 'demo', password: mock.PASS }, profiles: [{ id: 'p1', name: 'Jag' }, { id: 'p2', name: 'Barn', kids: true }, { id: 'p3', name: 'Låst', pin: '1234' }] });
  await until(async () => { const s = (await get('/api/status')).json; return s.ready && !s.loading; }, 20000);
  app.store.config.options.matchRec = false;
});
after(() => { app._streamIdle(); for (const s of [app.server, front, ha]) { s.close(); s.closeAllConnections(); } setTimeout(() => process.exit(), 300).unref(); });
beforeEach(async () => { app._streamIdle(); await until(() => !open.size); await sleep(120); most = 0; calls = []; hub = { state: 'off', attributes: {} }; failPlay = false; });

test('only screens that are on: no speakers, nothing unavailable', async () => {
  const r = (await get('/api/cast?fresh=1&profile=p1')).json;
  assert.deepEqual(r.devices, [{ id: HUB, name: 'Nest Hub' }]);
  one = true; // the only cast device in the house
  assert.deepEqual((await get('/api/cast?fresh=1&profile=p1')).json.devices, r.devices);
  one = false;
  assert.equal((await get('/api/status')).json.cast, true);
});

test('a film: H.264 at most 720p, stereo AAC, MPEG-TS, one connection, no provider address', async () => {
  const r = await play({ type: 'movie', id: '1001', ss: 5 });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const c = calls.find(x => x.s === 'play_media').b;
  assert.equal(c.entity_id, HUB);
  assert.match(c.media_content_id, /^http:\/\/192\.168\.85\.51:8787\/hubb\/[0-9a-f]{24}\/index\.m3u8$/);
  assert.equal(c.extra.stream_type, 'BUFFERED');
  assert.ok(!JSON.stringify(c).includes('demo') && !JSON.stringify(c).includes('ss word'));
  const { streams, text } = await firstPiece();
  const v = streams.find(s => s.codec_type === 'video'), a = streams.find(s => s.codec_type === 'audio');
  assert.equal(v.codec_name, 'h264'); assert.ok(v.height <= 720); assert.equal(v.pix_fmt, 'yuv420p');
  assert.equal(a.codec_name, 'aac'); assert.equal(a.channels, 2);
  assert.match(text, /#EXT-X-PLAYLIST-TYPE:EVENT/);
  await sleep(700);
  assert.ok(most <= 1, most + ' connections that stayed');
});

test('a live channel: a sliding list, live, without a beginning', async () => {
  const r = await play({ type: 'live', id: '100' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const { text, streams } = await firstPiece();
  assert.ok(!/PLAYLIST-TYPE|EXT-X-START/.test(text));
  assert.equal(streams.find(s => s.codec_type === 'video').codec_name, 'h264');
  assert.equal(calls.find(x => x.s === 'play_media').b.extra.stream_type, 'LIVE');
  assert.ok(most <= 1);
  // the mock's channel ends: asked for again, but not for ever
  for (let i = 0; i < 5; i++) { await until(() => app._casting().s.done); await app._castTick(); assert.equal(calls.filter(c => c.s === 'play_media').length, i + 2); }
  await until(() => app._casting().s.done); await app._castTick();
  assert.equal(app._casting(), null);
});

test('the checks of an ordinary stream come first: kids profile, locked profile, unknown screen', async () => {
  assert.equal((await play({ type: 'movie', id: '1001' }, 'profile=p3')).status, 401);
  const grown = (await get('/api/list?type=movie&cat=11&offset=0&limit=5&profile=p1')).json.items[0].id;
  assert.equal((await play({ type: 'movie', id: grown }, 'profile=p2')).status, 403);
  assert.equal((await play({ type: 'movie', id: '1001', device: 'media_player.annan' })).status, 404);
  assert.equal(calls.length, 0); assert.equal(ff._sessions.size, 0);
});

test('someone else takes the connection: the conversion ends and the screen is let go', async () => {
  await play({ type: 'movie', id: '1001' });
  await get('/api/stream/live/100?profile=p1&dev=bbbbbbbb');
  await app._castTick();
  assert.equal(app._casting(), null);
  await until(() => calls.some(c => c.s === 'turn_off'));
  assert.equal((await fetch(onHub())).status, 404);
});

test('where the film is gets saved; stopping it on the screen frees the connection', async () => {
  const it = (await get('/api/item/movie/1001?profile=p1')).json;
  await play({ type: 'movie', id: '1001', ss: 100, item: { ...it, dur: 6000 } });
  hub.attributes.media_position = 60; hub.state = 'paused';
  await app._castTick();
  const e = (await get('/api/state/p1?profile=p1')).json.progress[it.k];
  assert.ok(e, 'saved'); assert.equal(Math.round(e.pos), 160);
  hub = { state: 'off', attributes: {} };
  await app._castTick(); assert.ok(app._casting(), 'one odd answer is not the end');
  await app._castTick(); assert.equal(app._casting(), null);
  assert.equal(ff._sessions.size, 0);
  assert.ok(!calls.some(c => c.s === 'turn_off'), 'whatever it shows now is left alone');
});

test('the hub gets 1024 × 576, a Chromecast 1080p; what is already small enough is copied', () => {
  const args = (h, info) => ff._hubArgs(info, { height: h }, 'http://x/f.mkv', 0, 0, 'ua', '/tmp').join(' ');
  const full = { video: 'hevc', pix: 'yuv420p', height: 1080, width: 1920, audio: [] };
  assert.equal(cast._parse('["media_player.a","off","Google Nest Hub","A"]')[0].height, 576);
  assert.equal(cast._parse('["media_player.a","off","Chromecast Ultra","A"]')[0].height, 1080);
  assert.match(args(576, full), /min\(1024,iw\)':'min\(576,ih\)/);
  assert.match(args(1080, full), /min\(1920,iw\)':'min\(1080,ih\)/);
  assert.match(args(576, { ...full, video: 'h264', height: 720, width: 1280 }), /-c:v copy/);
  // every other device's plan has nothing to do with it: the picture is left alone
  assert.equal(ff.plan(full, { hevc: true }).videoCopy, true);
});

test('another app on the hub is not mistaken for ours', () => {
  assert.equal(cast.onAir({ state: 'playing', attributes: { app_id: 'A078F6B0' } }, 'x'), false);
  assert.equal(cast.onAir({ state: 'playing', attributes: { app_id: 'CC1AD845', media_content_id: 'http://annat' } }, 'x'), false);
});

test('jump, pause, volume, stop', async () => {
  await play({ type: 'movie', id: '1001', item: { t: 'movie', id: '1001', k: 'm:1001', n: 'Film', dur: 6000 } });
  const first = onHub();
  assert.equal((await post('/api/cast/cmd', { cmd: 'seek', pos: 12 })).json.now.pos, 12);
  assert.notEqual(onHub(), first); assert.equal((await fetch(first)).status, 404);
  assert.equal(ff._sessions.size, 1);
  assert.equal((await post('/api/cast/cmd', { cmd: 'pause' })).json.now.state, 'paused');
  await post('/api/cast/cmd', { cmd: 'volume', v: 9 });
  assert.equal(calls[calls.length - 1].b.volume_level, 1);
  assert.equal((await post('/api/cast/cmd', { cmd: 'stop' })).json.now, null);
  await until(() => !open.size);
});

test('the episode ran to its end: the next one starts by itself; stopped in the credits: it does not', async () => {
  const s = (await get('/api/info/series/5001?profile=p1')).json, [e1, e2] = s.seasons[0].eps;
  const item = { ...e1, sn: s.n, dur: 1000 };
  for (const [state, want] of [['off', null], ['idle', e2.id]]) {
    await play({ type: 'episode', id: e1.id, ext: e1.ext, ss: 0, item });
    hub.attributes.media_position = 990; hub.state = 'paused';
    await app._castTick();
    hub = { state, attributes: {} };
    await app._castTick(); await app._castTick();
    assert.equal(app._casting() && app._casting().item.id, want);
  }
});

test('Home Assistant refuses: said so, and nothing goes on using the connection', async () => {
  failPlay = true;
  const r = await play({ type: 'movie', id: '1001' });
  assert.equal(r.status, 502); assert.equal(app._casting(), null); assert.equal(ff._sessions.size, 0);
});
