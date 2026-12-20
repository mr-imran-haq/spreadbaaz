(function () {
'use strict';

/* ===================================================================== */
/* helpers                                                                */
/* ===================================================================== */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch {} },
  del(k) { try { localStorage.removeItem(k); } catch {} },
};
const COLORS = ['#e5b64e', '#4fb8a6', '#dc7c63', '#8f95ea'];
const SUIT = { S: 'Trump', H: 'Love', C: 'Chira', D: 'Dice' };
const SYM = { S: '♠', H: '♥', C: '♣', D: '♦' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cssPx = (name) => parseFloat(getComputedStyle(document.documentElement).getPropertyValue(name)) || 0;
const coarse = () => window.matchMedia('(pointer: coarse)').matches;
const isMobile = () => window.matchMedia('(max-width: 900px)').matches;
const cardSuit = (id) => id.slice(-1);
const cardRank = (id) => parseInt(id.slice(0, -1), 10);

/* ===================================================================== */
/* sound (tiny synth, no files)                                           */
/* ===================================================================== */
const Snd = {
  ctx: null,
  on: store.get('spread.snd') !== '0',
  init() {
    if (this.ctx) { if (this.ctx.state === 'suspended') this.ctx.resume(); return; }
    try { this.ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch {}
  },
  tone(f, d, type = 'sine', v = 0.06, when = 0, to) {
    if (!this.ctx || !this.on) return;
    const t = this.ctx.currentTime + when;
    const o = this.ctx.createOscillator(); const g = this.ctx.createGain();
    o.type = type; o.frequency.setValueAtTime(f, t);
    if (to) o.frequency.exponentialRampToValueAtTime(to, t + d);
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(v, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + d);
    o.connect(g).connect(this.ctx.destination); o.start(t); o.stop(t + d + 0.05);
  },
  noise(d, v = 0.08, when = 0, freq = 2500) {
    if (!this.ctx || !this.on) return;
    const n = Math.floor(this.ctx.sampleRate * d);
    const buf = this.ctx.createBuffer(1, n, this.ctx.sampleRate); const data = buf.getChannelData(0);
    for (let i = 0; i < n; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / n);
    const s = this.ctx.createBufferSource(); s.buffer = buf;
    const f = this.ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = freq;
    const g = this.ctx.createGain(); g.gain.value = v;
    s.connect(f).connect(g).connect(this.ctx.destination); s.start(this.ctx.currentTime + when);
  },
  play(name) {
    if (!this.on) return;
    switch (name) {
      case 'card': this.noise(0.09, 0.14, 0, 1800); this.tone(180, 0.08, 'triangle', 0.05, 0, 90); break;
      case 'deal': this.noise(0.04, 0.05, 0, 3200); break;
      case 'shuffle': for (let i = 0; i < 14; i++) this.noise(0.06, 0.06, i * 0.15, 2200 + (i % 3) * 500); break;
      case 'turn': this.tone(660, 0.14, 'sine', 0.07); this.tone(990, 0.2, 'sine', 0.06, 0.12); break;
      case 'trick': this.tone(520, 0.12, 'triangle', 0.05); this.tone(780, 0.18, 'triangle', 0.05, 0.08); break;
      case 'error': this.tone(160, 0.18, 'square', 0.04); break;
      case 'win': [523, 659, 784, 1046, 1318].forEach((f, i) => this.tone(f, 0.45, 'triangle', 0.07, i * 0.13)); break;
      case 'ping': this.tone(880, 0.1, 'sine', 0.04); break;
      case 'bonus': [659, 880, 1175].forEach((f, i) => this.tone(f, 0.3, 'triangle', 0.07, i * 0.09)); break;
    }
  },
};

/* ===================================================================== */
/* state                                                                  */
/* ===================================================================== */
let ws = null, wsReady = false, retry = 0, pingTimer = null;
let session = null;           // {code,pid,token}
let pendingMsg = null;
let S = null;                 // latest server state
let inGame = false;
let chatUnread = 0, lastChatId = 0, pendingBuy = null;
let myCall = 3;
let selectedCard = null;
let overlayKey = '';
let overlayHidden = '';
let countdownTimer = null;
let bannerUntil = 0;
const anim = { dealing: false, dealt: [0, 0, 0, 0] };
const handEls = {};           // card id -> element
let handOrder = [];
const trickEls = {};          // rel -> wrapper
const pods = [];
let activeTab = 'score';
let sideOpen = false;

try { session = JSON.parse(store.get('spread.session') || 'null'); } catch { session = null; }

/* ===================================================================== */
/* network                                                                */
/* ===================================================================== */
function connect() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  ws = new WebSocket(`${proto}://${location.host}/ws`);
  ws.onopen = () => {
    wsReady = true; retry = 0; $('#conn').hidden = true;
    if (session) ws.send(JSON.stringify({ t: 'rejoin', code: session.code, pid: session.pid, token: session.token }));
    else if (pendingMsg) { ws.send(JSON.stringify(pendingMsg)); pendingMsg = null; }
    clearInterval(pingTimer);
    pingTimer = setInterval(() => send({ t: 'ping' }), 20000);
  };
  ws.onmessage = (e) => { let m; try { m = JSON.parse(e.data); } catch { return; } onMessage(m); };
  ws.onclose = (ev) => {
    wsReady = false; clearInterval(pingTimer);
    if (ev && ev.code === 4000) { toast('This table was opened in another tab', 'info'); return; }
    if (inGame || session) $('#conn').hidden = false;
    retry = Math.min(retry + 1, 6);
    setTimeout(connect, 600 * retry);
  };
  ws.onerror = () => {};
}
function send(obj) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj)); }
function enter(msg) {
  const name = $('#inp-name').value.trim();
  if (!name) { landingMsg('Type your name first.'); $('#inp-name').focus(); return; }
  store.set('spread.name', name);
  session = null;
  const m = Object.assign({ name }, msg);
  if (wsReady) send(m); else { pendingMsg = m; if (!ws || ws.readyState > 1) connect(); }
}
function landingMsg(t) { $('#landing-msg').textContent = t || ''; }

function onMessage(m) {
  switch (m.t) {
    case 'welcome':
      session = { code: m.code, pid: m.pid, token: m.token };
      store.set('spread.session', JSON.stringify(session));
      history.replaceState(null, '', '/?room=' + m.code);
      break;
    case 'state': onState(m.s); break;
    case 'chatHistory': $('#chat-log').innerHTML = ''; lastChatId = 0; m.msgs.forEach((x) => addChat(x, true)); scrollChat(true); break;
    case 'chat': addChat(m.msg); break;
    case 'react': floatReact(m.seat, m.emoji); break;
    case 'error':
      if (inGame) { toast(m.message); Snd.play('error'); } else landingMsg(m.message);
      break;
    case 'rejoinFailed':
      session = null; store.del('spread.session');
      if (inGame) leaveToLanding('Your seat is no longer available. Join again with the room code.');
      else landingMsg('That table has ended. Create or join a new room.');
      break;
    case 'left': leaveToLanding(); break;
  }
}

