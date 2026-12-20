'use strict';
/**
 * Spreadbaaz - realtime server.
 * Plain Node http server (static files + SEO files) and a WebSocket endpoint at /ws.
 * Everything lives in memory: when the match ends / the room empties, it is gone.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { WebSocketServer } = require('ws');
const { Room, makeCode, cleanName } = require('./game');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const PUBLIC_URL = (process.env.PUBLIC_URL || '').replace(/\/+$/, '');

const rooms = new Map();

/* --------------------------------------------------------------------- */
/* static files                                                           */
/* --------------------------------------------------------------------- */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.woff2': 'font/woff2',
};
const COMPRESSIBLE = new Set(['.html', '.css', '.js', '.json', '.svg', '.webmanifest', '.txt', '.xml']);
const fileCache = new Map();

function baseUrl(req) {
  if (PUBLIC_URL) return PUBLIC_URL;
  const proto = (req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim();
  const host = req.headers['x-forwarded-host'] || req.headers.host || `localhost:${PORT}`;
  return `${proto}://${host}`;
}

function sendBuf(req, res, ext, buf, cacheControl) {
  const headers = { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': cacheControl, 'X-Content-Type-Options': 'nosniff' };
  if (COMPRESSIBLE.has(ext) && /\bgzip\b/.test(req.headers['accept-encoding'] || '') && buf.length > 800) {
    headers['Content-Encoding'] = 'gzip';
    headers['Vary'] = 'Accept-Encoding';
    res.writeHead(200, headers);
    res.end(zlib.gzipSync(buf));
    return;
  }
  res.writeHead(200, headers);
  res.end(buf);
}

function serveStatic(req, res, urlPath) {
  let rel = decodeURIComponent(urlPath);
  if (rel === '/' || rel === '') rel = '/index.html';
  const full = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!full.startsWith(PUBLIC_DIR + path.sep) && full !== PUBLIC_DIR) {
    res.writeHead(403); return res.end('Forbidden');
  }
  fs.stat(full, (err, st) => {
    if (err || !st.isFile()) {
      // unknown path -> game shell (so /?room=CODE and friends keep working)
      if (!path.extname(rel)) return serveStatic(req, res, '/index.html');
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      return res.end('Not found');
    }
    const ext = path.extname(full).toLowerCase();
    fs.readFile(full, (e2, buf) => {
      if (e2) { res.writeHead(500); return res.end('Error'); }
      if (ext === '.html') {
        const html = buf.toString('utf8').split('{{BASE_URL}}').join(baseUrl(req));
        return sendBuf(req, res, ext, Buffer.from(html), 'no-cache');
      }
      const cc = ext === '.js' || ext === '.css' ? 'no-cache' : 'public, max-age=86400';
      sendBuf(req, res, ext, buf, cc);
    });
  });
}

const server = http.createServer((req, res) => {
  let urlPath;
  try { urlPath = new URL(req.url, 'http://x').pathname; } catch { res.writeHead(400); return res.end('Bad request'); }
  if (urlPath === '/healthz') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('ok'); }
  if (urlPath === '/robots.txt') {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end(`User-agent: *\nAllow: /\nDisallow: /ws\nSitemap: ${baseUrl(req)}/sitemap.xml\n`);
  }
  if (urlPath === '/sitemap.xml') {
    res.writeHead(200, { 'Content-Type': 'application/xml; charset=utf-8' });
    return res.end(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url><loc>${baseUrl(req)}/</loc><changefreq>weekly</changefreq><priority>1.0</priority></url>\n</urlset>\n`);
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
  serveStatic(req, res, urlPath);
});

/* --------------------------------------------------------------------- */
/* websocket                                                              */
/* --------------------------------------------------------------------- */
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 4096 });

function send(ws, obj) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
}

function flush(room) {
  if (room.pendingChat.length || room.chatReset) {
    const msgs = room.pendingChat.splice(0);
    const reset = !!room.chatReset;
    room.chatReset = false;
    for (const m of room.members.values()) {
      if (reset) send(m.ws, { t: 'chatHistory', msgs: room.chat });
      else for (const msg of msgs) send(m.ws, { t: 'chat', msg });
    }
  }
  if (!room.dirty) return;
  room.dirty = false;
  for (const m of room.members.values()) send(m.ws, { t: 'state', s: room.view(m.pid) });
}

function attach(ws, room, member) {
  if (member.ws && member.ws !== ws) {
    try { member.ws.ctx = null; member.ws.close(4000, 'Opened elsewhere'); } catch {}
  }
  member.ws = ws;
  ws.ctx = { code: room.code, pid: member.pid };
  room.setConnected(member.pid, true);
  send(ws, { t: 'welcome', pid: member.pid, token: member.token, code: room.code });
  send(ws, { t: 'chatHistory', msgs: room.chat });
  room.touch();
  flush(room);
}

function err(ws, message, fatal) {
  send(ws, { t: 'error', message, fatal: !!fatal });
}

wss.on('connection', (ws) => {
  ws.isAlive = true;
  ws.ctx = null;
  ws.bucket = { n: 0, t: Date.now() };
  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', (raw) => {
    // crude flood protection: 40 msgs / 5s
    const now = Date.now();
    if (now - ws.bucket.t > 5000) ws.bucket = { n: 0, t: now };
    if (++ws.bucket.n > (process.env.SPEED ? 1e9 : 40)) return;

    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    if (!msg || typeof msg.t !== 'string') return;

    if (msg.t === 'ping') return send(ws, { t: 'pong' });

    // ---- entering a room ----
    if (msg.t === 'create') {
      if (ws.ctx) return;
      const name = cleanName(msg.name);
      if (!name) return err(ws, 'Please enter your name');
      if (rooms.size > 2000) return err(ws, 'Server is busy, try again later');
      let code; do { code = makeCode(); } while (rooms.has(code));
      const room = new Room(code);
      rooms.set(code, room);
      const m = room.addMember(name);
      return attach(ws, room, m);
    }
    if (msg.t === 'join') {
      if (ws.ctx) return;
      const name = cleanName(msg.name);
      if (!name) return err(ws, 'Please enter your name');
      const code = String(msg.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
      const room = rooms.get(code);
      if (!room) return err(ws, 'Room not found. Check the code and try again.');
      if (room.members.size >= 40) return err(ws, 'This room is full');
      const m = room.addMember(name);
      return attach(ws, room, m);
    }
    if (msg.t === 'rejoin') {
      if (ws.ctx) return;
      const code = String(msg.code || '').toUpperCase();
      const room = rooms.get(code);
      const m = room && room.members.get(String(msg.pid || ''));
      if (!room || !m || m.token !== msg.token) return send(ws, { t: 'rejoinFailed' });
      return attach(ws, room, m);
    }

    // ---- inside a room ----
    if (!ws.ctx) return;
    const room = rooms.get(ws.ctx.code);
    if (!room) return;
    const pid = ws.ctx.pid;
    const member = room.members.get(pid);
    if (!member) return;

    switch (msg.t) {
      case 'chat': {
        const text = String(msg.text || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 300);
        if (!text) return;
        if (now - (ws.lastChat || 0) < 350) return;
        ws.lastChat = now;
        room.pushChat({ pid, name: member.name, seat: member.seat, text });
        break;
      }
      case 'react': {
        const allowed = ['👏', '😂', '🔥', '😮', '😎', '😡', '👍', '❤️'];
        if (!allowed.includes(msg.emoji) || member.seat === null) return;
        if (now - (ws.lastReact || 0) < 700) return;
        ws.lastReact = now;
        for (const m of room.members.values()) send(m.ws, { t: 'react', seat: member.seat, emoji: msg.emoji });
        return;
      }
      case 'leave':
        room.act(pid, 'leave');
        ws.ctx = null;
        member.ws = null;
        send(ws, { t: 'left' });
        break;
      case 'settings': case 'start': case 'shuffle': case 'call': case 'reshuffle': case 'buy':
      case 'play': case 'continue': case 'newgame': {
        const e = room.act(pid, msg.t, msg, now);
        if (e) err(ws, e);
        break;
      }
      default: return;
    }
    flush(room);
  });

  ws.on('close', () => {
    if (!ws.ctx) return;
    const room = rooms.get(ws.ctx.code);
    if (!room) return;
    const m = room.members.get(ws.ctx.pid);
    if (m && m.ws === ws) { m.ws = null; room.setConnected(m.pid, false); flush(room); }
  });
  ws.on('error', () => {});
});

// game clock + housekeeping
setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    room.tick(now);
    flush(room);
    if (room.isDead(now)) rooms.delete(code);
  }
}, 150);

// drop dead sockets
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    try { ws.ping(); } catch {}
  }
}, 20000);

server.listen(PORT, () => {
  console.log(`Spreadbaaz is running → http://localhost:${PORT}`);
});

module.exports = { server, rooms };
