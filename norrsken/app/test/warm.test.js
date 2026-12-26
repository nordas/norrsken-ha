'use strict';
/* 1.23: a film made ready while its page is open, on an account with ONE connection: it never opens a second one. */
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const mock = require('./mock-provider').create({ mediaDir: path.join(__dirname, 'media') });
const ff = require('../lib/ffmpeg');
let refuse = false, app, base, front, slow = {}, open = new Set(), most = 0, seen = [];
const sleep = (ms) => new Promise(ok => setTimeout(ok, ms));
const until = async (fn, ms = 8000) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('timeout: ' + fn); await sleep(40); } };
const get = async (p) => { const r = await fetch(base + p); return { status: r.status, json: await r.json().catch(() => null) }; };
const post = async (p, b) => { const r = await fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b || {}) }); return { status: r.status, json: await r.json().catch(() => null) }; };
const A = 'dev=aaaaaaaa', B = 'dev=bbbbbbbb', CAPS = 'caps=vp9,opus';
const warm = (id, dev = A, extra = '') => post('/api/prepare/movie/' + id + '?warm=1&ss=0&' + CAPS + '&profile=p1&' + dev + extra);
const films = () => [...open].filter(x => /\/movie\//.test(x));

before(async () => {
  // the mock behind a door that counts the media connections open at the same time and can hold a file back
  front = http.createServer((q, r) => {
    if (q.url.startsWith('/player_api.php')) { const e = r.end.bind(r); r.end = (b) => e(b ? String(b).replace('"max_connections":"2"', '"max_connections":"1"') : b); }
    const m = /^\/(movie|series|live)\/[^/]+\/[^/]+\/(\d+)\./.exec(q.url);
    if (!m) return mock.server.emit('request', q, r);
    if (refuse) { r.writeHead(403); return r.end('max connections'); }
    const me = q.url.replace(/^\/(\w+)\/[^/]+\/[^/]+/, '/$1') + '#' + Math.random();
    open.add(me); seen.push(m[2]);
    // ffmpeg opens the next place in a file a few ms before it closes the last: two that stay are two
    setTimeout(() => { most = Math.max(most, open.size); }, 100);
    r.on('close', () => open.delete(me));
    setTimeout(() => { if (!r.destroyed) mock.server.emit('request', q, r); }, slow[m[2]] || 0);
  });
  await mock.listen();
  await new Promise(ok => front.listen(0, '127.0.0.1', ok));
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'nsk-w-'));
  process.env.NSK_PAUSE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'nsk-wp-'));
  process.env.PORT = '0'; process.env.NSK_SETUP_OPEN = '1'; process.env.NSK_SWEHOCKEY = '0';
  app = require('../server');
  await new Promise(ok => app.server.listen(0, '127.0.0.1', ok));
  base = 'http://127.0.0.1:' + app.server.address().port;
  await post('/api/setup', { source: 'xtream', xtream: { server: 'http://127.0.0.1:' + front.address().port, username: 'demo', password: mock.PASS }, profiles: [{ id: 'p1', name: 'Jag' }, { id: 'p2', name: 'Barn', kids: true }, { id: 'p3', name: 'Låst', pin: '1234' }] });
  await until(async () => { const s = (await get('/api/status')).json; return s.ready && !s.loading; }, 20000);
  app.store.config.options.matchRec = false; // the mock's team always plays now
});
after(() => { app._streamIdle(); app.server.close(); app.server.closeAllConnections(); front.close(); front.closeAllConnections(); mock.close && mock.close(); setTimeout(() => process.exit(), 300).unref(); });
beforeEach(async () => { refuse = false; slow = {}; app._streamIdle(); await until(() => !open.size); await sleep(60); most = 0; seen = []; });

test('one connection: reading the file and converting it follow each other', async () => {
  assert.equal((await warm(1001)).json.skipped, false);
  await until(() => [...ff._sessions.values()].some(s => s.warm && fs.existsSync(path.join(s.dir, 's00000.m4s'))));
  assert.equal(most, 1);
});

test('Play on another title while the file is still being read: the reading ends at once', async () => {
  slow[1001] = 5000;
  assert.equal((await warm(1001)).json.skipped, false);
  await until(() => films().length === 1);
  await get('/api/stream/live/100?profile=p1&' + A);
  await until(() => !films().length, 1000);
  await sleep(500);
  assert.equal(ff._sessions.size, 0, 'and nothing is converted afterwards');
  assert.deepEqual(seen.filter(x => x === '1001').length, 1);
});

