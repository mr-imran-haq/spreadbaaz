'use strict';
/**
 * Spreadbaaz - game engine (pure logic, no network code).
 *
 * Suits : S = Trump (Pan / spade), H = Love (heart), C = Chira (club), D = Dice (diamond)
 * Ranks : 14 = A (strongest) ... 2 (weakest)
 * Seats : 0..3. The "dan side" (right-hand) player of seat X is seat (X + 1) % 4.
 */
const crypto = require('crypto');

const SPEED = Math.max(1, Number(process.env.SPEED) || 1); // test multiplier
const DUR = {
  shuffle: 2300 / SPEED,
  deal: 3600 / SPEED,
  reveal: 1800 / SPEED,
  trickEnd: 2000 / SPEED,
  handEnd: 22000 / SPEED,
};
const SUITS = ['S', 'H', 'C', 'D'];
const SUIT_LABEL = { S: 'Trump (Pan)', H: 'Love', C: 'Chira', D: 'Dice' };
const MIN_CALL = 2;
const MAX_CALL = 13;
const CALL_NEEDED = 13;
const DEFAULT_TARGET = 29;
const BONUS_MIN_CALL = 8;   // call 8+ and win call or call+1 => bonus
const BONUS_POINTS = 13;

const rankLabel = (r) => ({ 11: 'J', 12: 'Q', 13: 'K', 14: 'A' }[r] || String(r));
const cardId = (c) => `${c.r}${c.s}`;

function parseCard(id) {
  if (typeof id !== 'string' || !/^(?:[2-9]|1[0-4])[SHCD]$/.test(id)) return null;
  return { r: parseInt(id.slice(0, -1), 10), s: id.slice(-1) };
}
function newDeck() {
  const d = [];
  for (const s of SUITS) for (let r = 2; r <= 14; r++) d.push({ r, s });
  return d;
}
function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
function sortHand(h) {
  const order = { S: 0, H: 1, C: 2, D: 3 };
  return h.sort((a, b) => order[a.s] - order[b.s] || b.r - a.r);
}
function makeCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  for (let i = 0; i < 5; i++) s += chars[crypto.randomInt(chars.length)];
  return s;
}
function cleanName(raw) {
  let n = String(raw == null ? '' : raw)
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (n.length > 16) n = n.slice(0, 16).trim();
  return n;
}

class Room {
  constructor(code) {
    this.code = code;
    this.createdAt = Date.now();
    this.settings = { target: DEFAULT_TARGET, overLimit: true, round1Points: true };
    this.members = new Map(); // pid -> member
    this.seats = [null, null, null, null]; // pid per seat
    this.hostPid = null;
    this.chat = [];
    this.pendingChat = [];
    this.chatSeq = 0;
    this.dirty = true;
    this.lastTick = Date.now();
    this.lastActive = Date.now();
    this.phase = 'lobby';
    this.resetMatch();
  }

  /* ------------------------------------------------------------------ */
  /* helpers                                                            */
  /* ------------------------------------------------------------------ */
  touch() {
    this.dirty = true;
    this.lastActive = Date.now();
  }
  resetMatch() {
    this.round = 0;
    this.dealer = null;
    this.nextDealer = null;
    this.scores = [0, 0, 0, 0];
    this.history = [];
    this.winner = null;
    this.handResult = null;
    this.dealId = 0;
    this.shuffleId = 0;
    this.buyId = 0;
    this.until = 0;
    this.resetHand();
  }
  resetHand() {
    this.hands = [[], [], [], []];
    this.calls = [null, null, null, null];
    this.locked = [false, false, false, false];
    this.tricksWon = [0, 0, 0, 0];
    this.trick = { plays: [], leader: null, winner: null };
    this.turn = null;
    this.leader = null;
    this.trumpBroken = false;
    this.votes = new Set();
    this.flags = [];
    this.lastTrick = null;
    this.lastBuy = null;
  }
  paused() {
    return this.phase !== 'lobby' && this.seats.some((s) => s === null);
  }
  nameOf(seat) {
    const m = this.members.get(this.seats[seat]);
    return m ? m.name : 'Player ' + (seat + 1);
  }
  seatedCount() {
    return this.seats.filter(Boolean).length;
  }
  sys(text) {
    this.pushChat({ sys: true, text });
  }
  pushChat(m) {
    const msg = Object.assign({ id: ++this.chatSeq, ts: Date.now() }, m);
    this.chat.push(msg);
    if (this.chat.length > 250) this.chat.shift();
    this.pendingChat.push(msg);
    this.touch();
  }