function leaveToLanding(msg) {
  session = null; store.del('spread.session');
  inGame = false; S = null; anim.dealing = false;
  Object.keys(handEls).forEach((k) => delete handEls[k]);
  Object.keys(trickEls).forEach((k) => delete trickEls[k]);
  $('#hand').innerHTML = ''; $('#trick').innerHTML = ''; $('#chat-log').innerHTML = '';
  $('#view-game').hidden = true; $('#view-landing').hidden = false;
  hideOverlay(); sideOpen = false; $('#side').classList.remove('open');
  history.replaceState(null, '', '/');
  landingMsg(msg || '');
  window.scrollTo(0, 0);
}

/* ===================================================================== */
/* landing                                                                */
/* ===================================================================== */
function initLanding() {
  $('#inp-name').value = store.get('spread.name') || '';
  const q = new URLSearchParams(location.search).get('room');
  if (q) { $('#inp-code').value = q.toUpperCase().replace(/[^A-Z0-9]/g, ''); $('#join-box').hidden = false; }
  $('#btn-create').onclick = () => { Snd.init(); enter({ t: 'create' }); };
  $('#btn-showjoin').onclick = () => { $('#join-box').hidden = false; $('#inp-code').focus(); };
  $('#join-box').onsubmit = (e) => {
    e.preventDefault(); Snd.init();
    const code = $('#inp-code').value.trim().toUpperCase();
    if (code.length < 4) { landingMsg('Enter the room code your friend shared.'); return; }
    enter({ t: 'join', code });
  };
  $('#inp-name').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); ($('#join-box').hidden ? $('#btn-create') : $('#btn-join')).click(); } });
  // decorative fan
  const hero = $('.hero-cards');
  const ids = ['10S', '11D', '12C', '13H', '14S'].map((x) => x);
  const real = ['10S', '11D', '12C', '13H', '14S'];
  real.forEach((id, i) => {
    const c = Cards.el(id); c.style.marginLeft = '-37px'; c.style.zIndex = i; hero.appendChild(c);
    setTimeout(() => { c.style.transform = `rotate(${(i - 2) * 13}deg) translateY(${Math.abs(i - 2) * 6}px)`; }, 150 + i * 90);
  });
  void ids;
}

/* ===================================================================== */
/* entering the game view                                                 */
/* ===================================================================== */
function enterGame() {
  inGame = true;
  $('#view-landing').hidden = true; $('#view-game').hidden = false;
  window.scrollTo(0, 0);
  const podsEl = $('#pods'); podsEl.innerHTML = '';
  for (let r = 0; r < 4; r++) {
    const p = el('div', 'pod pos-' + r, '<div class="av"><span class="ini"></span><i class="b" hidden></i></div><div class="meta"><div class="nm"></div><div class="sub"></div></div><div class="mini"></div>');
    podsEl.appendChild(p); pods[r] = p;
  }
  // deck stack
  const deck = $('#deck'); deck.innerHTML = '';
  for (let i = 0; i < 10; i++) { const c = Cards.el('', { down: true }); c.style.transform = `translate(${-i * 0.6}px,${-i * 1}px)`; deck.appendChild(c); }
  // reactions live in the chat tab
  const rb = $('#react-bar'); rb.innerHTML = '';
  ['👏', '😂', '🔥', '😮', '😎', '😡', '👍', '❤️'].forEach((e) => { const b = el('button', '', e); b.type = 'button'; b.onclick = () => send({ t: 'react', emoji: e }); rb.appendChild(b); });
  $('#pane-chat').insertBefore(rb, $('#chat-form'));
}

/* ===================================================================== */
/* state handling                                                         */
/* ===================================================================== */
const my = () => (S && S.you.seat !== null ? S.you.seat : null);
const base = () => (my() === null ? 0 : my());
const rel = (seat) => (seat - base() + 4) % 4;
const seatOf = (r) => (r + base()) % 4;
const nameOf = (seat) => (S.seats[seat] && S.seats[seat].name) || 'Player ' + (seat + 1);

function onState(s) {
  const old = S;
  if (!inGame) enterGame();
  S = s;
  $('#top-code').textContent = s.code;
  const ph = s.phase;

  if (old) {
    if (ph === 'shuffling' && s.shuffleId !== old.shuffleId) { runShuffle(); Snd.play('shuffle'); }
    if (ph === 'dealing' && s.dealId !== old.dealId) runDeal(s);
    if (ph === 'trick_end' && old.phase !== 'trick_end') { setTimeout(() => S && S.phase === 'trick_end' && sweepTrick(S.trick.winner), 850); Snd.play('trick'); }
    if (ph === 'calling' && old.phase !== 'calling') { myCall = 3; Snd.play('ping'); }
    if (ph === 'playing' && old.phase !== 'playing') { bannerUntil = Date.now() + 7000; setTimeout(render, 7100); }
    if (s.turn !== null && s.turn === my() && s.turn !== old.turn && ph === 'playing') { Snd.play('turn'); if (navigator.vibrate) navigator.vibrate(40); }
    if (ph === 'match_end' && old.phase !== 'match_end') Snd.play('win');
    // bonus call announced (call of 8+ just locked)
    s.seats.forEach((p, i) => {
      const o = old.seats[i];
      if (old.phase === 'calling' && (ph === 'calling' || ph === 'reveal') && p.locked && p.call >= s.bonus.min && !(o && o.locked && o.call === p.call)) bonusCallFx(i, p.call);
    });
    // cards bought
    if (s.lastBuy && (!old.lastBuy || old.lastBuy.id !== s.lastBuy.id)) pendingBuy = s.lastBuy;
    if (s.turn !== old.turn || ph !== old.phase) selectedCard = null;
  }
  render();
  if (pendingBuy) { const b = pendingBuy; pendingBuy = null; buyFx(b); }
}

function render() {
  if (!S) return;
  renderTop(); renderStrip(); renderPods(); renderTrick(); renderHand();
  renderDeck(); renderPanels(); renderSide(); renderOverlay();
}

/* ---------------- top bar & strip ---------------- */
function renderTop() {
  $('#top-round').textContent = S.round ? 'Round ' + S.round : '';
  $('#top-target').textContent = 'First to ' + S.settings.target;
  $('#stage').classList.toggle('spec', my() === null);
  $('#btn-sound').innerHTML = Snd.on
    ? '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5 6 9H3v6h3l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13"/></svg>'
    : '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5 6 9H3v6h3l5 4z"/><path d="m22 9-6 6m0-6 6 6"/></svg>';
}

