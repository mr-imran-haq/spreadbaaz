'use strict';
const assert = require('assert');
const { Room, parseCard } = require('../game');

const C = (id) => parseCard(id);
let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  ok  ' + name); }
  catch (e) { console.error('FAIL  ' + name + '\n' + e.stack); process.exitCode = 1; }
}

function mkRoom() {
  const r = new Room('TEST1');
  for (const n of ['A', 'B', 'C', 'D']) r.addMember(n);
  r.phase = 'playing';
  r.round = 3;
  r.dealer = 3;
  return r;
}
function setup(r, hands, plays = [], broken = false) {
  r.hands = hands.map((h) => h.map(C));
  r.trick = { plays: plays.map(([seat, id]) => ({ seat, card: C(id) })), leader: plays.length ? plays[0][0] : 0, winner: null };
  r.trumpBroken = broken;
  r.turn = plays.length ? (plays[plays.length - 1][0] + 1) % 4 : 0;
  r.phase = 'playing';
}
const ids = (a) => a.cards.map((c) => c.r + c.s).sort();

console.log('Legal move rules');

test('leader cannot lead Trump until released', () => {
  const r = mkRoom();
  setup(r, [['5H', '9S', '3C'], [], [], []]);
  assert.deepStrictEqual(ids(r.analyze(0)), ['3C', '5H']);
});
test('leader with only Trump may lead it', () => {
  const r = mkRoom();
  setup(r, [['9S', '3S'], [], [], []]);
  assert.deepStrictEqual(ids(r.analyze(0)), ['3S', '9S']);
});
test('after Trump released, leader may lead Trump', () => {
  const r = mkRoom();
  setup(r, [['5H', '9S'], [], [], []], [], true);
  assert.strictEqual(r.analyze(0).cards.length, 2);
});
test('rule 5: must follow suit AND play higher (Love 5 -> must play 9 or above)', () => {
  const r = mkRoom();
  setup(r, [[], ['3H', '9H', '12H', '4D'], [], []], [[0, '5H']]);
  assert.deepStrictEqual(ids(r.analyze(1)), ['12H', '9H']);
});
test('follow suit but cannot beat -> any card of that suit', () => {
  const r = mkRoom();
  setup(r, [[], ['3H', '4H', '4D', '2S'], [], []], [[0, '9H']]);
  assert.deepStrictEqual(ids(r.analyze(1)), ['3H', '4H']);
});
test('void in led suit but holds Trump -> must trump', () => {
  const r = mkRoom();
  setup(r, [[], ['2S', '4D', '5C'], [], []], [[0, '14H']]);
  assert.deepStrictEqual(ids(r.analyze(1)), ['2S']);
});
test('rule 5: after someone trumped, player WITH led suit just follows suit (no need to beat)', () => {
  const r = mkRoom();
  setup(r, [[], [], ['3D', '10D', '7S'], []], [[0, '9D'], [1, '2S']]);
  assert.deepStrictEqual(ids(r.analyze(2)), ['10D', '3D']);
});
test('rule 5: void player must over-trump an earlier cut', () => {
  const r = mkRoom();
  setup(r, [[], [], [], ['2S', '5S', '9S', '4H']], [[0, '9D'], [1, '3S'], [2, '5D']]);
  assert.deepStrictEqual(ids(r.analyze(3)), ['5S', '9S']);
});
test('void player who cannot over-trump still must play a Trump', () => {
  const r = mkRoom();
  setup(r, [[], [], [], ['2S', '4H', '6C']], [[0, '9D'], [1, '13S'], [2, '5D']]);
  assert.deepStrictEqual(ids(r.analyze(3)), ['2S']);
});
test('rule 6: Trump Ace on the table -> everybody else plays ANY card', () => {
  const r = mkRoom();
  setup(r, [[], [], ['3D', '10D', '7S', '4C'], []], [[0, '2C'], [1, '14S']]);
  assert.strictEqual(r.analyze(2).cards.length, 4);
});
test('rule 8: no led suit and no Trump -> any card', () => {
  const r = mkRoom();
  setup(r, [[], ['4D', '6C', '8H'], [], []], [[0, '9S']]);
  assert.strictEqual(r.analyze(1).cards.length, 3);
});
test('Trump led: must follow with higher trump when possible', () => {
  const r = mkRoom();
  setup(r, [[], ['3S', '9S', '4H'], [], []], [[0, '7S']], true);
  assert.deepStrictEqual(ids(r.analyze(1)), ['9S']);
});

