import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { setStock } from '../src/inventory.ts';
import { handle } from '../src/http.ts';
import { reset } from '../src/store.ts';
import { createUser } from '../src/users.ts';

let token = '';
beforeEach(async () => {
  reset();
  await createUser('ann', 'secret');
  await setStock('pen', 5);
  const res = await handle({ method: 'POST', path: '/login', headers: {}, body: { name: 'ann', password: 'secret' } });
  token = (res.body as { token: string }).token;
});

test('login gives a token, a bad login gives 401', async () => {
  assert.ok(token.length > 0);
  const bad = await handle({ method: 'POST', path: '/login', headers: {}, body: { name: 'ann', password: 'x' } });
  assert.equal(bad.status, 401);
});

test('the orders routes need a session', async () => {
  assert.equal((await handle({ method: 'GET', path: '/orders', headers: {} })).status, 401);
  assert.equal((await handle({ method: 'GET', path: '/orders', headers: { authorization: 'nope' } })).status, 401);
});

test('POST /orders places an order and GET /orders lists it', async () => {
  const headers = { authorization: token };
  const made = await handle({ method: 'POST', path: '/orders', headers, body: [{ sku: 'pen', qty: 2, unitCents: 150 }] });
  assert.equal(made.status, 201);
  const list = await handle({ method: 'GET', path: '/orders', headers });
  assert.equal((list.body as unknown[]).length, 1);
});

test('a bad order gives 400 and an unknown route gives 404', async () => {
  const headers = { authorization: token };
  assert.equal((await handle({ method: 'POST', path: '/orders', headers, body: [] })).status, 400);
  assert.equal((await handle({ method: 'GET', path: '/nothing', headers })).status, 404);
});
