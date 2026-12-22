import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { recentOrders } from '../src/history.ts';
import { saveOrder, type Order } from '../src/orders.ts';
import { reset } from '../src/store.ts';

const order = (id: string, owner: string): Order => ({ id, owner, items: [], totalCents: 0, status: 'placed' });

beforeEach(async () => {
  reset();
  for (const [id, owner] of [['o1', 'ann'], ['o2', 'ann'], ['o3', 'ann'], ['o4', 'bob']] as const) await saveOrder(order(id, owner));
});

test('the most recent two orders of an owner are the last two placed', async () => {
  assert.deepEqual((await recentOrders('ann', 2)).map((o) => o.id), ['o2', 'o3']);
});

test('a number that is more than the owner has gives all of the orders in the order placed', async () => {
  assert.deepEqual((await recentOrders('ann', 9)).map((o) => o.id), ['o1', 'o2', 'o3']);
});