/* ---------------- effects: callout, bonus call, card purchase ---------------- */
function callout(html, cls, ms) {
  const c = el('div', 'callout ' + (cls || ''), html);
  $('#stage').appendChild(c);
  setTimeout(() => c.remove(), ms || 2600);
}
function sparkBurst(r) {
  const pc = podCenter(r), st = $('#stage').getBoundingClientRect();
  for (let i = 0; i < 18; i++) {
    const d = el('i', 'spark');
    const a = (i / 18) * Math.PI * 2, dist = 50 + Math.random() * 60;
    d.style.left = (pc.x - st.left) + 'px'; d.style.top = (pc.y - st.top) + 'px';
    d.style.setProperty('--dx', Math.cos(a) * dist + 'px'); d.style.setProperty('--dy', Math.sin(a) * dist + 'px');
    $('#react-layer').appendChild(d); setTimeout(() => d.remove(), 1200);
  }
}
function bonusCallFx(seat, call) {
  callout(`<small>BONUS CALL</small><b>${esc(nameOf(seat))} · ${call}</b><span>win ${call} or ${call + 1} tricks = ${S.bonus.points} points</span>`, 'bonus', 3000);
  setTimeout(() => S && sparkBurst(rel(seat)), 120);
  Snd.play('bonus');
}
function buyFx(b) {
  if (!S) return;
  callout(`<small>CARDS BOUGHT</small><b>${esc(nameOf(b.buyer))} ⇄ ${esc(nameOf(b.seller))}</b><span>${esc(nameOf(b.buyer))} now calls ${S.seats[b.buyer].call}</span>`, 'buy', 2800);
  Snd.play('shuffle');
  const me = my();
  if (me === null || (me !== b.buyer && me !== b.seller)) return;
  const other = me === b.buyer ? b.seller : b.buyer;
  const from = podCenter(rel(other));
  const cards = $$('#hand .card');
  const tw = cssPx('--tw'), cw = cssPx('--cw');
  cards.forEach((c, i) => {
    c.classList.add('down');
    const bb = c.getBoundingClientRect();
    c.animate([
      { transform: `translate(${from.x - (bb.left + bb.width / 2)}px,${from.y - (bb.top + bb.height / 2)}px) scale(${(tw / cw) * 0.7})`, opacity: 0 },
      { transform: c.style.transform || 'none', opacity: 1 },
    ], { duration: 520, delay: i * 45, easing: 'cubic-bezier(.2,.85,.25,1)', fill: 'backwards' });
    setTimeout(() => c.classList.remove('down'), 700 + cards.length * 45 + i * 55);
  });
  toast(`You now hold ${nameOf(other)}'s old cards`, 'info');
}

function liveStatus(seat) {
  const p = S.seats[seat];
  if (S.round === 1 && ['playing', 'trick_end', 'hand_end'].includes(S.phase)) return { t: `${p.tricks} won`, c: '' };
  if (S.round < 2 || p.call == null || !['reveal', 'playing', 'trick_end', 'hand_end'].includes(S.phase)) return { t: '', c: '' };
  const c = p.call, t = p.tricks;
  if (t < c) return { t: `need ${c - t} more`, c: '' };
  if (c >= S.bonus.min && (t === c || t === c + 1)) return { t: `+${S.bonus.points} bonus ✓`, c: 'ok' };
  if (S.settings.overLimit && t >= c + 2) return { t: `over: −${c}`, c: 'bad' };
  if (S.settings.overLimit && t === c + 1) return { t: `+${c} · stop`, c: 'ok' };
  return { t: `+${c} ✓`, c: 'ok' };
}

function renderStrip() {
  const strip = $('#scorestrip');
  let h = '';
  for (let r = 0; r < 4; r++) {
    const seat = seatOf(r), p = S.seats[seat];
    const lv = liveStatus(seat);
    h += `<div class="sc${seat === my() ? ' me' : ''}${S.turn === seat ? ' turn' : ''}"><i class="dot" style="background:${COLORS[seat]}"></i><div class="col"><div class="row1"><span class="nm">${p.empty ? 'Empty' : esc(p.name)}</span><span class="pt">${p.score}</span></div><span class="lv ${lv.c}">${esc(lv.t) || '&nbsp;'}</span></div></div>`;
  }
  if (strip._h !== h) { strip.innerHTML = h; strip._h = h; }
}

/* ---------------- pods ---------------- */
function podSub(seat, r) {
  const p = S.seats[seat];
  if (p.empty) return '<span class="chip wait">Empty seat</span>';
  const chips = [];
  if (!p.connected) chips.push('<span class="chip wait">offline</span>');
  const ph = S.phase;
  if (ph === 'calling') chips.push(p.locked ? `<span class="chip call">${p.call >= S.bonus.min ? '★ ' : ''}Call ${p.call}</span>` : '<span class="chip wait">calling…</span>');
  else if (['reveal', 'playing', 'trick_end', 'hand_end'].includes(ph)) {
    if (S.round >= 2 && p.call != null) chips.push(`<span class="chip call">${p.call >= S.bonus.min ? '★ ' : ''}Call ${p.call}</span>`);
    chips.push(`<span class="chip ${S.round >= 2 && p.call != null && p.tricks >= p.call ? 'ok' : ''}">Won ${p.tricks}</span>`);
  } else if (ph === 'await_shuffle' && S.round > 0 && seat === S.nextDealer) chips.push('<span class="chip call">deals next</span>');
  const n = anim.dealing ? anim.dealt[seat] : p.cards;
  if (r !== 0 && n > 0 && ['dealing', 'calling', 'reveal', 'playing', 'trick_end'].includes(ph)) chips.push(`<span class="chip">${n} cards</span>`);
  return chips.join('');
}

function renderPods() {
  for (let r = 0; r < 4; r++) {
    const seat = seatOf(r), p = S.seats[seat], pod = pods[r];
    pod.classList.toggle('turn', S.turn === seat && S.phase === 'playing');
    pod.classList.toggle('off', !p.empty && !p.connected);
    pod.classList.toggle('empty', p.empty);
    pod.classList.toggle('bonus', !p.empty && p.call != null && p.call >= S.bonus.min && S.round >= 2 && ['calling', 'reveal', 'playing', 'trick_end'].includes(S.phase) && (S.phase !== 'calling' || p.locked));
    const av = $('.av', pod);
    av.style.background = p.empty ? 'rgba(255,255,255,.12)' : COLORS[seat];
    $('.ini', pod).textContent = p.empty ? '?' : (p.name || '?').trim().charAt(0).toUpperCase();
    const b = $('.b', pod);
    b.hidden = !(S.dealer === seat && S.round > 0);
    b.textContent = 'D'; b.title = 'Dealer';
    $('.nm', pod).textContent = p.empty ? 'Waiting…' : p.name + (seat === my() ? ' (you)' : '');
    const sub = podSub(seat, r);
    const subEl = $('.sub', pod); if (subEl._h !== sub) { subEl.innerHTML = sub; subEl._h = sub; }
    // opponent card fan
    const mini = $('.mini', pod);
    const n = r === 0 ? 0 : Math.min(5, anim.dealing ? Math.min(anim.dealt[seat], 5) : Math.min(p.cards, 5));
    if (mini.dataset.n !== String(n)) { mini.dataset.n = n; mini.innerHTML = '<i class="mc"></i>'.repeat(n); }
  }
}

/* ---------------- trick ---------------- */
function podCenter(r) { const b = pods[r].getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2, w: b.width }; }

function flyFrom(cardEl, from, startScale) {
  const to = cardEl.getBoundingClientRect();
  const dx = from.x - (to.left + to.width / 2), dy = from.y - (to.top + to.height / 2);
  cardEl.animate([
    { transform: `translate(${dx}px,${dy}px) scale(${startScale})` },
    { transform: 'none' },
  ], { duration: 440, easing: 'cubic-bezier(.2,.85,.25,1)' });
}

