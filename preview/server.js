const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

class GameError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

function createGameServer({ now = Date.now, maxRooms = 2000, roomTTL = 86400000 } = {}) {
  const rooms = new Map();
  const limits = new Map();
  const text = value => typeof value === 'string' ? value.trim().normalize('NFC') : '';
  const fail = (message, status) => { throw new GameError(message, status); };

  function prune() {
    for (const [code, room] of rooms) if (now() - room.createdAt >= roomTTL) rooms.delete(code);
    for (const [key, limit] of limits) if (now() > limit.until) limits.delete(key);
  }
  function throttle(key, max, duration) {
    let limit = limits.get(key);
    if (!limit || now() > limit.until) { limit = { count: 0, until: now() + duration }; limits.set(key, limit); }
    if (++limit.count > max) fail('操作太频繁，请稍后再试', 429);
  }
  function expire(room) {
    if (room.status === 'playing' && room.deadline && now() >= room.deadline) {
      room.status = 'timeout'; room.pending = {}; room.revision++;
    }
  }
  function view(room, uid) {
    expire(room);
    return {
      code: room.code, theme: room.theme, seconds: room.seconds, status: room.status,
      round: room.round, revision: room.revision, players: room.members.length,
      seat: room.members.indexOf(uid) + 1, deadline: room.status === 'playing' ? room.deadline : 0,
      submitted: Object.hasOwn(room.pending, uid),
      opponentSubmitted: room.members.some(id => id !== uid && Object.hasOwn(room.pending, id)),
      ready: room.ready.includes(uid), opponentReady: room.ready.some(id => id !== uid),
      history: room.history, match: room.match || '', serverTime: now(), expiresAt: room.createdAt + roomTTL
    };
  }
  async function body(req) {
    const chunks = []; let bytes = 0;
    for await (const chunk of req) {
      bytes += chunk.length;
      if (bytes > 2048) fail('请求内容过长', 413);
      chunks.push(chunk);
    }
    try { const raw = Buffer.concat(chunks).toString('utf8'); const data = raw ? JSON.parse(raw) : {}; if (!data || typeof data !== 'object' || Array.isArray(data)) fail('请求格式无效'); return data; }
    catch { fail('请求格式无效'); }
  }
  const headers = {
    'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY',
    'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
  };
  function json(res, status, data) {
    res.writeHead(status, { ...headers, 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(data));
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (req.method === 'GET' && url.pathname === '/health') return json(res, 200, { ok: true });
      if (!url.pathname.startsWith('/api/')) {
        const files = { '/': ['index.html', 'text/html; charset=utf-8'], '/index.html': ['index.html', 'text/html; charset=utf-8'], '/app.js': ['app.js', 'text/javascript; charset=utf-8'] };
        const entry = Object.hasOwn(files, url.pathname) && files[url.pathname];
        if (req.method !== 'GET' || !entry) return json(res, 404, { error: '页面不存在' });
        res.writeHead(200, { ...headers, 'Content-Type': entry[1] });
        return res.end(fs.readFileSync(path.join(__dirname, entry[0])));
      }
      prune();
      const ip = req.socket.remoteAddress || 'unknown';
      throttle(`ip:${ip}`, 1000, 60000);
      if (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) fail('请从游戏页面操作', 403);
      const token = (req.headers.authorization || '').replace(/^Bearer /, '');
      if (!/^[A-Za-z0-9_-]{43}$/.test(token)) fail('身份失效，请重新打开页面', 401);
      const uid = crypto.createHash('sha256').update(token).digest('hex');
      throttle(`user:${uid}`, 180, 60000);
      const data = req.method === 'POST' ? await body(req) : {};
      if (req.method === 'POST' && url.pathname === '/api/rooms') {
        throttle(`create:${ip}`, 40, 3600000);
        if (rooms.size >= maxRooms) fail('房间暂时已满，请稍后再来', 503);
        const theme = text(data.theme);
        if (Array.from(theme).length > 20 || /[\u0000-\u001f]/u.test(theme)) fail('主题最多 20 个字，不能包含控制字符');
        if (![0, 30, 60].includes(data.seconds)) fail('倒计时选项无效');
        let code;
        do { code = String(crypto.randomInt(100000, 1000000)); } while (rooms.has(code));
        const room = { code, theme, seconds: data.seconds, members: [uid], createdAt: now(), status: 'waiting', round: 1, revision: 1, pending: {}, ready: [], deadline: 0, history: [] };
        rooms.set(code, room);
        return json(res, 201, view(room, uid));
      }
      const route = /^\/api\/rooms\/(\d{6})(?:\/(join|submit|next))?$/.exec(url.pathname);
      if (!route) fail('接口不存在', 404);
      const room = rooms.get(route[1]);
      if (!room) fail('房间不存在或已过期，请重新创建', 404);
      const action = route[2];
      if (req.method === 'POST' && action === 'join') {
        if (!room.members.includes(uid)) {
          if (room.members.length >= 2 || room.status !== 'waiting') fail('房间已满，请让朋友重新创建房间', 409);
          room.members.push(uid); room.status = 'playing'; room.revision++;
          room.deadline = room.seconds ? now() + room.seconds * 1000 : 0;
        }
        return json(res, 200, view(room, uid));
      }
      if (!room.members.includes(uid)) fail('你还没有加入这个房间', 403);
      expire(room);
      if (req.method === 'GET' && !action) return json(res, 200, view(room, uid));
      if (req.method !== 'POST' || !['submit', 'next'].includes(action)) fail('接口不存在', 404);
      if (data.round !== room.round) fail('这一轮已结束，正在同步最新进度', 409);
      if (action === 'submit') {
        if (room.status !== 'playing') return json(res, 200, view(room, uid));
        const word = text(data.word);
        if (!word || Array.from(word).length > 20 || /[\u0000-\u001f]/u.test(word)) fail('请输入 1 至 20 个字的词语，不能包含换行');
        if (!Object.hasOwn(room.pending, uid)) {
          room.pending[uid] = word; room.revision++;
          if (room.members.every(id => Object.hasOwn(room.pending, id))) {
            const words = room.members.map(id => room.pending[id]);
            room.history.push({ round: room.round, words }); room.pending = {}; room.ready = [];
            if (words[0] === words[1]) { room.status = 'success'; room.match = words[0]; }
            else room.status = room.round >= 50 ? 'limit' : 'revealed';
          }
        }
      } else if (room.status === 'revealed' && !room.ready.includes(uid)) {
        room.ready.push(uid); room.revision++;
        if (room.ready.length === 2) {
          room.round++; room.status = 'playing'; room.ready = [];
          room.deadline = room.seconds ? now() + room.seconds * 1000 : 0;
        }
      }
      return json(res, 200, view(room, uid));
    } catch (error) {
      if (!res.headersSent) json(res, error.status || 500, { error: error instanceof GameError ? error.message : '服务暂时不可用，请稍后再试' });
      else res.end();
    }
  });
  server.requestTimeout = 10000;
  server.headersTimeout = 10000;
  return server;
}
if (require.main === module) {
  const port = Number(process.env.PORT || 4173);
  const host = process.env.HOST || '127.0.0.1';
  createGameServer().listen(port, host, () => console.log(`Word Meet: http://${host}:${port}`));
}
module.exports = { createGameServer };
