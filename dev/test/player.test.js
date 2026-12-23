'use strict';
// The player's own rules for one provider connection, run without a browser: the real player.js with a stand-in page.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const posts = [];
let alive = () => Promise.resolve({ done: false });
const NS = {
  api: { post: (u) => { posts.push(u); return /alive$/.test(u) ? alive() : Promise.resolve({}); }, get: () => Promise.resolve({}) },
  h: () => ({}), icon() {}, diag() {}, toast() {}, pq: () => '', iosNative: () => true, epgFor() {},
};
const ctx = { window: { NS }, NS, console, setTimeout: (f) => setImmediate(f), clearTimeout() {}, setInterval: () => 1, clearInterval() {}, document: {}, navigator: {} };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, '../public/js/player.js'), 'utf8'), ctx);
const settle = async () => { for (let i = 0; i < 80; i++) await new Promise(ok => setImmediate(ok)); };
const gone = (taken) => () => Promise.reject(Object.assign(new Error('slut'), { status: 404, data: { taken } }));
const stops = () => posts.filter(u => /stop$/.test(u)).length;

function player() {
  posts.length = 0;
  const p = Object.create(NS.Player.prototype);
  Object.assign(p, { live: true, item: { id: '108', t: 'live' }, sources: [{}, {}], si: 0, played: true, plays: [], starts: 0, recs: 0, tshift: { ios: true, mode: 'rec', id: 'x', url: 'u' },
    teardown() {}, buffering() {}, showOsd() {}, paintTshift() {}, saveProgress() {}, snapFrame() {},
 play(i) { this.plays.push(i.id); }, startSource() { this.starts++; }, startRec() { this.recs++; } });
  // the real showError, with only its drawing left out
  p.errEl = { appendChild() {}, classList: { add() {}, remove() {} } };
  Object.defineProperty(p, 'err', { get() { return p.why; } });
  const real = p.showError;
  p.showError = function (w) { this.why = w; real.call(this, w); };
  return p;
}

test('another device took the connection: the player says so, takes nothing back and stays quiet', async () => {
  const p = player();
  alive = gone(true);
  p.recLost();
  p.recLost(); // two errors at once ask only once
  await settle();
  assert.equal(p.errShown, true);
  assert.equal(p.taken, true);
  assert.match(p.err, /annan enhet/);
  assert.equal(p.starts + p.recs, 0);
  assert.deepEqual(posts, ['api/pause/x/alive', 'api/pause/x/stop'], 'asked once, and let go of its own');
  p.onWatching({ recNow: true });
  p.onWatching({ matchOn: { title: 'Luleå – Färjestad', ch: { id: '101' } } });
  assert.deepEqual(p.plays, [], 'an answer from the server does not start it again');
});

test('the stream ended for another reason: it starts again by itself, a few times at most, and then lets go of the connection', async () => {
  let p = player();
  alive = gone(false);
  p.recLost();
  await settle();
  assert.equal(p.starts, 1);
  assert.equal(p.tshift, null);
  p = player();
  alive = () => Promise.resolve({ done: false });
  p.startRec = function () { this.recs++; setImmediate(() => this.recLost('Formatet stöds inte')); };
  p.recLost();
  await settle();
  assert.equal(p.recs, 4);
  assert.equal(p.err, 'Formatet stöds inte');
  assert.equal(p.tshift, null);
  assert.equal(stops(), 1, 'the server stops reading the channel');
});

test('something opened on top of live that passes through the server: its connection ends; a pause recording stays', () => {
  const p = player();
  p.video = { currentTime: 5 };
  p.cur = () => 0;
  p.deactivate();
  assert.equal(p.tshift, null);
  assert.equal(stops(), 1);
  const q = player();
  q.video = { currentTime: 5 };
  q.tshift = { mode: 'rec', id: 'y', url: 'u', playing: true };
  q.deactivate();
  assert.equal(q.tshift.pos, 5);
  assert.equal(stops(), 0);
});

