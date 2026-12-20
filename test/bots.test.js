'use strict';
// Full-match simulation: 4 bots + 2 spectators over real WebSockets. One bot leaves mid-game.
process.env.SPEED = '40';
process.env.PORT = '3911';
const WebSocket = require('ws');
const assert = require('assert');
const { server } = require('../server');

const URL = 'ws://localhost:3911/ws';
function client(name) {
  const c = { name, state: null, chat: [], errors: [], illegal: 0, ws: new WebSocket(URL) };
  c.send = (o) => c.ws.readyState === 1 && c.ws.send(JSON.stringify(o));
  c.ws.on('message', (raw) => {
    const m = JSON.parse(raw);
    if (m.t === 'welcome') c.code = m.code;
    if (m.t === 'state') { c.state = m.s; c.react && c.react(m.s); }
    if (m.t === 'chat') c.chat.push(m.msg);
    if (m.t === 'error') c.errors.push(m.message);
    if (m.t === 'left') c.left = true;
  });
  c.open = new Promise((r) => c.ws.on('open', r));
  return c;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function bot(c, opts = {}) {
  let lastKey = '';
  c.react = (s) => {
    if (c.left || s.you.seat === null) return;
    const seat = s.you.seat;
    const key = [s.phase, s.round, s.turn, s.trick.plays.length, s.hand.length, s.seats[seat].locked, s.reshuffle.votes.length].join('|');
    if (key === lastKey) return; lastKey = key;
    setTimeout(() => {
      if (c.left) return;
      if (s.phase === 'await_shuffle') c.send({ t: 'shuffle' });
      else if (s.phase === 'calling') {
        if (s.reshuffle.reason && !s.reshuffle.votes.includes(seat)) c.send({ t: 'reshuffle', on: true });
        if (!s.seats[seat].locked) { const rk = (x) => parseInt(x.slice(0, -1), 10); const strong = s.hand.filter((x) => rk(x) >= 13 || (x.endsWith('S') && rk(x) >= 9)).length; c.send({ t: 'call', value: process.env.CALLLOW ? 2 : c.name === 'Bot3' && strong >= 2 ? 8 : Math.max(2, Math.min(6, strong)), locked: true }); }
        else if (s.callTotal < 13 && s.seats.every((x) => x.locked)) {
          const from = (seat + 1) % 4;
          if ((c.name === 'Host' || c.name === 'Bot1') && s.seats[from].call + 1 <= 13) c.send({ t: 'buy', from });
          else c.send({ t: 'call', value: Math.max(s.seats[seat].call, 6), locked: true });
        }
      } else if (s.phase === 'playing' && s.turn === seat && s.legal.length) {
        const rk = (x) => parseInt(x.slice(0, -1), 10); const mineT = s.seats[seat].tricks, want = (s.round === 1) ? 99 : s.seats[seat].call; const sorted = s.legal.slice().sort((a, b) => (a.endsWith('S') - b.endsWith('S')) || rk(a) - rk(b)); const pick = mineT < want ? sorted[sorted.length - 1] : sorted[0];
        c.send({ t: 'play', card: pick });
      } else if (s.phase === 'hand_end') c.send({ t: 'continue' });
    }, 2);
  };
}

(async () => {
  await new Promise((r) => server.listening ? r() : server.on('listening', r));
  const host = client('Host'); await host.open;
  host.send({ t: 'create', name: 'Host' });
  await sleep(150);
  const code = host.code; assert.ok(code, 'room code');
  const mk = async (n) => { const c = client(n); await c.open; c.send({ t: 'join', name: n, code }); return c; };
  const b1 = await mk('Bot1'), b2 = await mk('Bot2'), b3 = await mk('Bot3');
  const s1 = await mk('Spec1'), s2 = await mk('Spec2');
  await sleep(250);
  assert.strictEqual(host.state.seats.filter((s) => !s.empty).length, 4);
  assert.strictEqual(host.state.spectators.length, 2, 'two spectators');
  assert.strictEqual(s1.state.hand.length, 0, 'spectator sees no cards');

  // private-info check: nobody ever receives another seat's cards
  host.send({ t: 'settings', target: 14, overLimit: process.env.OVER === '1' });
  [host, b1, b2, b3].forEach((c) => bot(c));
  b1.send({ t: 'chat', text: 'hello table' }); s1.send({ t: 'chat', text: 'spectator here' });
  await sleep(100);
  host.send({ t: 'start' });

  let leftDone = false, rounds = 0, maxRound = 0, sawReshuffle = false, sawSideout = false;
  const start = Date.now();
  while (Date.now() - start < 120000) {
    await sleep(40);
    const s = host.state;
    if (!s) continue;
    maxRound = Math.max(maxRound, s.round);
    if (s.lastBuy) host.maxBuy = Math.max(host.maxBuy || 0, s.lastBuy.id);
    if (s.reshuffle.reason) sawReshuffle = true;
    if (s.flags.some((f) => f.type === 'sideout')) sawSideout = true;
    // privacy: seats expose only counts
    for (const seat of s.seats) assert.ok(!('hand' in seat));
    // mid-game: Bot2 leaves while playing round 3 -> Spec1 must take the seat
    if (!leftDone && s.round >= 2 && s.phase === 'playing' && s.trick.plays.length === 1) {
      const botSeat = b2.state.you.seat;
      const handBefore = b2.state.hand.slice();
      b2.send({ t: 'leave' });
      leftDone = true;
      await sleep(250);
      assert.strictEqual(s1.state.you.seat, botSeat, 'first spectator inherits seat');
      assert.ok(s1.state.hand.every((x) => handBefore.includes(x)) && s1.state.hand.length >= handBefore.length - 1, 'inherits cards');
      assert.ok(s1.state.spectators.length === 1 && s1.state.spectators[0].name === 'Spec2');
      bot(s1); s1.react(s1.state);
    }
    if (s.phase === 'match_end') break;
  }
  const f = host.state;
  if (f.phase !== 'match_end') console.log('TURN',f.turn,f.seats.map(x=>x.name+':'+x.cards),'plays',JSON.stringify(f.trick.plays),'cl',[host,b1,b3,s1].map(c=>c.name+':'+(c.state&&c.state.you.seat)+':'+(c.state&&c.state.legal.join(','))+':'+c.errors.slice(-2).join('/')).join(' | '));console.log(JSON.stringify({ph:f.phase,round:f.round,calls:f.seats.map(x=>[x.call,x.locked]),total:f.callTotal,rs:f.reshuffle,flags:f.flags,scores:f.seats.map(x=>x.score),paused:f.paused,hist:f.history.slice(-3).map(h=>h.rows.map(r=>r.delta))}));
  assert.strictEqual(f.phase, 'match_end', 'match must finish; phase=' + f.phase + ' round=' + f.round);
  assert.ok(leftDone, 'leave scenario executed');
  const maxScore = Math.max(...f.seats.map((s) => s.score));
  assert.ok(maxScore >= f.settings.target, 'winner reached target ' + maxScore);
  assert.strictEqual(f.seats[f.winner].score, maxScore);
  // history sums = scores
  const sums = [0, 0, 0, 0];
  f.history.forEach((h) => h.rows.forEach((r) => (sums[r.seat] += r.delta)));
  assert.deepStrictEqual(sums, f.seats.map((s) => s.score), 'history adds up to totals');
  // independent re-check of every score row against the written rules
  let bonusRows = 0;
  f.history.forEach((h) => h.rows.forEach((r) => {
    let want;
    if (h.round === 1) want = r.tricks;
    else if (r.call >= 8 && (r.tricks === r.call || r.tricks === r.call + 1)) { want = 13; bonusRows++; assert.strictEqual(r.bonus, true); }
    else if (r.tricks < r.call) want = -r.call;
    else if (r.tricks >= r.call + 2) want = f.settings.overLimit ? -r.call : r.call;
    else want = r.call;
    assert.strictEqual(r.delta, want, `round ${h.round} seat ${r.seat} call ${r.call} won ${r.tricks}`);
  }));
  console.log(`  ok  every score row matches the rules (bonus rows: ${bonusRows}, purchases seen: ${host.maxBuy || 0})`);
  if (process.env.CALLLOW) assert.ok(host.maxBuy >= 5, 'buying path exercised');
  // every hand: tricks total 13
  f.history.forEach((h) => assert.strictEqual(h.rows.reduce((a, r) => a + r.tricks, 0), 13));
  // calls >= 13 in rounds >= 2
  f.history.filter((h) => h.round >= 2).forEach((h) => assert.ok(h.rows.reduce((a, r) => a + r.call, 0) >= 13));
  assert.ok(host.chat.some((m) => m.text === 'spectator here'), 'spectator chat reaches players');
  console.log(`  ok  full match finished: ${f.history.length} rounds, winner ${f.seats[f.winner].name} with ${maxScore}`);
  { const cnt = {}; [host, b1, b3, s1].forEach((c) => c.errors.forEach((e) => (cnt[e] = (cnt[e] || 0) + 1))); console.log('  errors:', JSON.stringify(cnt)); }
  console.log(`  ok  reshuffle offered: ${sawReshuffle}, sideout seen: ${sawSideout}, bad-move errors: ${[host, b1, b3, s1].reduce((a, c) => a + c.errors.filter((e) => !/calling phase|turn|Not your time/.test(e)).length, 0)}`);

  // new game keeps everyone, resets scores & chat
  host.send({ t: 'newgame' });
  await sleep(200);
  assert.strictEqual(host.state.phase, 'lobby');
  assert.ok(host.state.seats.every((s) => s.score === 0 && !s.empty));
  assert.strictEqual(host.state.history.length, 0);
  console.log('  ok  new game resets to lobby with same players');
  console.log('\nbots test passed');
  process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
