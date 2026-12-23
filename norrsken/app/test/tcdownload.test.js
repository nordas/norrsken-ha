'use strict';
/* Downloads when the only disk is a Time Capsule (smb_share): in parts on it, through a small buffer in memory, and
 * nothing but the list on Home Assistant's own disk. The Time Capsule is a folder (fake-smbclient.js). */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'nsk-tcdl-'));
const MEDIA = path.join(TMP, 'media');
const SHARE = path.join(TMP, 'share');
const DATA = path.join(TMP, 'data');
const STAGE = fs.existsSync('/dev/shm') ? fs.mkdtempSync('/dev/shm/nsk-tcdl-') : path.join(TMP, 'stage'); // memory, as in Home Assistant
for (const d of [MEDIA, SHARE, DATA]) fs.mkdirSync(d, { recursive: true });
Object.assign(process.env, {
  SMBCLIENT_PATH: path.join(__dirname, 'fake-smbclient.js'), FAKE_SMB_ROOT: SHARE, FAKE_SMB_PASS: 'x y', NSK_SMB_SHARE: '//192.168.1.5/Data', NSK_SMB_PASS: 'x y',
  DATA_DIR: DATA, NSK_DL_STAGE_DIR: STAGE, NSK_DL_PART: String(64 << 10), NSK_DL_LAG: '60000', NSK_DL_MAX_MB: '0.6', NSK_DL_PLAY_MB: '0.4', NSK_TC_GRACE_MS: '1500', PORT: '0', NSK_SETUP_OPEN: '1',
});
for (const k of ['NSK_STORAGE_DIR', 'NSK_PAUSE_DIR', 'SUPERVISOR_TOKEN', 'NSK_SMB_USER', 'NSK_SMB_DIR']) delete process.env[k];
const mock = require('./mock-provider').create({ mediaDir: MEDIA });
const tcfile = require('../lib/tcfile');
const smb = require('../lib/smb');
let base = '';
let app;

const get = async (p, opts) => { const r = await fetch(base + p, opts); const ct = r.headers.get('content-type') || ''; return { status: r.status, headers: r.headers, json: ct.includes('json') ? await r.json() : null, buf: ct.includes('json') ? null : Buffer.from(await r.arrayBuffer()) }; };
const post = (p, body) => get(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
async function until(fn, ms = 30000) { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('timeout waiting'); await new Promise(ok => setTimeout(ok, 100)); } }
const find = async (id) => (await get('/api/downloads?profile=p1')).json.items.find(x => x.id === id);
const ended = (id) => until(async () => { const i = await find(id); return i && (i.status === 'done' || i.status === 'error') && i; });
const remote = () => { try { return fs.readdirSync(path.join(SHARE, 'Norrsken', 'downloads')); } catch (_) { return []; } };
const walk = (d) => fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]) : [];
// every picture and every sound sample, decoded: the same film whatever the container looks like
const md5 = (f) => String(spawnSync('ffmpeg', ['-v', 'error', '-i', f, '-map', '0:v:0', '-map', '0:a:0', '-f', 'streamhash', '-hash', 'md5', '-'], { maxBuffer: 1e7 }).stdout).trim();