test('during AirPlay too: once the error is on the screen nothing starts or holds a stream by itself', async () => {
  for (const [name, answer] of [['another device', gone(true)], ['gave up', () => Promise.resolve({ done: false })]]) {
    const p = player();
    p.airNative = true;
    p.startRec = function () { this.recs++; this.airNative = true; setImmediate(() => this.recLost()); };
    alive = answer;
    p.recLost();
    await settle();
    assert.equal(p.errShown, true, name);
    posts.length = 0;
    const starts = p.starts;
    p.airBack(); // the TV let go, or nobody picked one
    p.airLiveHls();
    await settle();
    assert.equal(p.starts, starts, name);
    assert.deepEqual(posts, [], name);
  }
});

test('a live stream made for AirPlay: taken by another device it says so; leaving the player ends it', async () => {
  let p = player();
  Object.assign(p, { tshift: null, airNative: true, airPause: 'a1' });
  alive = gone(true);
  p.airLost();
  await settle();
  assert.equal(p.taken, true);
  assert.equal(p.starts, 0);
  p = player();
  Object.assign(p, { tshift: null, airNative: true, airPause: 'a2', video: {}, cur: () => 0 });
  p.deactivate();
  assert.deepEqual(posts, ['api/pause/a2/stop']);
});

test('behind an error nothing starts a stream, whichever way it comes; "Försök igen" does', async () => {
  const P = NS.Player.prototype;
  const p = player();
  Object.assign(p, { tshift: { mode: 'rec', ios: true, id: 'z', url: 'u' }, video: { paused: true }, livePausedAt: 1 });
  p.showError('fel');
  posts.length = 0;
  let began = 0;
  p.iosLive = () => { began++; };
  P.startSource.call(p, 0);
  P.startRec.call(p, 0);
  p.recLost();
  p.freezeLive();
  p.onEnded();
  await settle();
  assert.equal(began + p.recs, 0);
  assert.deepEqual(posts, []);
  delete p.startSource; // the real one
  p.retry();
  assert.equal(p.errShown, false);
  assert.equal(began, 1);
});

test('another channel during AirPlay ends the stream that was made for the TV', () => {
  const p = player();
  Object.assign(p, { tshift: null, airNative: true, airPause: 'a9', iosLiveOff: true, video: { canPlayType: () => '', play() {} }, next() {} });
  NS.Player.prototype.startSource.call(p, 0);
  assert.deepEqual(posts, ['api/pause/a9/stop']);
  assert.equal(p.airPause, '');
});

test('another channel while the TV shows one made from a direct channel: the old stream ends, and no message about another device', async () => {
  const p = player();
  let ios = 0;
  Object.assign(p, { tshift: null, onTv: true, airNative: true, airPause: 'gammal', video: {}, iosLive() { ios++; } });
  NS.Player.prototype.startSource.call(p, 0);
  assert.deepEqual([ios, p.airPause], [1, '']);
  assert.deepEqual(posts, ['api/pause/gammal/stop']);
});

test('a press on AirPlay always tries, also right after a failed one; by itself at most once a minute', () => {
  const p = player();
  let tries = 0, picker = 0;
  Object.assign(p, { tshift: null, kind: 'ts', airNative: false, _airLiveAt: Date.now(), lanify: () => 'http://tv/x', video: { webkitShowPlaybackTargetPicker() { picker++; } } });
  const real = NS.api.post;
  NS.api.post = () => { tries++; return new Promise(() => {}); };
  try { p.airLiveHls(); assert.equal(tries, 0); p.airplay(); } finally { NS.api.post = real; }
  assert.deepEqual([tries, picker], [1, 1]);
});

test('behind the message that another device took over, this one holds no stream on the server', () => {
  const p = player();
  Object.assign(p, { airPause: 'a3' });
  p.takenOver();
  assert.deepEqual(posts.sort(), ['api/pause/a3/stop', 'api/pause/x/stop']);
  assert.equal(p.tshift, null);
});