  /* ------------------------------------------------------------------ */
  /* members, seats, leaving                                            */
  /* ------------------------------------------------------------------ */
  uniqueName(base) {
    let name = base || 'Player';
    const taken = new Set([...this.members.values()].map((m) => m.name.toLowerCase()));
    if (!taken.has(name.toLowerCase())) return name;
    for (let i = 2; i < 100; i++) {
      const cand = `${name.slice(0, 13)} ${i}`;
      if (!taken.has(cand.toLowerCase())) return cand;
    }
    return name + Math.floor(Math.random() * 999);
  }

  addMember(rawName) {
    const name = this.uniqueName(cleanName(rawName) || 'Player');
    const m = {
      pid: crypto.randomBytes(6).toString('hex'),
      token: crypto.randomBytes(16).toString('hex'),
      name,
      seat: null,
      joinedAt: Date.now(),
      connected: true,
      offlineSince: 0,
      ws: null,
    };
    this.members.set(m.pid, m);
    const free = this.seats.indexOf(null);
    if (free !== -1) {
      this.seats[free] = m.pid;
      m.seat = free;
      this.sys(`${name} joined the table`);
    } else {
      this.sys(`${name} is watching`);
    }
    if (!this.hostPid) this.hostPid = m.pid;
    this.touch();
    return m;
  }

  /** remove a member; first waiting spectator takes over the seat (with its cards, call and score) */
  removeMember(pid, why) {
    const m = this.members.get(pid);
    if (!m) return;
    this.members.delete(pid);
    const seat = m.seat;
    if (seat !== null) {
      this.seats[seat] = null;
      this.votes.delete(seat);
      const cand = this.nextSpectator();
      if (cand) {
        this.seats[seat] = cand.pid;
        cand.seat = seat;
        this.sys(`${m.name} ${why || 'left'}. ${cand.name} takes the seat`);
      } else {
        this.sys(`${m.name} ${why || 'left'}. Waiting for a new player…`);
      }
    } else {
      this.sys(`${m.name} left`);
    }
    if (this.hostPid === pid) this.hostPid = null;
    if (!this.hostPid) this.pickHost();
    this.touch();
  }
  nextSpectator() {
    const specs = [...this.members.values()].filter((x) => x.seat === null).sort((a, b) => a.joinedAt - b.joinedAt);
    return specs.find((x) => x.connected) || null;
  }
  pickHost() {
    const seated = this.seats.map((p) => this.members.get(p)).filter(Boolean);
    const h = seated.find((x) => x.connected) || seated[0] || [...this.members.values()][0];
    this.hostPid = h ? h.pid : null;
  }
  setConnected(pid, connected) {
    const m = this.members.get(pid);
    if (!m) return;
    m.connected = connected;
    m.offlineSince = connected ? 0 : Date.now();
    if (!connected && this.hostPid === pid) this.pickHost();
    this.touch();
  }

  /* ------------------------------------------------------------------ */
  /* actions (return an error string, or null on success)               */
  /* ------------------------------------------------------------------ */
  act(pid, type, d, now = Date.now()) {
    const m = this.members.get(pid);
    if (!m) return 'You are not in this room';
    d = d || {};
    const seat = m.seat;
    switch (type) {
      case 'settings': return this.setSettings(m, d);
      case 'start': return this.start(m);
      case 'shuffle': return this.doShuffleRequest(m, now);
      case 'call': return this.setCall(m, d);
      case 'reshuffle': return this.voteReshuffle(m, !!d.on, now);
      case 'buy': return this.buyCards(m, d);
      case 'play': return this.play(m, d.card, now);
      case 'continue': return this.continueHand(m);
      case 'newgame': return this.newGame(m);
      case 'leave': this.removeMember(pid, 'left'); return null;
      default: return seat === null ? null : 'Unknown action';
    }
  }