console.log('Trick winner & trump release');
test('lowest Trump beats the highest Love', () => {
  const r = mkRoom();
  setup(r, [['14H', '5C'], ['2S', '4C'], ['13H', '3C'], ['9H', '6C']]);
  r.turn = 0;
  const m = (s) => r.members.get(r.seats[s]);
  assert.strictEqual(r.play(m(0), '14H', 0), null);
  assert.strictEqual(r.play(m(1), '2S', 0), null);
  assert.strictEqual(r.play(m(2), '13H', 0), null);
  assert.strictEqual(r.play(m(3), '9H', 0), null);
  assert.strictEqual(r.trick.winner, 1);
  assert.strictEqual(r.tricksWon[1], 1);
  assert.strictEqual(r.trumpBroken, true);
});
test('highest of led suit wins when nobody trumps', () => {
  const r = mkRoom();
  setup(r, [['5H', '5C'], ['9H', '4C'], ['12H', '3C'], ['7H', '6C']]);
  const m = (s) => r.members.get(r.seats[s]);
  ['5H', '9H', '12H', '7H'].forEach((id, i) => assert.strictEqual(r.play(m(i), id, 0), null));
  assert.strictEqual(r.trick.winner, 2);
});
test('illegal card is rejected with a hint', () => {
  const r = mkRoom();
  setup(r, [['5H'], ['3H', '9H'], [], []], [[0, '5H']]);
  const e = r.play(r.members.get(r.seats[1]), '3H', 0);
  assert.ok(e && /higher/i.test(e), e);
});
test('cannot play out of turn', () => {
  const r = mkRoom();
  setup(r, [['5H'], ['3H'], [], []]);
  assert.ok(r.play(r.members.get(r.seats[1]), '3H', 0));
});

console.log('Scoring');
function scoreWith(call, tricks, opts = {}) {
  const r = mkRoom();
  Object.assign(r.settings, opts);
  r.round = 3;
  r.calls = [call, 2, 2, 2];
  r.tricksWon = [tricks, 0, 0, 0];
  return r.scoreRow(0).delta;
}
test('exact call = +call', () => assert.strictEqual(scoreWith(5, 5), 5));
test('1 extra trick = +call', () => assert.strictEqual(scoreWith(5, 6), 5));
test('fewer than call = -call', () => assert.strictEqual(scoreWith(5, 3), -5));
test('2+ extra tricks = -call (default)', () => assert.strictEqual(scoreWith(5, 7), -5));
test('2+ extra tricks = +call when penalty is off', () => assert.strictEqual(scoreWith(5, 9, { overLimit: false }), 5));
test('round 1 tricks count as points (default)', () => {
  const r = mkRoom(); r.round = 1; r.tricksWon = [4, 3, 3, 3];
  assert.strictEqual(r.scoreRow(0).delta, 4);
});
test('round 1 unscored when setting is off', () => {
  const r = mkRoom(); r.round = 1; r.settings.round1Points = false; r.tricksWon = [4, 3, 3, 3];
  assert.strictEqual(r.scoreRow(0).delta, 0);
});