function renderTrick() {
  const wrap = $('#trick');
  const plays = S.trick.plays;
  const seen = new Set();
  const first = !renderTrick._init; renderTrick._init = true;
  for (const pl of plays) {
    const r = rel(pl.seat); seen.add(r);
    let w = trickEls[r];
    if (w && w.dataset.id === pl.card) { w.classList.toggle('winner', S.trick.winner === pl.seat); continue; }
    if (w) w.remove();
    w = el('div', 'tc pos-' + r); w.dataset.id = pl.card;
    const rot = [-3, 7, -5, 6][r] + (pl.seat * 1.3 % 3);
    w.style.transform = `rotate(${rot}deg)`;
    const c = Cards.el(pl.card, { down: r !== 0 });
    w.appendChild(c); wrap.appendChild(w); trickEls[r] = w;
    w.classList.toggle('winner', S.trick.winner === pl.seat);
    if (!first && !renderTrick._silent) {
      let from, scale;
      const he = r === 0 && handEls[pl.card];
      if (he) { const b = he.getBoundingClientRect(); from = { x: b.left + b.width / 2, y: b.top + b.height / 2 }; scale = b.width / (cssPx('--tw') || 60); he.remove(); delete handEls[pl.card]; handOrder = handOrder.filter((x) => x !== pl.card); layoutHand(); }
      else { const pc = podCenter(r); from = { x: pc.x, y: pc.y }; scale = 0.5; }
      requestAnimationFrame(() => { flyFrom(c, from, scale); if (r !== 0) requestAnimationFrame(() => c.classList.remove('down')); });
      Snd.play('card');
    } else {
      c.classList.remove('down');
      if (handEls[pl.card] && r === 0) { handEls[pl.card].remove(); delete handEls[pl.card]; handOrder = handOrder.filter((x) => x !== pl.card); }
    }
  }
  for (const k of Object.keys(trickEls)) {
    if (!seen.has(Number(k))) { trickEls[k].remove(); delete trickEls[k]; }
  }
}

function sweepTrick(winnerSeat) {
  const r = rel(winnerSeat); const t = podCenter(r);
  Object.values(trickEls).forEach((w) => {
    const c = w.firstElementChild; if (!c) return;
    const b = c.getBoundingClientRect();
    c.animate([{ transform: 'none', opacity: 1 }, { transform: `translate(${t.x - (b.left + b.width / 2)}px,${t.y - (b.top + b.height / 2)}px) scale(.35)`, opacity: 0 }],
      { duration: 650, easing: 'cubic-bezier(.5,0,.8,.45)', fill: 'forwards' });
  });
  const stage = $('#stage').getBoundingClientRect();
  const f = el('div', 'plus1', '+1'); f.style.left = (t.x - stage.left - 12) + 'px'; f.style.top = (t.y - stage.top - 30) + 'px';
  $('#stage').appendChild(f); setTimeout(() => f.remove(), 1500);
}

/* ---------------- hand ---------------- */
function layoutHand() {
  const hand = $('#hand'); const W = hand.clientWidth; const n = handOrder.length;
  if (!W || !n) return;
  const cw = cssPx('--cw'); const gapX = 7;
  let gaps = 0; for (let i = 1; i < n; i++) if (cardSuit(handOrder[i]) !== cardSuit(handOrder[i - 1])) gaps += gapX;
  let step = n > 1 ? Math.min(cw * 0.66, (W - 34 - cw - gaps) / (n - 1)) : 0;
  step = Math.max(step, 12);
  const total = cw + step * (n - 1) + gaps;
  let x = (W - total) / 2;
  handOrder.forEach((id, i) => {
    if (i > 0) { x += step; if (cardSuit(id) !== cardSuit(handOrder[i - 1])) x += gapX; }
    const c = handEls[id]; if (!c) return;
    const off = i - (n - 1) / 2;
    const rot = off * (n > 8 ? 1.5 : 2.4);
    c.style.left = x + 'px';
    c.style.setProperty('--rot', rot + 'deg');
    c.style.transform = `rotate(${rot}deg) translateY(${(off * off * 0.32).toFixed(1)}px)`;
    c.style.zIndex = i;
  });
}

function renderHand() {
  const hand = $('#hand');
  if (my() === null) { hand.innerHTML = ''; Object.keys(handEls).forEach((k) => delete handEls[k]); handOrder = []; return; }
  if (anim.dealing) return;
  const want = S.hand;
  // remove cards no longer held
  for (const id of Object.keys(handEls)) if (!want.includes(id)) { handEls[id].remove(); delete handEls[id]; }
  for (const id of want) if (!handEls[id]) { const c = Cards.el(id); hand.appendChild(c); handEls[id] = c; }
  handOrder = want.slice();
  const myTurn = S.phase === 'playing' && S.turn === my();
  hand.classList.toggle('myturn', myTurn);
  for (const id of want) {
    const c = handEls[id];
    const legal = myTurn && S.legal.includes(id);
    c.classList.toggle('playable', legal || (myTurn));
    c.classList.toggle('dim', myTurn && !legal);
    c.classList.toggle('sel', selectedCard === id && legal);
  }
  layoutHand();
  $('#hint').textContent = myTurn ? S.hint : '';
}

function shake(c) { c.classList.remove('shake'); void c.offsetWidth; c.classList.add('shake'); setTimeout(() => c.classList.remove('shake'), 350); }

function onCardClick(c) {
  Snd.init();
  const id = c.dataset.id;
  if (!S || S.phase !== 'playing') return;
  if (S.turn !== my()) { shake(c); toast(S.turn === null ? 'Wait…' : `Wait for ${nameOf(S.turn)}`, 'info'); return; }
  if (!S.legal.includes(id)) { shake(c); toast(S.hint || 'You cannot play that card'); Snd.play('error'); return; }
  if (coarse() && selectedCard !== id) { selectedCard = id; renderHand(); return; }
  selectedCard = null;
  send({ t: 'play', card: id });
}

/* ---------------- deck: shuffle & deal animations ---------------- */
function renderDeck() {
  const show = ['await_shuffle', 'shuffling', 'dealing'].includes(S.phase) && !S.paused || S.phase === 'shuffling' || S.phase === 'dealing';
  $('#deck').style.display = show ? '' : 'none';
}

function runShuffle() {
  const cards = $$('#deck .card');
  for (let cycle = 0; cycle < 3; cycle++) {
    cards.forEach((c, i) => {
      const side = i % 2 ? 1 : -1;
      c.animate([
        { transform: `translate(${-i * 0.6}px,${-i}px)` },
        { transform: `translate(${side * 64}px,${-i}px) rotate(${side * 8}deg)`, offset: 0.38 },
        { transform: `translate(${side * 12}px,${-i * 2 - 8}px) rotate(${side * 2}deg)`, offset: 0.7 },
        { transform: `translate(${-i * 0.6}px,${-i}px)` },
      ], { duration: 640, delay: cycle * 700 + i * 16, easing: 'ease-in-out' });
    });
  }
}