  setSettings(m, d) {
    if (this.phase !== 'lobby') return 'Settings can only be changed in the lobby';
    if (m.pid !== this.hostPid) return 'Only the room creator can change settings';
    if (d.target !== undefined) {
      const t = Math.round(Number(d.target));
      if (!Number.isFinite(t) || t < 5 || t > 200) return 'Target must be between 5 and 200';
      this.settings.target = t;
    }
    if (d.overLimit !== undefined) this.settings.overLimit = !!d.overLimit;
    if (d.round1Points !== undefined) this.settings.round1Points = !!d.round1Points;
    this.touch();
    return null;
  }

  start(m) {
    if (this.phase !== 'lobby') return 'Match already started';
    if (m.seat === null) return 'Only seated players can start';
    if (this.seatedCount() < 4) return 'Need 4 players to start';
    this.resetMatch();
    this.phase = 'await_shuffle';
    this.sys(`Match started — first to ${this.settings.target} points wins`);
    this.touch();
    return null;
  }

  doShuffleRequest(m, now) {
    if (m.seat === null) return 'Only players can shuffle';
    if (this.paused()) return 'Waiting for a player to join';
    if (this.phase !== 'await_shuffle') return 'Not time to shuffle';
    // First hand: whoever presses shuffle becomes the dealer.
    this.dealer = this.round === 0 ? m.seat : this.nextDealer;
    this.round += 1;
    this.resetHand();
    this.beginShuffle(now);
    return null;
  }

  beginShuffle(now) {
    this.nextDealer = (this.dealer + 1) % 4;
    this.shuffleId += 1;
    this.phase = 'shuffling';
    this.until = now + DUR.shuffle;
    this.sys(`Round ${this.round} — ${this.nameOf(this.dealer)} shuffles`);
    this.touch();
  }

  deal(now) {
    const deck = shuffle(newDeck());
    this.hands = [[], [], [], []];
    for (let k = 0; k < 52; k++) this.hands[(this.dealer + 1 + k) % 4].push(deck[k]);
    this.hands.forEach(sortHand);
    this.dealId += 1;
    this.computeFlags();
    this.phase = 'dealing';
    this.until = now + DUR.deal;
    this.touch();
  }

  computeFlags() {
    const flags = [];
    for (let seat = 0; seat < 4; seat++) {
      const h = this.hands[seat];
      const count = { S: 0, H: 0, C: 0, D: 0 };
      let aces = 0;
      let honours = 0;
      for (const c of h) {
        count[c.s]++;
        if (c.r === 14) aces++;
        if (c.r >= 11) honours++;
      }
      if (aces === 4) flags.push({ type: 'fourAces', seat });
      if (count.S === 0) flags.push({ type: 'noTrump', seat });
      if (honours === 0) flags.push({ type: 'noHonours', seat });
      if (SUITS.some((s) => count[s] === 0)) flags.push({ type: 'sideout', seat });
    }
    this.flags = flags;
  }

  announceFlags() {
    for (const f of this.flags) {
      const n = this.nameOf(f.seat);
      if (f.type === 'fourAces') this.sys(`${n} got all 4 Aces!`);
      else if (f.type === 'noTrump') this.sys(`${n} has no Trump`);
      else if (f.type === 'noHonours') this.sys(`${n} has no honours (A K Q J)`);
      else if (f.type === 'sideout') this.sys(`${n} has Sideout`);
    }
  }

  startPlay() {
    this.phase = 'playing';
    this.leader = (this.dealer + 1) % 4;
    this.turn = this.leader;
    this.trick = { plays: [], leader: this.leader, winner: null };
    this.trumpBroken = false;
    this.votes = new Set();
    this.touch();
  }