console.log('Deal, flags, calls, reshuffle');
test('dealing gives 13 each, 52 unique, last card to the dealer', () => {
  const r = mkRoom();
  r.phase = 'shuffling'; r.dealer = 2;
  r.deal(0);
  assert.ok(r.hands.every((h) => h.length === 13));
  const all = r.hands.flat().map((c) => c.r + c.s);
  assert.strictEqual(new Set(all).size, 52);
});
test('flags: four aces / no trump / no honours / sideout', () => {
  const r = mkRoom();
  const fill = (a) => a;
  r.hands = [
    ['14S', '14H', '14C', '14D', '3S', '4S', '5S', '6S', '7S', '8S', '9S', '10S', '2S'],
    ['2H', '3H', '4H', '5H', '6H', '7H', '8H', '9H', '10H', '2C', '3C', '4C', '5C'],
    ['2D', '3D', '4D', '5D', '6D', '7D', '8D', '9D', '10D', '6C', '7C', '8C', '9C'],
    ['12S', '2H'.replace('2H', '13H'), '11C', '11D', '10C', '3D', '6S', '5S', '8D', '7D', '9S', '4D', '2D'],
  ].map((h) => h.map(C));
  r.computeFlags();
  const has = (t, seat) => r.flags.some((f) => f.type === t && f.seat === seat);
  assert.ok(has('fourAces', 0));
  assert.ok(has('noTrump', 1));
  assert.ok(has('noHonours', 1));
  assert.ok(has('noTrump', 2));
  assert.ok(has('sideout', 1));
  assert.ok(!has('fourAces', 3));
});
test('calls: need 13 total, min 2, reshuffle needs all 4 votes', () => {
  const r = mkRoom();
  r.round = 2; r.phase = 'calling'; r.dealer = 3; r.flags = [];
  const m = (s) => r.members.get(r.seats[s]);
  assert.ok(r.setCall(m(0), { value: 1 }));
  assert.ok(r.setCall(m(0), { value: 14 }));
  [2, 2, 2, 2].forEach((v, s) => assert.strictEqual(r.setCall(m(s), { value: v }), null));
  assert.strictEqual(r.phase, 'calling');
  assert.strictEqual(r.reshuffleReason(), 'lowcalls');
  [0, 1, 2].forEach((s) => r.voteReshuffle(m(s), true, 0));
  assert.strictEqual(r.phase, 'calling');
  r.voteReshuffle(m(3), true, 0);
  assert.strictEqual(r.phase, 'shuffling');
  assert.strictEqual(r.dealer, 0, 'dealer moves to the right-hand player');
  assert.strictEqual(r.round, 2);
});
test('total >= 13 starts the game; first lead is right of the dealer', () => {
  const r = mkRoom();
  r.round = 2; r.phase = 'calling'; r.dealer = 1; r.flags = [];
  const m = (s) => r.members.get(r.seats[s]);
  [4, 3, 3, 3].forEach((v, s) => r.setCall(m(s), { value: v }));
  assert.strictEqual(r.phase, 'reveal');
  r.startPlay();
  assert.strictEqual(r.turn, 2);
});
test('reshuffle is not available in round 1', () => {
  const r = mkRoom();
  r.round = 1; r.phase = 'calling';
  assert.strictEqual(r.reshuffleReason(), null);
});

console.log('Leaving & spectators');
test('leaving player is replaced by first spectator who inherits the hand', () => {
  const r = mkRoom();
  const s1 = r.addMember('Spec1');
  const s2 = r.addMember('Spec2');
  assert.strictEqual(s1.seat, null);
  setup(r, [['5H', '6H'], ['3H'], ['4H'], ['2H']]);
  r.scores = [7, 1, 2, 3];
  const leaver = r.members.get(r.seats[0]);
  r.removeMember(leaver.pid, 'left');
  assert.strictEqual(s1.seat, 0);
  assert.strictEqual(s2.seat, null);
  assert.strictEqual(r.hands[0].length, 2);
  assert.strictEqual(r.scores[0], 7);
  assert.ok(!r.paused());
});
test('no spectator -> seat empty, game paused until a newcomer joins', () => {
  const r = mkRoom();
  setup(r, [['5H'], ['3H'], ['4H'], ['2H']]);
  r.removeMember(r.seats[2], 'left');
  assert.ok(r.paused());
  const n = r.addMember('Newbie');
  assert.strictEqual(n.seat, 2);
  assert.ok(!r.paused());
});
test('host passes on when host leaves', () => {
  const r = mkRoom();
  const first = r.hostPid;
  r.removeMember(first, 'left');
  assert.ok(r.hostPid && r.hostPid !== first);
});
test('duplicate names get a number', () => {
  const r = mkRoom();
  const m = r.addMember('A');
  assert.notStrictEqual(m.name, 'A');
});

console.log(`\n${passed} tests passed`);