function runDeal(s) {
  anim.dealing = true; anim.dealt = [0, 0, 0, 0];
  const total = Math.max(900, (s.msLeft || 3600) * 0.62);
  const per = total / 52;
  const tw = cssPx('--tw'), cw = cssPx('--cw');
  const db = $('#deck').getBoundingClientRect();
  const deckC = { x: db.left + db.width / 2, y: db.top + db.height / 2 };
  const hand = $('#hand');
  Object.keys(handEls).forEach((k) => { handEls[k].remove(); delete handEls[k]; });
  handOrder = [];
  const mine = my() !== null ? s.hand.slice() : [];
  mine.forEach((id) => { const c = Cards.el(id, { down: true }); hand.appendChild(c); handEls[id] = c; });
  handOrder = mine.slice();
  layoutHand();
  let j = 0;
  const dealer = s.dealer;
  for (let k = 0; k < 52; k++) {
    const seat = (dealer + 1 + k) % 4;
    const delay = k * per;
    if (seat === my()) {
      const id = mine[j++]; const c = handEls[id]; if (!c) continue;
      const b = c.getBoundingClientRect();
      const dx = deckC.x - (b.left + b.width / 2), dy = deckC.y - (b.top + b.height / 2);
      c.animate([{ transform: `translate(${dx}px,${dy}px) scale(${tw / cw}) rotate(0deg)`, opacity: 1 }, { transform: c.style.transform || 'none', opacity: 1 }],
        { duration: 380, delay, easing: 'cubic-bezier(.2,.85,.25,1)', fill: 'backwards' });
      setTimeout(() => Snd.play('deal'), delay + 120);
    } else {
      const r = rel(seat); const pc = podCenter(r);
      const f = Cards.el('', { down: true });
      f.style.cssText = `position:fixed;left:${deckC.x - tw / 2}px;top:${deckC.y - tw * 0.7}px;--cw:${tw}px;z-index:120;pointer-events:none;opacity:0`;
      document.body.appendChild(f);
      const a = f.animate([
        { transform: 'translate(0,0) scale(1)', opacity: 1 },
        { transform: `translate(${pc.x - deckC.x}px,${pc.y - deckC.y}px) scale(.55) rotate(${(k % 5) * 12 - 24}deg)`, opacity: 0.9 },
      ], { duration: 340, delay, easing: 'cubic-bezier(.3,.7,.3,1)', fill: 'both' });
      a.onfinish = () => { f.remove(); anim.dealt[seat]++; if (S) renderPods(); Snd.play('deal'); };
    }
  }
  // flip my cards face-up, one by one
  setTimeout(() => {
    mine.forEach((id, i) => setTimeout(() => handEls[id] && handEls[id].classList.remove('down'), i * 65));
  }, total + 420);
  setTimeout(() => { anim.dealing = false; anim.dealt = [0, 0, 0, 0]; if (S) render(); }, total + 420 + mine.length * 65 + 450);
}

/* ---------------- banners, status, action panels ---------------- */
function setHTML(node, html) { if (node._h !== html) { node.innerHTML = html; node._h = html; } }

function bannerList() {
  if (!S.flags || !S.flags.length) return [];
  const ph = S.phase;
  const show = ph === 'calling' || ph === 'reveal' || ph === 'dealing' || (ph === 'playing' && Date.now() < bannerUntil);
  if (!show) return [];
  const out = [];
  for (const f of S.flags) {
    const n = esc(nameOf(f.seat));
    if (f.type === 'fourAces') out.push(['', `🂡 ${n} got all 4 Aces!`]);
    else if (f.type === 'noTrump') out.push([S.round >= 2 ? 'warn' : '', `${n} has no Trump`]);
    else if (f.type === 'noHonours') out.push([S.round >= 2 ? 'warn' : '', `${n} has no honours`]);
    else if (f.type === 'sideout') out.push(['', `${n} has Sideout`]);
  }
  return out;
}

function renderPanels() {
  // banners
  setHTML($('#banners'), bannerList().map(([c, t]) => `<div class="banner ${c}">${t}</div>`).join(''));

  const lobby = $('#lobby'), act = $('#action-panel'), status = $('#status');
  const ph = S.phase, seated = my() !== null;
  lobby.hidden = ph !== 'lobby';
  let actHtml = '', statusTxt = '', youClass = false;

  if (ph === 'lobby') setHTML(lobby, lobbyHTML());

  if (S.paused) {
    statusTxt = `Waiting for a player to join · code ${S.code}`;
  } else if (ph === 'await_shuffle') {
    if (seated) {
      const dealer = S.round === 0 ? null : S.nextDealer;
      actHtml = `<h4>${S.round === 0 ? 'Ready to play' : 'Round ' + (S.round + 1)}</h4><p>${S.round === 0 ? 'Anyone can shuffle — whoever presses becomes the first dealer.' : esc(nameOf(dealer)) + ' deals this round. Anyone can press shuffle.'}</p><div class="act-row"><button class="btn primary big" data-act="shuffle">Shuffle &amp; deal</button></div>`;
    } else statusTxt = 'Waiting for the players to shuffle…';
  } else if (ph === 'shuffling') statusTxt = `${nameOf(S.dealer)} is shuffling…`;
  else if (ph === 'dealing') statusTxt = 'Dealing…';
  else if (ph === 'calling') {
    if (seated) actHtml = callingHTML(); else statusTxt = `Players are calling · total ${S.callTotal}/13`;
  } else if (ph === 'reveal') statusTxt = `All calls in · total ${S.callTotal}`;
  else if (ph === 'playing') {
    if (S.turn === my() && seated) { statusTxt = 'Your turn'; youClass = true; }
    else if (S.turn !== null) statusTxt = `Waiting for ${nameOf(S.turn)}…`;
  } else if (ph === 'trick_end') statusTxt = `${nameOf(S.trick.winner)} takes the trick`;

  act.hidden = !actHtml; setHTML(act, actHtml);
  status.hidden = !statusTxt || !!actHtml || ph === 'lobby';
  status.textContent = statusTxt; status.classList.toggle('you', youClass);
}