test('the page closed while the file is read: ended; closed by another device: goes on', async () => {
  slow[1001] = 1500;
  await warm(1001);
  await until(() => films().length === 1);
  await post('/api/prepare/stop?profile=p1&' + B);
  await sleep(150);
  assert.equal(films().length, 1, 'device B has no say in what A made ready');
  await post('/api/prepare/stop?profile=p1&' + A);
  await until(() => !films().length, 1000);
  await sleep(1800);
  assert.equal(ff._sessions.size, 0);
});

test('something plays on another device: nothing is made ready; on the same device it is, once that film is closed', async () => {
  await get('/api/stream/movie/1002?profile=p1&' + CAPS + '&' + B); // played straight from the provider: unseen by the server
  await sleep(2100);
  assert.equal((await warm(1001, A)).json.skipped, true);
  assert.equal((await warm(1001, B)).json.skipped, false);
});

test('a paused or live channel through the server while the file is read: one connection, no conversion beside it', async () => {
  slow[1001] = 1500;
  await warm(1001);
  await until(() => films().length === 1);
  const r = await post('/api/pause/start?profile=p1&' + A, { id: '100', live: true });
  assert.equal(r.status, 200);
  await until(() => !films().length, 1000);
  await sleep(1800);
  assert.equal(ff._sessions.size, 0);
  await post('/api/pause/' + r.json.id + '/stop');
});

test('a kids or locked profile makes nothing ready that it may not see', async () => {
  const kids = new Set((await get('/api/list?type=movie&cat=all&profile=p2&limit=3000')).json.items.map(x => x.id));
  const no = (await get('/api/list?type=movie&cat=all&profile=p1&limit=3000')).json.items.find(x => !kids.has(x.id));
  assert.equal((await post('/api/prepare/movie/' + no.id + '?warm=1&profile=p2&' + A)).status, 403);
  assert.equal((await post('/api/prepare/movie/1001?warm=1&profile=p3&' + A)).status, 401);
  assert.deepEqual(seen, []);
});

test('a conversion whose file is still being read does not start after another stream took over', async () => {
  const st = (await get('/api/stream/movie/1001?profile=p1&' + CAPS + '&' + A)).json;
  const url = st.sources.find(x => x.kind === 'remux').url;
  // another film, never read before: held back
  slow[1003] = 1200; slow[1000] = 1200;
  const id = '1000';
  const t = app.proxy.token(app.catalog.streamUrl('movie', id).primary);
  const wait = fetch(base + url.replace(/t=[^&]+/, 't=' + t) + '&ss=0&a=0&' + CAPS);
  await until(() => films().some(x => x.includes(id)));
  const p = await post('/api/pause/start?profile=p1&' + B, { id: '100', live: true });
  assert.equal(p.status, 200);
  assert.equal((await wait).status, 502);
  assert.equal(ff._sessions.size, 0);
  await post('/api/pause/' + p.json.id + '/stop');
});

test('the same film on another device: the first one\'s conversion ends, it is not "kept because it is the same title"', async () => {
  const a = (await get('/api/stream/movie/1002?profile=p1&caps=&' + A)).json;
  await (await fetch(base + a.sources.find(x => x.kind === 'remux').url + '&ss=0&a=0&caps=')).text();
  const s = [...ff._sessions.values()][0];
  assert.equal(s.warm, false);
  await get('/api/stream/movie/1002?profile=p1&' + CAPS + '&' + B);
  assert.equal(s.dead, true);
});

test('Play while the file is slowly read, and the file itself plays first: no conversion starts beside it', async () => {
  ff.stopWarmProbe();
  slow[1036] = 7600; // longer than /api/stream waits
  assert.equal((await warm(1036)).json.skipped, false);
  await sleep(200);
  await get('/api/stream/movie/1036?profile=p1&' + CAPS + '&' + A);
  await sleep(3200);
  assert.equal(ff._sessions.size, 0);
});

test('the same device goes on to another title: that one is made ready instead, one connection', async () => {
  slow[1048] = 3000;
  assert.equal((await warm(1048)).json.skipped, false);
  await until(() => films().length === 1);
  assert.equal((await warm(1001)).json.skipped, false);
  await until(() => [...ff._sessions.values()].some(s => s.warm));
  const first = [...ff._sessions.values()][0];
  assert.equal((await warm(1001)).json.skipped, false, 'asked again: the same one goes on');
  assert.equal(first.dead, false);
  slow = {};
  assert.equal((await warm(1048)).json.skipped, false);
  assert.equal(first.dead, true);
  await sleep(300);
  assert.ok(most <= 1, 'never two at once: ' + most);
});

