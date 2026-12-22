import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { saveOrder, type Order } from '../src/orders.ts';
import { ordersPage } from '../src/search.ts';
import { reset } from '../src/store.ts';

beforeEach(async () => {
  reset();
  for (let i = 1; i <= 25; i++) {
    const order: Order = { id: `o${i}`, owner: 'ann', items: [], totalCents: 0, status: 'placed' };
    await saveOrder(order);
  }
});

test('a page asked for with an empty query holds the first 20 orders', async () => {
  assert.equal((await ordersPage('ann', {})).length, 20);
});

test('a page asked for with a size holds that many orders', async () => {
  assert.equal((await ordersPage('ann', { size: '5' })).length, 5);
});