function callingHTML() {
  const p = S.seats[my()];
  const total = S.callTotal, need = 13;
  const pct = Math.min(100, total / need * 100);
  const rs = S.reshuffle;
  let h = '';
  if (p.locked) {
    h += `<h4>Call locked: ${p.call}</h4><p>Waiting for the others…</p>`;
  } else {
    h += `<h4>How many tricks will you win?</h4><p>Minimum 2. All calls together must reach 13.</p>
      <div class="stepper"><button data-act="call-minus" aria-label="Less">−</button><output>${myCall}</output><button data-act="call-plus" aria-label="More">+</button></div>
      <div class="quick">${[2, 3, 4, 5, 6, 7, 8, 9].map((v) => `<button data-act="call-set" data-v="${v}" class="${v === myCall ? 'on' : ''}${v >= S.bonus.min ? ' bn' : ''}">${v}</button>`).join('')}</div>
      <p class="bonus-note ${myCall >= S.bonus.min ? 'on' : ''}">${myCall >= S.bonus.min ? `★ Bonus call! Win exactly ${myCall} or ${myCall + 1} tricks for ${S.bonus.points} points.` : `Call ${S.bonus.min} or more for a bonus: ${S.bonus.points} points.`}</p>`;
  }
  h += `<div class="total-line"><span>Total calls</span><span>${total} / ${need}${total < need && S.seats.every((x) => x.locked) ? ' — too low' : ''}</span></div><div class="bar ${total >= need ? 'full' : ''}"><i style="width:${pct}%"></i></div>`;
  h += `<div class="act-row">${p.locked ? '<button class="btn" data-act="call-unlock">Change my call</button>' : `<button class="btn primary" data-act="call-lock">Lock ${myCall >= S.bonus.min ? 'BONUS ' : ''}call ${myCall}</button>`}</div>`;
  if (p.locked && S.round >= 2 && S.seats.every((x) => x.locked) && total < need) {
    const opts = S.seats.filter((x) => !x.empty && x.seat !== my() && x.call + 1 <= 13);
    if (opts.length) {
      h += `<div class="buybox"><p style="margin:0 0 6px"><b>Buy cards</b> — swap hands with a player. You call their call + 1, they take your call and your old cards.</p>${opts.map((x) =>
        `<button class="btn small buybtn" data-act="buy" data-from="${x.seat}"><span>Buy ${esc(x.name)}'s cards</span><em>${x.call} → you call ${x.call + 1}, they call ${p.call}</em></button>`).join('')}</div>`;
    }
  }
  if (rs.reason) {
    const mine = rs.votes.includes(my());
    const why = rs.reason === 'special' ? 'Special hand on the table (see above).' : `Total is only ${total}.`;
    h += `<div style="margin-top:10px;padding-top:10px;border-top:1px solid var(--line)"><p style="margin:0 0 6px">${why} Reshuffle needs all 4 players (${rs.votes.length}/4).</p><button class="btn ${mine ? 'primary' : ''} small" data-act="reshuffle">${mine ? '✓ You voted to reshuffle · undo' : 'Vote to reshuffle'}</button></div>`;
  }
  return h;
}

function lobbyHTML() {
  const host = S.you.isHost;
  const st = S.settings;
  const seats = S.seats.map((p) => p.empty
    ? '<div class="seatrow empty"><div class="av" style="background:rgba(255,255,255,.1)">?</div><span>Empty seat</span></div>'
    : `<div class="seatrow"><div class="av" style="background:${COLORS[p.seat]}">${esc(p.name.charAt(0).toUpperCase())}</div><span>${esc(p.name)}${p.isHost ? ' ★' : ''}</span></div>`).join('');
  const full = S.seats.every((p) => !p.empty);
  const seated = my() !== null;
  const ctl = (act, v) => `<button data-act="${act}" data-d="${v}" ${host ? '' : 'disabled'}>${v > 0 ? '+' : '−'}${Math.abs(v)}</button>`;
  return `<h3>Waiting for players</h3><p class="sub">Share this code. The first 4 people sit at the table, everyone else watches.</p>
    <div class="bigcode">${esc(S.code)}</div>
    <button class="btn small" data-act="copy">Copy invite link</button>
    <div class="seatlist">${seats}</div>
    <div class="settings">
      <div class="setrow"><span>Target score<small>${host ? 'First player to reach it wins' : 'Set by the room creator'}</small></span>
        <div class="mini-stepper">${ctl('target', -5)}${ctl('target', -1)}<b>${st.target}</b>${ctl('target', 1)}${ctl('target', 5)}</div></div>
      <div class="setrow"><span>Over-trick penalty<small>Win 2+ more tricks than your call = lose the call</small></span><button class="switch ${st.overLimit ? 'on' : ''}" data-act="tog-over" ${host ? '' : 'disabled'} aria-label="Over-trick penalty"></button></div>
      <div class="setrow"><span>Round 1 scores<small>First round has no calls: each trick = 1 point</small></span><button class="switch ${st.round1Points ? 'on' : ''}" data-act="tog-r1" ${host ? '' : 'disabled'} aria-label="Round 1 scores"></button></div>
    </div>
    ${seated ? `<button class="btn primary big" data-act="start" ${full ? '' : 'disabled'} style="width:100%">${full ? 'Start the match' : `Waiting for ${4 - S.seats.filter((p) => !p.empty).length} more…`}</button>` : '<p class="sub">You are watching. You get a seat when someone leaves.</p>'}`;
}

/* ---------------- side panel ---------------- */
function renderSide() {
  // scores
  let h = '';
  const cols = [0, 1, 2, 3];
  const head = `<tr><th></th>${cols.map((s) => `<th title="${esc(nameOf(s))}" style="color:${COLORS[s]}">${esc(nameOf(s))}</th>`).join('')}</tr>`;
  const inHand = ['calling', 'reveal', 'playing', 'trick_end'].includes(S.phase);
  h += `<div class="panel-title">Live this round</div><table class="sb">${head}
    <tr class="live"><td>Call</td>${cols.map((s) => `<td>${S.round >= 2 && S.seats[s].call != null && (S.seats[s].locked || S.phase !== 'calling') ? S.seats[s].call : '–'}</td>`).join('')}</tr>
    <tr class="live"><td>Won</td>${cols.map((s) => `<td>${inHand || S.phase === 'hand_end' ? S.seats[s].tricks : '–'}</td>`).join('')}</tr>
    <tr class="live"><td>Now</td>${cols.map((s) => { const l = liveStatus(s); return `<td class="${l.c === 'ok' ? 'pos' : l.c === 'bad' ? 'neg' : ''}">${esc(l.t) || '–'}</td>`; }).join('')}</tr></table>`;
  h += `<div class="panel-title">Scoreboard · first to ${S.settings.target}</div><table class="sb">${head}`;
  if (!S.history.length) h += `<tr><td colspan="5" style="color:var(--mut);text-align:center;padding:10px">No finished rounds yet</td></tr>`;
  for (const hr of S.history) {
    h += `<tr><td>R${hr.round}</td>${hr.rows.map((r) => `<td><span class="${r.delta > 0 ? 'pos' : r.delta < 0 ? 'neg' : ''}">${r.delta > 0 ? '+' : r.delta < 0 ? '−' : ''}${Math.abs(r.delta)}</span>${r.call != null ? `<small>${r.tricks}/${r.call}</small>` : `<small>${r.tricks} won</small>`}</td>`).join('')}</tr>`;
  }
  h += `<tr class="total"><td>Total</td>${cols.map((s) => `<td>${S.seats[s].score}</td>`).join('')}</tr></table>`;
  setHTML($('#pane-score'), h);
  const lt = S.lastTrick;
  if (lt) {
    const box = el('div'); box.innerHTML = '<div class="panel-title">Last trick</div>';
    const row = el('div'); row.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap';
    lt.plays.forEach((p) => { const w = el('div'); w.style.cssText = 'text-align:center;font-size:.7rem;color:var(--mut);font-weight:700'; const c = Cards.el(p.card); c.style.setProperty('--cw', '52px'); if (p.seat === lt.winner) c.style.filter = 'drop-shadow(0 0 8px rgba(236,213,146,.9))'; w.append(c, document.createTextNode(nameOf(p.seat).slice(0, 8))); row.appendChild(w); });
    box.appendChild(row); $('#pane-score').appendChild(box);
  }
  // people
  let ph = '<div class="panel-title">At the table</div>';
  S.seats.forEach((p) => {
    ph += p.empty ? `<div class="person"><div class="av" style="background:rgba(255,255,255,.12)">?</div><span class="empty-note">Empty seat</span></div>`
      : `<div class="person ${p.connected ? '' : 'off'}"><div class="av" style="background:${COLORS[p.seat]}">${esc(p.name.charAt(0).toUpperCase())}</div><span>${esc(p.name)}${p.seat === my() ? ' (you)' : ''}</span><span class="tag">${p.isHost ? 'host · ' : ''}${p.connected ? 'online' : 'offline'}</span></div>`;
  });
  ph += `<div class="panel-title" style="margin-top:16px">Watching (${S.spectators.length})</div>`;
  ph += S.spectators.length ? S.spectators.map((x, i) => `<div class="person ${x.connected ? '' : 'off'}"><div class="av" style="background:#cdd6cf">${esc(x.name.charAt(0).toUpperCase())}</div><span>${esc(x.name)}${x.pid === S.you.pid ? ' (you)' : ''}</span><span class="tag">${i === 0 ? 'next seat' : ''}</span></div>`).join('') : '<div class="empty-note">Nobody is watching. Extra people who join with the code can watch and chat, and take a seat automatically when someone leaves.</div>';
  ph += `<div style="margin-top:18px"><button class="btn danger" data-act="leave-ask" style="width:100%">Leave room</button></div>`;
  setHTML($('#pane-people'), ph);
}

