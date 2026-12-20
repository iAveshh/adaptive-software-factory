import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { setStock, stockOf } from '../src/inventory.ts';
import { clearLog, entries } from '../src/log.ts';
import { getOrder, listOrders, placeOrder } from '../src/orders.ts';
import { reset } from '../src/store.ts';

beforeEach(async () => {
  reset();
  clearLog();
  await setStock('pen', 10);
});

test('placeOrder reserves stock, saves the order and logs it', async () => {
  const order = await placeOrder('ann', [{ sku: 'pen', qty: 3, unitCents: 150 }]);
  assert.equal(order.status, 'placed');
  assert.equal(order.totalCents, 450);
  assert.equal(await stockOf('pen'), 7);
  assert.deepEqual(await getOrder(order.id), order);
  assert.equal(entries()[0]!.event, 'order.placed');
});

test('placeOrder refuses an empty cart', async () => {
  await assert.rejects(placeOrder('ann', []), /empty/);
});

test('placeOrder refuses more than is in stock', async () => {
  await assert.rejects(placeOrder('ann', [{ sku: 'pen', qty: 11, unitCents: 150 }]), /only 10 of pen/);
  assert.equal((await listOrders()).length, 0);
});

test('listOrders lists every saved order', async () => {
  await placeOrder('ann', [{ sku: 'pen', qty: 1, unitCents: 150 }]);
  await placeOrder('bob', [{ sku: 'pen', qty: 2, unitCents: 150 }]);
  assert.deepEqual((await listOrders()).map((o) => o.owner).sort(), ['ann', 'bob']);
});