test('another device previews: the one that played last does not count the connection as its own', async () => {
  await get('/api/stream/movie/1002?profile=p1&' + CAPS + '&' + A);
  await sleep(2100);
  await watching({ end: true, dev: 'aaaaaaaa' });
  assert.equal((await pv(100, B)).status, 200);
  await sleep(2100);
  assert.equal((await warm(1001, A)).json.skipped, true);
});

test('another device\'s preview goes on for long: nothing is made ready until it says that it ended', async () => {
  assert.equal((await post('/api/watching', { pv: true, dev: 'bbbbbbbb' })).status, 200);
  assert.equal((await warm(1001, A)).json.skipped, true);
  await post('/api/watching', { pv: false, dev: 'bbbbbbbb' });
  await post('/api/watching', { pv: true, dev: 'aaaaaaaa' });
  assert.equal((await warm(1001, A)).json.skipped, false, 'its own is over when the title opens');
});

/* one connection: who plays, previews, downloads or makes ready – each against each */
const watching = (b) => post('/api/watching', b);
const pv = (id, dev) => get('/api/stream/live/' + id + '?pv=1&profile=p1&' + dev);

test('no preview while another device plays straight from the provider, or previews', async () => {
  await get('/api/stream/live/100?profile=p1&' + A);
  await watching({ ch: '100', dev: 'aaaaaaaa', direct: true, quick: true });
  assert.equal((await pv(101, B)).status, 409, 'a channel');
  assert.equal((await get('/api/stream/movie/1001?pv=1&profile=p1&' + B)).status, 409, 'a film');
  assert.ok(!seen.includes('1001'), 'the server did not read the film either');
  app._streamIdle();
  await watching({ pv: true, dev: 'bbbbbbbb' });
  assert.equal((await pv(101, A)).status, 409, 'another preview');
  assert.equal((await pv(101, B)).status, 200, 'its own is no hindrance');
});

test('a preview ends when another device plays something real, and may come back when that ends', async () => {
  assert.equal((await watching({ pv: true, dev: 'bbbbbbbb' })).json.stop, false);
  await get('/api/stream/live/100?profile=p1&' + A);
  assert.equal((await watching({ pv: true, dev: 'bbbbbbbb' })).json.stop, true);
  await watching({ end: true, dev: 'bbbbbbbb' });
  assert.equal((await pv(101, B)).status, 409, 'only the device that plays can say that it ended');
  await sleep(2100);
  await watching({ end: true, dev: 'aaaaaaaa' });
  assert.equal((await pv(101, B)).status, 200);
});

test('a preparation the provider refused does not spoil Play afterwards', async () => {
  const iv = setInterval(() => { if (ff._sessions.size) { refuse = true; clearInterval(iv); } }, 2);
  assert.equal((await warm(1001, A)).json.skipped, false);
  await until(() => [...ff._sessions.values()].some(s => s.done), 25000);
  clearInterval(iv); refuse = false;
  const st = (await get('/api/stream/movie/1001?profile=p1&' + CAPS + '&' + A)).json;
  const r = await fetch(base + st.sources.find(x => x.kind === 'remux').url + '&ss=0&a=0&' + CAPS);
  assert.equal(r.status, 200, await r.text());
});

test('a film the server could not read in time is not read on beside the one that plays', async () => {
  slow[1002] = 14000;
  const r = (await get('/api/stream/movie/1002?profile=p1&' + CAPS + '&' + A)).json;
  assert.notEqual(r.sources[0].kind, 'remux');
  await sleep(300);
  assert.equal(films().length, 0);
});

test('devices that vanished do not use up the list of previews; a download waits for a preview', async () => {
  for (let i = 0; i < 100; i++) await watching({ pv: true, dev: 'dead' + (1000 + i) });
  await sleep(10200);
  await watching({ pv: true, dev: 'bbbbbbbb' });
  assert.equal((await warm(1001, A)).json.skipped, true);
  await post('/api/downloads?profile=p1&' + A, { type: 'movie', id: '1002' });
  await sleep(1500);
  assert.ok(!seen.includes('1002'), 'the download has not begun');
});

