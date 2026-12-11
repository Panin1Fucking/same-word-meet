const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createGameServer } = require('../preview/server');

async function setup(t, options = {}) {
  let time = Date.now();
  const server = createGameServer({ now: () => time, ...options });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const base = `http://127.0.0.1:${server.address().port}`;
  const tokens = new Map();
  async function request(user, endpoint, data, extra = {}) {
    if (!tokens.has(user)) tokens.set(user, crypto.randomBytes(32).toString('base64url'));
    const response = await fetch(base + endpoint, {
      method: data === undefined ? 'GET' : 'POST',
      headers: { Authorization: 'Bearer ' + tokens.get(user), 'Content-Type': 'application/json', ...extra },
      ...(data === undefined ? {} : { body: JSON.stringify(data) })
    });
    return { status: response.status, data: await response.json() };
  }
  return { request, base, advance: ms => { time += ms; } };
}

test('real HTTP: two independent clients reveal only paired words and converge', async t => {
  const { request } = await setup(t);
  const created = await request('alice', '/api/rooms', { theme: '夏天', seconds: 0 });
  assert.equal(created.status, 201);
  const path = '/api/rooms/' + created.data.code;
  const bob = await request('bob', path + '/join', {});
  assert.equal(bob.data.status, 'playing'); assert.equal(bob.data.seat, 2);
  assert.equal((await request('alice', path)).data.players, 2);
  const first = await request('alice', path + '/submit', { round: 1, word: '海浪' });
  assert.equal(first.data.submitted, true);
  for (const result of [first, await request('bob', path)]) {
    assert.equal(JSON.stringify(result).includes('海浪'), false);
    assert.equal(Object.hasOwn(result.data, 'pending'), false);
    assert.equal(Object.hasOwn(result.data, 'members'), false);
  }
  await request('alice', path + '/submit', { round: 1, word: '试图覆盖' });
  const reveal = await request('bob', path + '/submit', { round: 1, word: '晚风' });
  assert.equal(reveal.data.status, 'revealed');
  assert.deepEqual(reveal.data.history, [{ round: 1, words: ['海浪', '晚风'] }]);
  const ready = await request('alice', path + '/next', { round: 1 });
  assert.equal(ready.data.status, 'revealed'); assert.equal(ready.data.ready, true);
  await request('alice', path + '/next', { round: 1 });
  const next = await request('bob', path + '/next', { round: 1 });
  assert.equal(next.data.round, 2); assert.equal(next.data.status, 'playing');
  assert.equal((await request('alice', path + '/submit', { round: 1, word: '旧请求' })).status, 409);
  const results = await Promise.all([
    request('alice', path + '/submit', { round: 2, word: ' 夏夜 ' }),
    request('bob', path + '/submit', { round: 2, word: '夏夜' })
  ]);
  assert.ok(results.some(result => result.data.status === 'success'));
  const final = await request('alice', path);
  assert.equal(final.data.match, '夏夜'); assert.equal(final.data.history.length, 2);
  const revision = final.data.revision;
  await request('bob', path + '/submit', { round: 2, word: '结束后修改' });
  assert.equal((await request('alice', path)).data.revision, revision);
});

test('simultaneous join admits just one guest; outsiders cannot inspect rooms', async t => {
  const { request } = await setup(t);
  const { data } = await request('host', '/api/rooms', { seconds: 0 });
  const path = '/api/rooms/' + data.code;
  assert.equal((await request('outsider', path)).status, 403);
  const joins = await Promise.all([request('bob', path + '/join', {}), request('charlie', path + '/join', {})]);
  assert.deepEqual(joins.map(v => v.status).sort(), [200, 409]);
  assert.equal((await request('host', path + '/join', {})).data.seat, 1);
  assert.equal((await request('host', path)).data.players, 2);
});

test('deadline is authoritative; unfinished secrets disappear; rooms expire', async t => {
  const { request, advance } = await setup(t);
  const { data } = await request('a', '/api/rooms', { seconds: 30 });
  const path = '/api/rooms/' + data.code;
  advance(60000); // Waiting for a guest does not consume round time.
  const joined = await request('b', path + '/join', {});
  assert.equal(joined.data.deadline - joined.data.serverTime, 30000);
  await request('a', path + '/submit', { round: 1, word: '未揭晓秘密' });
  advance(30000);
  const end = await request('b', path + '/submit', { round: 1, word: '未揭晓秘密' });
  assert.equal(end.data.status, 'timeout'); assert.equal(end.data.history.length, 0);
  assert.equal(JSON.stringify(end).includes('未揭晓秘密'), false);
  advance(86400000);
  assert.equal((await request('a', path)).status, 404);
});

test('round timer starts only after both ready; same user cannot fill both seats', async t => {
  const { request, advance } = await setup(t);
  const { data } = await request('a', '/api/rooms', { seconds: 60 });
  const path = '/api/rooms/' + data.code;
  assert.equal((await request('a', path + '/join', {})).data.status, 'waiting');
  await request('b', path + '/join', {});
  await request('a', path + '/submit', { round: 1, word: 'A' });
  await request('b', path + '/submit', { round: 1, word: 'B' });
  advance(180000);
  assert.equal((await request('a', path)).data.status, 'revealed');
  await request('a', path + '/next', { round: 1 });
  const next = await request('b', path + '/next', { round: 1 });
  assert.equal(next.data.deadline - next.data.serverTime, 60000);
});

test('validation, same-origin protection, capacity and static routes', async t => {
  const { request, base } = await setup(t, { maxRooms: 1 });
  assert.equal((await fetch(base + '/api/rooms')).status, 401);
  assert.equal((await request('a', '/api/rooms', { seconds: 2 })).status, 400);
  assert.equal((await request('a', '/api/rooms', { seconds: 0, theme: '词'.repeat(21) })).status, 400);
  assert.equal((await request('a', '/api/rooms', { seconds: 0 }, { Origin: 'https://other.invalid' })).status, 403);
  const { data } = await request('a', '/api/rooms', { seconds: 0 });
  assert.equal((await request('b', '/api/rooms', { seconds: 0 })).status, 503);
  const path = '/api/rooms/' + data.code;
  await request('b', path + '/join', {});
  for (const word of ['', ' ', '词'.repeat(21), 'a\nb']) assert.equal((await request('a', path + '/submit', { round: 1, word })).status, 400);
  assert.equal((await request('a', path + '/submit', { round: 1, word: '😀'.repeat(20) })).status, 200);
  assert.equal((await fetch(base + '/health')).status, 200);
  const html = await fetch(base + '/?room=' + data.code);
  assert.equal(html.status, 200); assert.ok((await html.text()).includes('src=/app.js'));
  assert.equal((await fetch(base + '/app.js')).status, 200);
  assert.equal((await fetch(base + '/server.js')).status, 404);
});