before(async () => {
  const ff = (args) => { const r = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { cwd: MEDIA }); assert.equal(r.status, 0, String(r.stderr)); };
  const V = ['-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=25'];
  const A = ['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000'];
  ff([...V, ...A, ...A, '-map', '0', '-map', '1', '-map', '2', '-t', '20', '-c:v', 'libx264', '-preset', 'ultrafast', '-b:v', '2M', '-bf', '2', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart', 'movie.mp4']);
  const prov = await mock.listen();
  app = require('../server');
  await new Promise(ok => app.server.listen(0, '127.0.0.1', ok));
  base = 'http://127.0.0.1:' + app.server.address().port;
  await post('/api/setup', { source: 'xtream', xtream: { server: prov, username: 'demo', password: mock.PASS }, profiles: [{ id: 'p1', name: 'Oskar' }] });
  await until(async () => { const s = (await get('/api/status')).json; return s.ready && !s.loading && s; });
  await smb.check(true);
});
after(async () => { if (app.server.closeAllConnections) app.server.closeAllConnections(); app.server.close(); await mock.close(); fs.rmSync(STAGE, { recursive: true, force: true }); fs.rmSync(TMP, { recursive: true, force: true }); setTimeout(() => process.exit(0), 200).unref(); });

test('a film goes to the Time Capsule in parts; Home Assistant\'s disk only gets the list', async () => {
  const st = (await get('/api/downloads?profile=p1')).json.storage;
  assert.equal(st.to, 'tc');
  assert.equal(st.toErr, '');
  assert.ok(st.freeGb > 0, 'the room on the Time Capsule is shown');
  await post('/api/downloads?profile=p1', { type: 'movie', id: '1002', ext: 'mp4', title: 'Fjällräddarna' });
  const x = await ended('movie-1002');
  assert.equal(x.status, 'done', x.err);
  assert.equal(remote().length, 1);
  const files = fs.readdirSync(path.join(SHARE, 'Norrsken', 'downloads', remote()[0])).sort();
  assert.ok(files.includes('head.bin') && files.length > 20, 'many parts: ' + files.length);
  const size = files.reduce((n, f) => n + fs.statSync(path.join(SHARE, 'Norrsken', 'downloads', remote()[0], f)).size, 0);
  assert.equal(size, x.bytes);
  assert.deepEqual(walk(path.join(DATA, 'downloads')).map(f => path.basename(f)), ['index.json']);
  assert.ok(fs.statSync(path.join(DATA, 'downloads', 'index.json')).size < 5000);
  assert.deepEqual(walk(STAGE), [], 'and nothing is left in memory');
});

test('what comes back is an ordinary MP4, index first, picture and sound untouched; any range can be asked for', async () => {
  const x = await find('movie-1002');
  const whole = await get('/dl/' + x.file);
  assert.equal(whole.status, 200);
  assert.equal(whole.buf.length, x.bytes);
  const order = require('../lib/mp4head').boxes(whole.buf, 0, whole.buf.length).map(b => b.type);
  assert.deepEqual(order, ['ftyp', 'moov', 'mdat']);
  const f = path.join(TMP, 'back.mp4');
  fs.writeFileSync(f, whole.buf);
  const want = md5(path.join(MEDIA, 'movie.mp4'));
  assert.match(want, /MD5|md5/);
  assert.equal(md5(f), want);
  const n = whole.buf.length;
  for (const [a, z] of [[0, 1], [0, n - 1], [n - 10, n - 1], [65000, 200000], [Math.floor(n / 2), Math.floor(n / 2) + 70000]]) {
    const r = await get('/dl/' + x.file, { headers: { Range: 'bytes=' + a + '-' + z } });
    assert.equal(r.status, 206);
    assert.equal(r.headers.get('content-range'), 'bytes ' + a + '-' + z + '/' + n);
    assert.ok(r.buf.equals(whole.buf.subarray(a, z + 1)), a + '-' + z);
  }
  // several at once, as Safari does
  const many = await Promise.all([0, 1, 2, 3, 4, 5].map(i => get('/dl/' + x.file, { headers: { Range: 'bytes=' + i * 300000 + '-' + (i * 300000 + 250000) } })));
  many.forEach((r, i) => assert.ok(r.buf.equals(whole.buf.subarray(i * 300000, Math.min(n, i * 300000 + 250001)))));
  // (a part is let go when its stream has closed, a moment after the last byte)
  for (let i = 0; i < 40 && [...tcfile._cache.values()].some(c => c.refs); i++) await new Promise(ok => setTimeout(ok, 50));
  assert.ok([...tcfile._cache.values()].every(c => c.refs === 0), 'nothing is held after the answers');
  assert.ok([...tcfile._cache.values()].reduce((m, c) => m + c.size, 0) <= 0.4e6 + 5 * tcfile._part, 'the memory for playing stays small');
  // (parts read ahead may still be on their way)
  for (let i = 0; i < 60; i++) { tcfile.idle(-1); if (!walk(STAGE).length) break; await new Promise(ok => setTimeout(ok, 50)); }
  assert.deepEqual(walk(STAGE), [], 'and is given back');
});

test('it plays from the Time Capsule with its sound tracks; when the Time Capsule is away, from the provider', async () => {
  const s = (await get('/api/stream/movie/1002?profile=p1&caps=h264,aac')).json;
  assert.equal(s.downloaded, true);
  assert.equal(s.probe.audio.length, 2);
  assert.ok(Math.abs(s.probe.dur - 20) < 1, 'length ' + s.probe.dur);
  process.env.FAKE_SMB_DOWN = '1';
  try {
    tcfile.idle(-1);
    assert.equal((await get(s.sources[0].url.replace(/^https?:\/\/[^/]+/, ''))).status, 503, 'a player that already has the address is told at once');
    await smb.check(true);
    assert.ok(!(await get('/api/stream/movie/1002?profile=p1&caps=h264,aac')).json.downloaded);
    assert.match((await get('/api/downloads?profile=p1')).json.storage.toErr, /Time Capsule svarar inte/);
    await post('/api/downloads/movie-1002/delete');
    assert.equal(remote().length, 1, 'it cannot be removed now');
  } finally { delete process.env.FAKE_SMB_DOWN; await smb.check(true); }
  assert.equal(await find('movie-1002'), undefined);
  assert.equal(JSON.parse(fs.readFileSync(path.join(DATA, 'downloads', 'index.json'), 'utf8')).trash.length, 1, 'remembered');
  await until(async () => { await require('../lib/downloads')._tidy(); return !remote().length; }); // every five minutes by itself
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(DATA, 'downloads', 'index.json'), 'utf8')).trash, []);
});

