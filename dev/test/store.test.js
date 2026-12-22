'use strict';
// What is saved must survive a power cut: a damaged file is replaced by its copy, never by "nothing saved".
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Store } = require('../lib/store');

const dirs = [];
const fresh = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'nsk-store-')); dirs.push(d); return d; };
test.after(() => dirs.forEach(d => fs.rmSync(d, { recursive: true, force: true })));

for (const [how, text] of [['empty', ''], ['cut off', '{"configured":tr'], ['only null', 'null'], ['gone', null]]) {
  test('settings and watching state come back from the copy when the file is ' + how, () => {
    const dir = fresh();
    const a = new Store(dir);
    a.config.configured = true;
    a.config.options.appName = 'Mitt';
    a.saveConfig();
    a.profileState('p1').progress['m:1'] = { pos: 100, dur: 500 };
    a.flush();
    for (const n of ['config.json', 'state.json']) if (text === null) fs.rmSync(path.join(dir, n)); else fs.writeFileSync(path.join(dir, n), text);
    const b = new Store(dir);
    assert.equal(b.config.configured, true);
    assert.equal(b.config.options.appName, 'Mitt');
    assert.equal(b.profileState('p1').progress['m:1'].pos, 100);
    // and the next save makes both whole again
    b.saveConfig();
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8')).configured, true);
  });
}

test('the first start has nothing saved, and a damaged file without a copy starts over', () => {
  const dir = fresh();
  assert.equal(new Store(dir).config.configured, false);
  fs.writeFileSync(path.join(dir, 'config.json'), '{');
  assert.equal(new Store(dir).config.configured, false);
});

test('the copy never keeps an older config (it may hold the account unencrypted), and a save leaves no half-written files', () => {
  const dir = fresh();
  const a = new Store(dir);
  a.config.xtream.password = 'gammalt-ord';
  a.saveConfig();
  a.config.xtream.password = 'nytt-ord';
  a.saveConfig();
  a.writeCache('epg', { x: 1 });
  for (const f of fs.readdirSync(dir)) assert.equal(fs.readFileSync(path.join(dir, f), 'utf8').includes('gammalt-ord'), false, f);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['cache-epg.json', 'config.json', 'config.json.bak']);
  assert.deepEqual(a.readCache('epg'), { x: 1 });
});