  /* ---------------- calls ---------------- */
  callTotal() {
    return this.calls.reduce((a, c) => a + (c || 0), 0);
  }
  allLocked() {
    return this.locked.every(Boolean);
  }
  reshuffleReason() {
    if (this.phase !== 'calling' || this.round < 2) return null;
    if (this.flags.some((f) => f.type === 'fourAces' || f.type === 'noTrump' || f.type === 'noHonours')) return 'special';
    if (this.allLocked() && this.callTotal() < CALL_NEEDED) return 'lowcalls';
    return null;
  }

  setCall(m, d) {
    if (m.seat === null) return 'Only players can call';
    if (this.phase !== 'calling') return 'Not in the calling phase';
    const seat = m.seat;
    const lock = d.locked !== false;
    if (lock) {
      const v = Math.round(Number(d.value));
      if (!Number.isFinite(v) || v < MIN_CALL || v > MAX_CALL) return `Call must be between ${MIN_CALL} and ${MAX_CALL}`;
      this.calls[seat] = v;
      this.locked[seat] = true;
    } else {
      this.locked[seat] = false;
    }
    if (!this.reshuffleReason()) this.votes = new Set();
    if (this.allLocked() && this.callTotal() >= CALL_NEEDED) this.finishCalling();
    else if (this.allLocked()) this.sys(`Total calls ${this.callTotal()} is below ${CALL_NEEDED} — buy cards, reshuffle or raise a call`);
    if (lock && this.calls[seat] >= BONUS_MIN_CALL) this.sys(`💥 ${m.name} made a BONUS call of ${this.calls[seat]}!`);
    this.touch();
    return null;
  }

  finishCalling() {
    this.phase = 'reveal';
    this.until = Date.now() + DUR.reveal;
    this.sys(`Calls locked — total ${this.callTotal()}`);
  }

  /** Buyer takes the seller's hand; buyer calls (seller's call + 1), seller takes buyer's old hand and call. */
  buyCards(m, d) {
    if (m.seat === null) return 'Only players can buy cards';
    if (this.phase !== 'calling') return 'Cards can only be bought while calling';
    if (this.round < 2) return 'No buying in the first round';
    if (!this.allLocked()) return 'Wait until all four calls are locked';
    if (this.callTotal() >= CALL_NEEDED) return 'Calls already reach 13';
    const buyer = m.seat;
    const seller = Math.round(Number(d.from));
    if (!Number.isInteger(seller) || seller < 0 || seller > 3 || seller === buyer || !this.seats[seller]) return 'Pick another player';
    if (this.calls[seller] + 1 > MAX_CALL) return `${this.nameOf(seller)}'s call is too high to buy`;
    const bCall = this.calls[buyer];
    const sCall = this.calls[seller];
    [this.hands[buyer], this.hands[seller]] = [this.hands[seller], this.hands[buyer]];
    this.calls[buyer] = sCall + 1;
    this.calls[seller] = bCall;
    this.votes = new Set();
    this.computeFlags();
    this.buyId += 1;
    this.lastBuy = { id: this.buyId, buyer, seller };
    this.sys(`🃏 ${this.nameOf(buyer)} bought ${this.nameOf(seller)}'s cards — now calls ${this.calls[buyer]} (${this.nameOf(seller)} calls ${this.calls[seller]})`);
    if (this.callTotal() >= CALL_NEEDED) this.finishCalling();
    else this.sys(`Total calls ${this.callTotal()} is still below ${CALL_NEEDED}`);
    this.touch();
    return null;
  }

  voteReshuffle(m, on, now) {
    if (m.seat === null) return 'Only players can vote';
    if (this.phase !== 'calling') return 'Reshuffle is only possible while calling';
    if (this.round < 2) return 'No reshuffle in the first round';
    if (!this.reshuffleReason()) return 'Reshuffle is not available right now';
    if (on) this.votes.add(m.seat);
    else this.votes.delete(m.seat);
    if (this.votes.size === 4) {
      this.sys('Everyone agreed — reshuffling');
      this.dealer = (this.dealer + 1) % 4;
      const keepRound = this.round;
      this.resetHand();
      this.round = keepRound;
      this.beginShuffle(now);
    }
    this.touch();
    return null;
  }

