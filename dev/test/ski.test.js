'use strict';
const test = require('node:test');
const assert = require('node:assert');
const sport = require('../lib/sport');

// the provider's real names (11 Dec 2026): the guide put the race on Viaplay Sport, it was sent on Viaplay Vinter
const mk = (id, n, epg = '', region = 'se') => ({ id, n, epg, region, cat: '597', t: 'live' });
const T = (h, m) => sport.stockholmTime(2026, 12, 11, h, m);
const chans = [
  mk('1', 'SVT 1 FHD', 'svt1.se'), mk('2', 'Viaplay Sport FHD', 'viaplaysport.se'), mk('3', 'Viaplay Sport HD', 'viaplaysport.se'),
  mk('4', 'Viaplay Vinter FHD [Live During Events Only]'), mk('5', 'Viaplay Vinter'),
  mk('6', '[Viapaly SE] (11/12) 15:45 Studio: Viaplay Vinter', '', ''), mk('7', '[Viapaly NO] (11/12) 15:45 Langrenn', '', ''),
  mk('8', '[Viapaly SE] (11/12) 09:00 Studio: Viaplay Vinter', '', ''), mk('9', 'Viaplay Event 55', '', ''),
];
const epg = { map: new Map([
  ['viaplaysport.se', [[T(16, 0), T(17, 30), 'FIS Längdåkning: Världscupen', 'Händelser från världscupen i längdskidåkning.']]],
  ['svt1.se', [[T(14, 5), T(15, 40), 'IBU Skidskytte: Världscupen', 'Sprint herrar']]],
]) };

test('ski world cup on Viaplay: the ad-free event channel first, then Viaplay Vinter live, the guide\'s channel last', () => {
  const m = sport.recToday('lulea', true, chans, epg, { now: T(16, 20) }).find(x => x.state === 'live');
  assert.ok(m, 'the race is found');
  assert.deepStrictEqual(m.chans.map(c => c.id), ['6', '4', '5', '2', '3']);
  assert.strictEqual(m.chName, 'Viaplay Vinter');
});

test('ski world cup on SVT stays on SVT', () => {
  const m = sport.recToday('lulea', true, chans, epg, { now: T(14, 30) }).find(x => x.state === 'live');
  assert.deepStrictEqual(m.chans.map(c => c.id), ['1']);
});