test('a new stream does not throw away a film that only has its last parts left to write', async () => {
  const dl = require('../lib/downloads');
  const real = smb.put;
  let go;
  const gate = new Promise(ok => { go = ok; });
  smb.put = async (d, names, dir) => { if (names.includes('head.bin')) await gate; return real(d, names, dir); };
  dl.configure({ busy: () => false });
  try {
    await post('/api/downloads?profile=p1', { type: 'movie', id: '1006', ext: 'mp4', title: 'Nästan klar' });
    await until(() => walk(STAGE).some(f => f.endsWith('head.bin')));
    assert.equal(dl.active(), 0, 'it does not use the provider any more');
    assert.equal(dl.yieldTo('test'), 0);
  } finally { go(); smb.put = real; }
  assert.equal((await ended('movie-1006')).status, 'done');
  await post('/api/downloads/movie-1006/delete');
  await until(async () => { await dl._tidy(); return !remote().length; });
});

test('ffmpeg is held while the Time Capsule is slow: the buffer never grows past its share', async () => {
  const big = path.join(TMP, 'big.mp4');
  assert.equal(spawnSync('ffmpeg', ['-v', 'error', '-y', '-stream_loop', '5', '-i', path.join(MEDIA, 'movie.mp4'), '-c', 'copy', big]).status, 0);
  const real = smb.put;
  let calls = 0;
  smb.put = async (...a) => { calls++; await new Promise(ok => setTimeout(ok, 60)); return real(...a); };
  try {
    const w = new tcfile.Writer('test-slow');
    const proc = require('child_process').spawn('ffmpeg', ['-v', 'error', '-i', big, '-map', '0', '-c', 'copy', '-movflags', '-faststart', '-f', 'mp4', '-y', w.file]);
    let held = 0;
    const kill = proc.kill.bind(proc);
    proc.kill = (s) => { if (s === 'SIGSTOP') held++; return kill(s); };
    w.follow(proc, () => proc.kill('SIGKILL'));
    await new Promise(ok => proc.on('close', ok));
    const t = await w.finish(null);
    assert.ok(held >= 1 && calls > 3, 'held ' + held + ' times');
    assert.ok(w.peak < 25e6 && w.peak < t.size * 0.8, 'at most ' + Math.round(w.peak / 1e3) + ' kB of ' + Math.round(t.size / 1e3) + ' in memory');
    const parts = [];
    for await (const b of await tcfile.read(t, 0, t.size - 1)) parts.push(b);
    const f = path.join(TMP, 'slow.mp4');
    fs.writeFileSync(f, Buffer.concat(parts));
    assert.equal(md5(f), md5(big));
    assert.ok(await tcfile.remove('test-slow'));
  } finally { smb.put = real; }
});