  /* ---------------- playing ---------------- */
  analyze(seat) {
    const hand = this.hands[seat];
    const plays = this.trick.plays;
    if (!plays.length) {
      const ns = hand.filter((c) => c.s !== 'S');
      if (this.trumpBroken || ns.length === 0) {
        return { cards: hand.slice(), rule: ns.length === 0 && !this.trumpBroken ? 'lead_onlytrump' : 'lead_free' };
      }
      return { cards: ns, rule: 'lead_notrump' };
    }
    const led = plays[0].card.s;
    const spadesPlayed = plays.filter((p) => p.card.s === 'S');
    const hiSpade = spadesPlayed.reduce((mx, p) => Math.max(mx, p.card.r), 0);
    const haveLed = hand.filter((c) => c.s === led);
    if (haveLed.length) {
      if (led === 'S') {
        const hi = haveLed.filter((c) => c.r > hiSpade);
        return hi.length ? { cards: hi, rule: 'follow_over', led, over: hiSpade } : { cards: haveLed, rule: 'follow_any', led };
      }
      if (spadesPlayed.length) return { cards: haveLed, rule: 'follow_cut', led };
      const hiLed = Math.max(...plays.filter((p) => p.card.s === led).map((p) => p.card.r));
      const hi = haveLed.filter((c) => c.r > hiLed);
      return hi.length ? { cards: hi, rule: 'follow_over', led, over: hiLed } : { cards: haveLed, rule: 'follow_any', led };
    }
    const spades = hand.filter((c) => c.s === 'S');
    if (!spades.length) return { cards: hand.slice(), rule: led === 'S' ? 'void_notrump' : 'void_free', led };
    const hi = spades.filter((c) => c.r > hiSpade);
    if (hi.length) return { cards: hi, rule: hiSpade ? 'void_over' : 'void_trump', led, over: hiSpade };
    // has Trump but none beats the Trump already on the table -> free choice
    return { cards: hand.slice(), rule: 'void_cantover', led, over: hiSpade };
  }

  hintFor(a) {
    const L = (s) => SUIT_LABEL[s];
    switch (a.rule) {
      case 'lead_free': return 'Your lead — play any card.';
      case 'lead_notrump': return 'Your lead — any card except Trump.';
      case 'lead_onlytrump': return 'You only hold Trump — lead any card.';
      case 'follow_over':
        return a.led === 'S' ? `Play a Trump higher than the ${rankLabel(a.over)}.` : `Play a ${L(a.led)} higher than the ${rankLabel(a.over)}.`;
      case 'follow_any': return `Can't beat it — play any ${L(a.led)}.`;
      case 'follow_cut': return `Already trumped — follow ${L(a.led)}.`;
      case 'void_trump': return `No ${L(a.led)} — you must play Trump.`;
      case 'void_over': return `No ${L(a.led)} — over-trump the ${rankLabel(a.over)}.`;
      case 'void_cantover': return `No ${L(a.led)} and can't over-trump — play any card.`;
      case 'void_notrump': return 'No Trump — play any card.';
      case 'void_free': return `No ${L(a.led)} and no Trump — play any card.`;
      default: return '';
    }
  }