test('odd input gets an answer, not a server error', async () => {
  assert.equal((await fetch(base + '/api/watching', { method: 'POST', body: 'null' })).status, 200);
  assert.equal((await get('/api/trailer/x/%E0%A4%A')).status, 400);
  const lines = []; const log = console.log; console.log = (...x) => lines.push(x.join(' '));
  try { await post('/api/diag', { d: 'tv\n[match] FALSK', m: 'x' }); } finally { console.log = log; }
  assert.ok(lines.some(l => /FALSK/.test(l)) && !lines.some(l => /\n/.test(l)));
});

test('a live player closed right after it said that it plays: the connection is free at once', async () => {
  await get('/api/stream/live/100?profile=p1&' + A);
  await sleep(2100);
  await watching({ ch: '100', dev: 'aaaaaaaa', direct: true, quick: true });
  await sleep(300);
  await watching({ end: true, dev: 'aaaaaaaa' });
  assert.equal((await pv(101, B)).status, 200);
});

test('the old player\'s goodbye after the next episode has begun, or while another device plays, frees nothing', async () => {
  const C = 'dev=cccccccc';
  await get('/api/stream/movie/1001?n=1&profile=p1&' + CAPS + '&' + A);
  await get('/api/stream/movie/1002?n=2&profile=p1&' + CAPS + '&' + A);
  await watching({ end: true, n: 1, dev: 'aaaaaaaa' });
  assert.equal((await pv(101, C)).status, 409);
  await get('/api/stream/movie/1002?profile=p1&' + CAPS + '&' + B);
  await watching({ dev: 'aaaaaaaa' });
  await watching({ end: true, n: 2, dev: 'aaaaaaaa' });
  assert.equal((await pv(101, C)).status, 409, 'B still plays');
});

test('a film the server could not read in time: the player\'s own question about it opens nothing either', async () => {
  slow[1010] = 14000;
  const r = (await get('/api/stream/movie/1010?profile=p1&' + CAPS + '&' + A)).json;
  assert.equal((await get('/api/probe?t=' + r.t)).status, 409);
  await sleep(300); // (the ended reading's connection closes)
  assert.equal(films().length, 0);
  assert.equal(seen.filter(x => x === '1010').length, 1, 'opened once, by the first reading');
});

test('two devices ask for a preview at the same time: one gets it', async () => {
  const r = await Promise.all([pv(100, A), pv(101, B)]);
  assert.deepEqual(r.map(x => x.status).sort(), [200, 409]);
});

test('broken addresses: 400', async () => {
  for (const p of ['/api/stream/movie/%E0?profile=p1', '/api/info/movie/%E0?profile=p1']) assert.equal((await get(p)).status, 400, p);
});

test('what a film contains is remembered over a restart, without the account in the file, and forgotten when wrong', async () => {
  const cp = require('child_process'), fs2 = require('fs'), os2 = require('os'), pa = require('path');
  const dir = fs2.mkdtempSync(pa.join(os2.tmpdir(), 'nsk-probe-'));
  const f = pa.join(dir, 'probes.json');
  const media = pa.join(__dirname, 'media');
  const mkv = fs2.readdirSync(media).find(x => /\.mkv$/.test(x));
  const run = (code) => cp.spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', cwd: pa.join(__dirname, '..') });
  const srv = `const http=require('http'),fs=require('fs');let n=0;const s=http.createServer((q,r)=>{n++;fs.createReadStream(${JSON.stringify(pa.join(media, mkv))}).pipe(r)});`;
  const one = (port, end) => run(srv + `s.listen(${port},'127.0.0.1',async()=>{const ff=require('./lib/ffmpeg');ff.keepProbes(${JSON.stringify(f)});const u='http://127.0.0.1:${port}/movie/hemlig/kod/7.mkv';const i=await ff.probe(u);${end}setTimeout(()=>{console.log(JSON.stringify({n,v:i.video}));process.exit()},3400)})`);
  const port = 20000 + Math.floor(Math.random() * 20000);
  const a = JSON.parse(one(port, '').stdout);
  assert.ok(a.n >= 1 && a.v);
  assert.doesNotMatch(fs2.readFileSync(f, 'utf8'), /hemlig|kod|127\.0/);
  const b = JSON.parse(one(port, 'ff._forgetProbe(u);').stdout);
  assert.deepEqual(b, { n: 0, v: a.v }, 'not read again');
  assert.ok(JSON.parse(one(port, '').stdout).n >= 1, 'forgotten: read again');
  fs2.rmSync(dir, { recursive: true, force: true });
});