test('an error while watching a pause recording: "Försök igen" goes on from the same place; live passed on lets go of the server', () => {
  const p = player();
  Object.assign(p, { tshift: { mode: 'rec', id: 'r', url: 'u', playing: true }, video: { currentTime: 600 }, at: -1,
    teardown() { this.video.currentTime = 0; }, startRec(t) { this.at = t; } }); // (as a real video: emptied, it is at 0)
  delete p.startSource;
  p.showError('fel');
  assert.equal(stops(), 0, 'the recording goes on');
  p.retry();
  assert.equal(p.at, 600);
  assert.equal(p.tshift.playing, true);
  const q = player();
  q.showError('fel');
  assert.equal(q.tshift, null);
  assert.deepEqual(posts, ['api/pause/x/stop']);
});

test('sharing a channel: moves over when asked, not while paused; a channel that dropped asks before it takes the connection back', async () => {
  const mk = (share) => {
    const p = player();
    Object.assign(p, { tshift: null, video: {} });
    NS.api.post = (u) => { posts.push(u); return Promise.resolve({ share }); };
    return p;
  };
  const real = NS.api.post;
  try {
    let p = mk(true);
    p.onWatching({ share: true });
    p.onWatching({ share: true });
    assert.equal(p.share, true);
    assert.equal(p.starts, 1);
    p = mk(true);
    p.livePausedAt = 1;
    p.onWatching({ share: true });
    assert.equal(p.starts, 0);
    p = mk(true);
    p.next('avbrott'); // the provider let go of it because another device opened the channel
    await settle();
    assert.deepEqual([p.share, p.si, p.starts], [true, 0, 1]);
    p = mk(false);
    p.next('avbrott');
    await settle();
    assert.deepEqual([!!p.share, p.si, p.starts], [false, 1, 1], 'nobody else: the next address, as before');
  } finally { NS.api.post = real; }
});

test('live leaves the server for the provider only when no other device shares the stream', async () => {
  const real = NS.api.post;
  try {
    for (const share of [true, false]) {
      const p = player();
      const out = [];
      NS.api.post = () => Promise.resolve({ share });
      p.goDirect(() => out.push('direct'), () => out.push('stay'));
      await settle();
      assert.deepEqual([out, !!p.iosLiveOff], [[share ? 'stay' : 'direct'], !share]);
    }
  } finally { NS.api.post = real; }
});

test('live through the server that is gone there starts again at once, but not while paused', async () => {
  const real = NS.api.post;
  try {
    NS.api.post = () => Promise.reject(Object.assign(new Error('slut'), { status: 404, data: { taken: false } }));
    for (const paused of [false, true]) {
      const p = player();
      Object.assign(p, { tshift: { mode: 'rec', ios: true, id: 'z.1', url: 'u' }, livePausedAt: paused ? 1 : 0 });
      let lost = 0;
      p.recLost = () => { lost++; };
      p.relayAlive(p.tshift);
      await settle();
      assert.deepEqual([lost, p.tshift.lost], [paused ? 0 : 1, true]);
    }
  } finally { NS.api.post = real; }
});

test('AirPlay stays with a picture: HLS from the server is chosen, a short "off" is not the end, a real one is', () => {
  const p = player();
  Object.assign(p, { live: false, onTv: true, si: 0, sources: [{ kind: 'file', direct: true }, { kind: 'file' }, { kind: 'remux' }] });
  p.airPick();
  assert.equal(p.si, 2);
  assert.equal(p.airList('/pause/ab/index.m3u8?v=77&edge=1'), '/pause/ab/live.m3u8?v=77');
  assert.equal(p.airList('/rx/play.m3u8?t=1'), '/rx/play.m3u8?t=1');
  const v = { webkitCurrentPlaybackTargetIsWireless: true };
  let backs = 0;
  Object.assign(p, { video: v, airNative: true, hls: null, kind: 'native', airBack() { backs++; } });
  const run = [];
  const old = ctx.setTimeout;
  ctx.setTimeout = (f) => { run.push(f); return 1; };
  try {
    p.airState(false); run.pop()(); // on again by then
    assert.deepEqual([backs, p.onTv], [0, true]);
    v.webkitCurrentPlaybackTargetIsWireless = false;
    p.airState(false); run.pop()();
    assert.deepEqual([backs, p.onTv], [1, false]);
  } finally { ctx.setTimeout = old; }
});