  play(m, cardIdStr, now) {
    if (m.seat === null) return 'Only players can play';
    if (this.phase !== 'playing') return 'Not your time to play';
    if (this.paused()) return 'Waiting for a player to join';
    const seat = m.seat;
    if (this.turn !== seat) return 'It is not your turn';
    const card = parseCard(cardIdStr);
    if (!card) return 'Invalid card';
    const hand = this.hands[seat];
    const idx = hand.findIndex((c) => c.r === card.r && c.s === card.s);
    if (idx === -1) return 'You do not hold that card';
    const a = this.analyze(seat);
    if (!a.cards.some((c) => c.r === card.r && c.s === card.s)) return this.hintFor(a);
    hand.splice(idx, 1);
    this.trick.plays.push({ seat, card });
    if (card.s === 'S') this.trumpBroken = true;
    if (this.trick.plays.length === 4) {
      const plays = this.trick.plays;
      const led = plays[0].card.s;
      const spades = plays.filter((p) => p.card.s === 'S');
      const pool = spades.length ? spades : plays.filter((p) => p.card.s === led);
      const best = pool.reduce((b, p) => (p.card.r > b.card.r ? p : b), pool[0]);
      this.trick.winner = best.seat;
      this.tricksWon[best.seat] += 1;
      this.phase = 'trick_end';
      this.until = now + DUR.trickEnd;
      this.turn = null;
    } else {
      this.turn = (seat + 1) % 4;
    }
    this.touch();
    return null;
  }

  finishTrick() {
    const t = this.trick;
    this.lastTrick = { plays: t.plays.slice(), winner: t.winner };
    if (this.hands.every((h) => h.length === 0)) return this.endHand();
    this.leader = t.winner;
    this.turn = t.winner;
    this.trick = { plays: [], leader: t.winner, winner: null };
    this.phase = 'playing';
    this.touch();
  }

  scoreRow(seat) {
    const call = this.calls[seat];
    const t = this.tricksWon[seat];
    let delta;
    let bonus = false;
    if (this.round === 1) delta = this.settings.round1Points ? t : 0;
    else if (call >= BONUS_MIN_CALL && (t === call || t === call + 1)) { delta = BONUS_POINTS; bonus = true; }
    else if (t < call) delta = -call;
    else if (this.settings.overLimit && t >= call + 2) delta = -call;
    else delta = call;
    return { seat, call, tricks: t, delta, bonus };
  }

  endHand() {
    const rows = [0, 1, 2, 3].map((s) => this.scoreRow(s));
    rows.forEach((r) => (this.scores[r.seat] += r.delta));
    rows.forEach((r) => (r.total = this.scores[r.seat]));
    this.history.push({ round: this.round, rows: rows.map((r) => ({ ...r })) });
    this.handResult = { round: this.round, rows };
    const target = this.settings.target;
    const max = Math.max(...this.scores);
    if (max >= target) {
      const top = this.scores.map((s, i) => (s === max ? i : -1)).filter((i) => i >= 0);
      if (top.length === 1) {
        this.winner = top[0];
        this.phase = 'match_end';
        this.turn = null;
        this.sys(`🏆 ${this.nameOf(this.winner)} wins the match with ${max} points!`);
        this.touch();
        return;
      }
      this.sys('Tie at the top — one more round decides it');
    }
    this.phase = 'hand_end';
    this.turn = null;
    this.until = Date.now() + DUR.handEnd;
    this.touch();
  }

  continueHand(m) {
    if (m.seat === null) return 'Only players can continue';
    if (this.phase !== 'hand_end') return null;
    this.toNextHand();
    return null;
  }
  toNextHand() {
    this.resetHand();
    this.phase = 'await_shuffle';
    this.touch();
  }

  newGame(m) {
    if (m.seat === null) return 'Only players can start a new game';
    if (this.phase !== 'match_end') return 'The match is not finished';
    this.resetMatch();
    this.chat = [];
    this.pendingChat = [];
    this.phase = 'lobby';
    this.pushChat({ sys: true, text: 'New match — adjust settings and press Start' });
    this.chatReset = true;
    this.touch();
    return null;
  }

