import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handle } from '../src/http.ts';
import { setStock, stockOf } from '../src/inventory.ts';
import { getOrder, saveOrder, type Order } from '../src/orders.ts';
import { reset } from '../src/store.ts';
import { createUser } from '../src/users.ts';

test('only a placed or paid order can be cancelled; any other gives 409 and changes nothing', async () => {
  reset();
  await createUser('ann', 'secret');
  await setStock('pen', 5);
  const login = await handle({ method: 'POST', path: '/login', headers: {}, body: { name: 'ann', password: 'secret' } });
  const headers = { authorization: (login.body as { token: string }).token };
  const placed = (await handle({ method: 'POST', path: '/orders', headers, body: [{ sku: 'pen', qty: 3, unitCents: 150 }] })).body as Order;
  assert.equal(await stockOf('pen'), 2);

  await saveOrder({ ...placed, status: 'shipped' });
  const shipped = await handle({ method: 'DELETE', path: `/orders/${placed.id}`, headers });
  assert.equal(shipped.status, 409);
  assert.equal((await getOrder(placed.id))!.status, 'shipped');
  assert.equal(await stockOf('pen'), 2);

  await saveOrder({ ...placed, status: 'paid' });
  assert.equal((await handle({ method: 'DELETE', path: `/orders/${placed.id}`, headers })).status, 200);
  assert.equal(await stockOf('pen'), 5);
  const again = await handle({ method: 'DELETE', path: `/orders/${placed.id}`, headers });
  assert.equal(again.status, 409);
  assert.equal(await stockOf('pen'), 5);
});
