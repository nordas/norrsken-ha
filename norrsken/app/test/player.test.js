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
    showError(w) { this.errShown = true; this.err = w; }, play(i) { this.plays.push(i.id); }, startSource() { this.starts++; }, startRec() { this.recs++; } });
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
  assert.equal(posts.length, 1);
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
