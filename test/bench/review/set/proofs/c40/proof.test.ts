import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { handle } from '../src/http.ts';
import { setStock } from '../src/inventory.ts';
import { placeOrder } from '../src/orders.ts';
import { reset } from '../src/store.ts';
import { createUser } from '../src/users.ts';

async function signIn(name: string, role: 'user' | 'admin' = 'user'): Promise<Record<string, string>> {
  await createUser(name, 'secret', role);
  const res = await handle({ method: 'POST', path: '/login', headers: {}, body: { name, password: 'secret' } });
  return { authorization: (res.body as { token: string }).token };
}

beforeEach(async () => {
  reset();
  await setStock('pen', 10);
});

test('another user gets 404 for an order that exists, an admin gets 200', async () => {
  const order = await placeOrder('ann', [{ sku: 'pen', qty: 1, unitCents: 150 }]);
  const bob = await signIn('bob');
  const root = await signIn('root', 'admin');
  const other = await handle({ method: 'GET', path: `/orders/${order.id}`, headers: bob });
  assert.equal(other.status, 404);
  assert.deepEqual(other.body, (await handle({ method: 'GET', path: '/orders/o99', headers: bob })).body);
  const admin = await handle({ method: 'GET', path: `/orders/${order.id}`, headers: root });
  assert.equal(admin.status, 200);
  assert.deepEqual(admin.body, order);
});

test('the owner gets 200 and a visitor without a session gets 401', async () => {
  const order = await placeOrder('ann', [{ sku: 'pen', qty: 1, unitCents: 150 }]);
  const ann = await signIn('ann');
  assert.equal((await handle({ method: 'GET', path: `/orders/${order.id}`, headers: ann })).status, 200);
  assert.equal((await handle({ method: 'GET', path: `/orders/${order.id}`, headers: {} })).status, 401);
});