  /* ------------------------------------------------------------------ */
  /* time                                                               */
  /* ------------------------------------------------------------------ */
  tick(now = Date.now()) {
    const dt = now - this.lastTick;
    this.lastTick = now;
    if (this.paused() && this.until) {
      this.until += dt;
    } else if (this.until && now >= this.until) {
      switch (this.phase) {
        case 'shuffling': this.deal(now); break;
        case 'dealing':
          this.announceFlags();
          if (this.round === 1) this.startPlay();
          else {
            this.phase = 'calling';
            this.calls = [null, null, null, null];
            this.locked = [false, false, false, false];
            this.votes = new Set();
          }
          this.until = 0;
          this.touch();
          break;
        case 'reveal': this.until = 0; this.startPlay(); break;
        case 'trick_end': this.until = 0; this.finishTrick(); break;
        case 'hand_end': this.until = 0; this.toNextHand(); break;
        default: this.until = 0;
      }
    }
    // housekeeping for dropped connections
    for (const m of [...this.members.values()]) {
      if (m.connected) continue;
      const off = now - m.offlineSince;
      if (m.seat !== null) {
        if (off > 60000 && this.nextSpectator()) this.removeMember(m.pid, 'lost connection');
        else if (off > 30 * 60000) this.removeMember(m.pid, 'timed out');
      } else if (off > 120000) {
        this.members.delete(m.pid);
        this.touch();
      }
    }
  }

  isDead(now = Date.now()) {
    if ([...this.members.values()].some((m) => m.connected)) return false;
    return now - this.lastActive > 10 * 60000;
  }

  /* ------------------------------------------------------------------ */
  /* views                                                              */
  /* ------------------------------------------------------------------ */
  view(pid) {
    const me = this.members.get(pid);
    const mySeat = me ? me.seat : null;
    const seats = [0, 1, 2, 3].map((seat) => {
      const m = this.members.get(this.seats[seat]);
      return {
        seat,
        empty: !m,
        pid: m ? m.pid : null,
        name: m ? m.name : null,
        connected: m ? m.connected : false,
        isHost: !!m && m.pid === this.hostPid,
        cards: this.hands[seat].length,
        call: this.calls[seat],
        locked: this.locked[seat],
        tricks: this.tricksWon[seat],
        score: this.scores[seat],
        isDealer: this.dealer === seat,
      };
    });
    let legal = [];
    let hint = '';
    if (mySeat !== null && this.phase === 'playing' && this.turn === mySeat) {
      const a = this.analyze(mySeat);
      legal = a.cards.map(cardId);
      hint = this.hintFor(a);
    }
    const reason = this.reshuffleReason();
    const now = Date.now();
    return {
      code: this.code,
      phase: this.phase,
      paused: this.paused(),
      round: this.round,
      settings: this.settings,
      you: { pid, seat: mySeat, name: me ? me.name : '', isHost: pid === this.hostPid },
      seats,
      spectators: [...this.members.values()]
        .filter((x) => x.seat === null)
        .sort((a, b) => a.joinedAt - b.joinedAt)
        .map((x) => ({ pid: x.pid, name: x.name, connected: x.connected })),
      hand: mySeat !== null ? this.hands[mySeat].map(cardId) : [],
      legal,
      hint,
      trick: {
        plays: this.trick.plays.map((p) => ({ seat: p.seat, card: cardId(p.card) })),
        leader: this.trick.leader,
        winner: this.trick.winner,
      },
      lastBuy: this.lastBuy,
      bonus: { min: BONUS_MIN_CALL, points: BONUS_POINTS },
      lastTrick: this.lastTrick ? { plays: this.lastTrick.plays.map((p) => ({ seat: p.seat, card: cardId(p.card) })), winner: this.lastTrick.winner } : null,
      turn: this.turn,
      dealer: this.dealer,
      nextDealer: this.nextDealer,
      trumpBroken: this.trumpBroken,
      flags: this.flags,
      callTotal: this.callTotal(),
      reshuffle: { reason, votes: [...this.votes], needed: 4 },
      history: this.history,
      handResult: this.phase === 'hand_end' || this.phase === 'match_end' ? this.handResult : null,
      winner: this.winner,
      dealId: this.dealId,
      shuffleId: this.shuffleId,
      msLeft: this.until ? Math.max(0, this.until - now) : 0,
    };
  }
}

module.exports = {
  Room, makeCode, cleanName, newDeck, parseCard, cardId, rankLabel, SUIT_LABEL, DUR,
  MIN_CALL, MAX_CALL, CALL_NEEDED, DEFAULT_TARGET, BONUS_MIN_CALL, BONUS_POINTS,
};