function setTab(t) {
  activeTab = t;
  $$('.tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === t));
  $$('.pane').forEach((p) => p.classList.toggle('active', p.id === 'pane-' + t));
  if (t === 'chat') { chatUnread = 0; updateBadge(); scrollChat(true); }
}
function chatVisible() { return activeTab === 'chat' && (!isMobile() || sideOpen); }
function updateBadge() {
  ['#chat-badge', '#chat-badge2'].forEach((s) => { const b = $(s); b.hidden = !chatUnread; b.textContent = chatUnread > 9 ? '9+' : chatUnread; });
}
function openSide(tab) { sideOpen = true; $('#side').classList.add('open'); setTab(tab); }
function closeSide() { sideOpen = false; $('#side').classList.remove('open'); }

/* ---------------- chat ---------------- */
function addChat(m, silent) {
  if (m.id && m.id <= lastChatId) return;
  if (m.id) lastChatId = m.id;
  const log = $('#chat-log');
  const mine = S && m.pid === S.you.pid;
  const d = el('div', 'msg' + (m.sys ? ' sys' : '') + (mine ? ' mine' : ''));
  if (m.sys) d.textContent = m.text;
  else {
    const b = el('b'); b.textContent = m.name; b.style.color = m.seat != null ? COLORS[m.seat] : '#cdd6cf';
    d.appendChild(b); d.appendChild(document.createTextNode(m.text));
  }
  const near = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
  log.appendChild(d);
  while (log.children.length > 250) log.removeChild(log.firstChild);
  if (near || mine) scrollChat(true);
  if (!silent && !m.sys && !mine) { if (!chatVisible()) { chatUnread++; updateBadge(); } Snd.play('ping'); }
}
function scrollChat(force) { const l = $('#chat-log'); if (force) requestAnimationFrame(() => { l.scrollTop = l.scrollHeight; }); }

function floatReact(seat, emoji) {
  if (!S) return;
  const r = rel(seat); const pc = podCenter(r); const st = $('#stage').getBoundingClientRect();
  const f = el('div', 'react-fx', emoji);
  f.style.left = (pc.x - st.left - 14 + (Math.random() * 30 - 15)) + 'px';
  f.style.top = (pc.y - st.top - 30) + 'px';
  $('#react-layer').appendChild(f); setTimeout(() => f.remove(), 2100);
}

/* ===================================================================== */
/* overlays                                                               */
/* ===================================================================== */
function showOverlay(html) { const o = $('#overlay'); o.innerHTML = html; o.hidden = false; }
function hideOverlay() { $('#overlay').hidden = true; $('#overlay').innerHTML = ''; clearInterval(countdownTimer); overlayKey = ''; }

function resultTable(rows, winSeat) {
  return `<table class="res"><tr><th></th><th>Call</th><th>Won</th><th>Points</th><th>Total</th></tr>${rows.map((r) =>
    `<tr class="${winSeat === r.seat ? 'win' : ''}"><td style="color:${COLORS[r.seat]}">${esc(nameOf(r.seat))}</td><td>${r.call == null ? '–' : r.call}</td><td>${r.tricks}</td><td class="d ${r.delta > 0 ? 'pos' : r.delta < 0 ? 'neg' : ''}">${r.bonus ? '★ ' : ''}${r.delta > 0 ? '+' : r.delta < 0 ? '−' : ''}${Math.abs(r.delta)}</td><td><b>${r.total}</b></td></tr>`).join('')}</table>`;
}

function renderOverlay() {
  const ph = S.phase;
  if (ph !== 'hand_end' && ph !== 'match_end') { if (overlayKey && !overlayKey.startsWith('menu') && !overlayKey.startsWith('leave') && !overlayKey.startsWith('rules')) hideOverlay(); overlayHidden = ''; return; }
  const key = ph + S.round;
  if (overlayHidden === key) return;
  const hr = S.handResult; if (!hr) return;
  const seated = my() !== null;
  if (overlayKey === key) {
    // keep the overlay, just refresh buttons if needed
    return;
  }
  overlayKey = key;
  if (ph === 'hand_end') {
    showOverlay(`<div class="modal"><h3>Round ${hr.round} complete</h3><p>${S.round === 1 ? 'First round — no calls.' : 'Calls vs tricks won'}</p>${resultTable(hr.rows)}
      <div class="act-row">${seated ? '<button class="btn primary" data-act="continue">Next round <span id="cd"></span></button>' : ''}<button class="btn" data-act="hide-overlay">View table</button></div></div>`);
    const bn = hr.rows.filter((r) => r.bonus);
    if (bn.length) { confetti(); Snd.play('bonus'); callout(`<small>BONUS WON</small><b>${bn.map((r) => esc(nameOf(r.seat))).join(' & ')}</b><span>+${S.bonus.points} points</span>`, 'bonus', 3200); }
    let left = Math.round((S.msLeft || 0) / 1000);
    const cd = $('#cd'); const tick = () => { if (cd) cd.textContent = left > 0 ? `(${left})` : ''; left--; };
    clearInterval(countdownTimer); tick(); countdownTimer = setInterval(tick, 1000);
  } else {
    const w = S.winner;
    showOverlay(`<div class="modal"><div class="crown">🏆</div><h3>${esc(nameOf(w))} wins!</h3><p>${w === my() ? 'You took the match — well played.' : 'Final scores'}</p>${resultTable(hr.rows, w)}
      <div class="act-row">${seated ? '<button class="btn primary" data-act="newgame">New game</button>' : ''}<button class="btn danger" data-act="leave-yes">Leave room</button></div>
      <p style="margin:12px 0 0;font-size:.8rem">New game keeps everyone at the table and clears the scores and chat.</p></div>`);
    confetti();
  }
}

function confetti() {
  const cols = ['#ecd592', '#c9a24b', '#7be0a6', '#fbf6ea', '#e0505f'];
  for (let i = 0; i < 90; i++) {
    const c = el('i', 'confetti'); c.style.left = Math.random() * 100 + 'vw'; c.style.background = cols[i % cols.length];
    c.style.animationDuration = 2.4 + Math.random() * 2.6 + 's'; c.style.animationDelay = Math.random() * 0.9 + 's';
    c.style.transform = `rotate(${Math.random() * 360}deg)`;
    document.body.appendChild(c); setTimeout(() => c.remove(), 6500);
  }
}

function menuModal() {
  overlayKey = 'menu';
  showOverlay(`<div class="modal"><h3>Menu</h3><div class="act-row" style="flex-direction:column;margin-top:14px">
    <button class="btn" data-act="copy">Copy invite link</button>
    <button class="btn" data-act="rules">How to play</button>
    <button class="btn danger" data-act="leave-ask">Leave room</button>
    <button class="btn primary" data-act="close-modal">Back to the table</button></div></div>`);
}
function rulesModal() {
  overlayKey = 'rules';
  showOverlay(`<div class="modal" style="text-align:left;max-height:88dvh;overflow:auto"><h3 style="text-align:center">How to play</h3>
    <p style="color:var(--txt);margin:8px 0"><b>Cards</b>: Love ♥, Dice ♦, Chira ♣ and Trump ♠ (Pan). Ace is highest, 2 lowest. Trump beats every other suit.</p>
    <p style="color:var(--txt);margin:8px 0"><b>Round 1</b>: no calls — win as many tricks as you can. <b>From round 2</b>: each player calls how many tricks they will win (min 2, total at least 13). If the total is below 13, everyone can agree to reshuffle.</p>
    <p style="color:var(--txt);margin:8px 0"><b>Playing</b>: the player right of the dealer leads (not Trump until it has been played). Follow the led suit and play higher if you can. No card of that suit? Play a Trump and beat any Trump already played; if none of your Trumps can beat it, play any card. No Trump? Play anything. When Trump is led, everyone must follow with Trump and play higher if they can; a lower Trump is fine when they cannot.</p>
    <p style="color:var(--txt);margin:8px 0"><b>Scoring</b>: win your call or one extra trick and you score the call; win fewer, or two or more extra, and you lose it. <b>Bonus call</b>: call 8 or more and win exactly that many or one more for 13 points. First to the target score wins.</p>
    <p style="color:var(--txt);margin:8px 0"><b>Buying cards</b>: if the four calls add up to less than 13, a player can buy another player's cards. You get their hand and call their call + 1; they get your old hand and your call.</p>
    <div class="act-row"><button class="btn primary" data-act="close-modal">Got it</button></div></div>`);
}
function leaveModal() {
  const inMatch = S && S.phase !== 'lobby' && my() !== null;
  overlayKey = 'leave';
  showOverlay(`<div class="modal"><h3>Leave this table?</h3><p>${inMatch ? (S.spectators.length ? 'The first person watching will take over your cards and score.' : 'Nobody is waiting, so the game pauses until someone joins with the code.') : 'You can rejoin later with the room code.'}</p>
    <div class="act-row"><button class="btn" data-act="close-modal">Stay</button><button class="btn danger" data-act="leave-yes">Leave</button></div></div>`);
}

/* ===================================================================== */
/* toasts & misc                                                          */
/* ===================================================================== */
function toast(msg, kind) {
  const t = el('div', 'toast ' + (kind || '')); t.textContent = msg;
  const box = $('#toasts'); box.appendChild(t);
  while (box.children.length > 3) box.removeChild(box.firstChild);
  setTimeout(() => t.remove(), 2800);
}
function copyInvite() {
  const url = `${location.origin}/?room=${S ? S.code : ''}`;
  const done = () => toast('Invite link copied — send it to your friends', 'info');
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(url).then(done, () => window.prompt('Copy this link:', url));
  else window.prompt('Copy this link:', url);
}

/* ===================================================================== */
/* actions (event delegation)                                             */
/* ===================================================================== */
document.addEventListener('click', (e) => {
  const t = e.target.closest('[data-act]');
  if (!t) return;
  Snd.init();
  const a = t.dataset.act;
  switch (a) {
    case 'copy': copyInvite(); break;
    case 'start': send({ t: 'start' }); break;
    case 'shuffle': send({ t: 'shuffle' }); break;
    case 'target': send({ t: 'settings', target: S.settings.target + Number(t.dataset.d) }); break;
    case 'tog-over': send({ t: 'settings', overLimit: !S.settings.overLimit }); break;
    case 'tog-r1': send({ t: 'settings', round1Points: !S.settings.round1Points }); break;
    case 'call-minus': myCall = Math.max(2, myCall - 1); renderPanels(); break;
    case 'call-plus': myCall = Math.min(13, myCall + 1); renderPanels(); break;
    case 'call-set': myCall = Number(t.dataset.v); renderPanels(); break;
    case 'call-lock': send({ t: 'call', value: myCall, locked: true }); break;
    case 'call-unlock': send({ t: 'call', locked: false }); break;
    case 'reshuffle': send({ t: 'reshuffle', on: !S.reshuffle.votes.includes(my()) }); break;
    case 'buy': send({ t: 'buy', from: Number(t.dataset.from) }); break;
    case 'continue': send({ t: 'continue' }); break;
    case 'newgame': hideOverlay(); send({ t: 'newgame' }); break;
    case 'hide-overlay': overlayHidden = overlayKey; hideOverlay(); overlayHidden = (S.phase + S.round); break;
    case 'leave-ask': leaveModal(); break;
    case 'leave-yes': send({ t: 'leave' }); break;
    case 'rules': rulesModal(); break;
    case 'close-modal': hideOverlay(); if (S) renderOverlay(); break;
  }
});

function initGameUI() {
  $('#hand').addEventListener('click', (e) => { const c = e.target.closest('.card'); if (c) onCardClick(c); });
  $('#btn-code').onclick = copyInvite;
  $('#btn-menu').onclick = menuModal;
  $('#btn-sound').onclick = () => { Snd.on = !Snd.on; store.set('spread.snd', Snd.on ? '1' : '0'); Snd.init(); if (S) renderTop(); };
  $$('.tab').forEach((b) => { if (b.dataset.tab) b.onclick = () => setTab(b.dataset.tab); });
  $('#side-close').onclick = closeSide;
  $$('#bottomnav button').forEach((b) => (b.onclick = () => (sideOpen && activeTab === b.dataset.open ? closeSide() : openSide(b.dataset.open))));
  $('#chat-form').onsubmit = (e) => {
    e.preventDefault(); const i = $('#chat-input'); const text = i.value.trim();
    if (text) { send({ t: 'chat', text }); i.value = ''; }
  };
  window.addEventListener('resize', () => { if (S) layoutHand(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && (!ws || ws.readyState > 1)) connect(); });
  setInterval(() => { if (S && S.phase === 'hand_end') { /* countdown handled by interval */ } }, 5000);
}

/* ===================================================================== */
/* boot                                                                   */
/* ===================================================================== */
Cards.install();
initLanding();
initGameUI();
if (session) { landingMsg('Reconnecting to your table…'); connect(); }
else connect();
})();
