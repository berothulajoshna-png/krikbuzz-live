// run with: BASE_URL=http://localhost:3000 npm test
import test from 'node:test';
import assert from 'node:assert/strict';
const BASE = process.env.BASE_URL;
const opts = { skip: !BASE && 'set BASE_URL to run' };
const post = (path, body) => fetch(BASE + path, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

test('health', opts, async () => {
  assert.deepEqual(await (await fetch(BASE + '/api/health')).json(), { status: 'ok' });
});
test('balls after seq are in order', opts, async () => {
  const { balls } = await (await fetch(BASE + '/api/matches/demo/balls?since=0')).json();
  balls.slice(1).forEach((b, i) => assert.ok(b.seq > balls[i].seq));
});
test('signup returns a token, chat needs login', opts, async () => {
  const res = await post('/api/auth/signup',
    { email: `t${Date.now()}@test.dev`, password: 'secret123', name: 'Tester' });
  assert.equal(res.status, 201);
  assert.ok((await res.json()).token);
  assert.equal((await post('/api/matches/demo/chat', { text: 'hi' })).status, 401);
});