test('a Time Capsule that goes away in the middle ends the download with the reason, and nothing half is left', async () => {
  const before = remote();
  const w = new tcfile.Writer('test-gone');
  const proc = require('child_process').spawn('ffmpeg', ['-v', 'error', '-re', '-i', path.join(MEDIA, 'movie.mp4'), '-map', '0', '-c', 'copy', '-movflags', '-faststart', '-f', 'mp4', '-y', w.file]);
  const why = new Promise(ok => w.follow(proc, ok));
  await until(() => remote().includes('test-gone'));
  process.env.FAKE_SMB_DOWN = '1';
  try { assert.match(await why, /Time Capsule svarar inte/); } finally { delete process.env.FAKE_SMB_DOWN; }
  w.release(); proc.kill('SIGKILL');
  await w.stop();
  assert.equal(fs.existsSync(path.join(STAGE, 'test-gone')), false);
  assert.ok(await tcfile.remove('test-gone'));
  assert.deepEqual(remote(), before);
});

test('in Home Assistant without any disk to save on, a download is refused: never its own disk', () => {
  const run = (env) => JSON.parse(spawnSync(process.execPath, ['-e', "const s=require('../lib/storage');console.log(JSON.stringify({to:s.downloadTo(),i:s.info()}))"], { cwd: __dirname, env: { ...process.env, ...env } }).stdout.toString().split('\n').find(l => l.startsWith('{')));
  const none = run({ SUPERVISOR_TOKEN: 'x', NSK_SMB_SHARE: '' });
  assert.equal(none.to, 'none');
  assert.match(none.i.toErr, /Inget sparas i Home Assistant/);
  assert.equal(run({ SUPERVISOR_TOKEN: 'x' }).to, 'tc');
  const disk = fs.mkdtempSync(path.join(TMP, 'disk-'));
  assert.equal(run({ SUPERVISOR_TOKEN: 'x', NSK_STORAGE_DIR: disk }).to, 'dir', 'a mounted network disk goes first');
});

test('the index of a film over 4 GB, or just under, gets 64-bit addresses that point where the picture is', () => {
  const { head, boxes } = require('../lib/mp4head');
  const b = (type, body) => { const h = Buffer.alloc(8); h.writeUInt32BE(8 + body.length, 0); h.write(type, 4, 'latin1'); return Buffer.concat([h, body]); };
  const table = (...v) => { const t = Buffer.alloc(8 + v.length * 4); t.writeUInt32BE(v.length, 4); v.forEach((x, i) => t.writeUInt32BE(x, 8 + i * 4)); return b('stco', t); };
  const moov = b('moov', Buffer.concat([b('mvhd', Buffer.alloc(20)), b('trak', b('mdia', b('minf', b('stbl', table(48, 1000, 4294967290)))))]));
  const ftyp = b('ftyp', Buffer.alloc(24));
  const out = head(ftyp, moov, 48, 4294970000);
  const at = out.indexOf('co64') + 4;
  const n = out.readUInt32BE(at + 4);
  assert.equal(n, 3);
  const got = [0, 1, 2].map(i => Number(out.readBigUInt64BE(at + 8 + i * 8)) - out.length);
  assert.deepEqual(got, [0, 952, 4294967242]);
  assert.equal(Number(out.readBigUInt64BE(out.length - 8)), 4294970016);
  assert.throws(() => boxes(Buffer.from('0000ffff6d6f6f76', 'hex'), 0, 8), /trasig/);
});
