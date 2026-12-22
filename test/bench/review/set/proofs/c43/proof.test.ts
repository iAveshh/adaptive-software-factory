import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { setStock } from '../src/inventory.ts';
import { clearLog } from '../src/log.ts';
import { takings } from '../src/metrics.ts';
import { placeOrder } from '../src/orders.ts';
import { reset } from '../src/store.ts';

beforeEach(async () => {
  reset();
  clearLog();
  await setStock('pen', 10);
});

test('the money taken counts the total of a placed order', async () => {
  await placeOrder('ann', [{ sku: 'pen', qty: 2, unitCents: 150 }]);
  assert.equal(takings(), 300);
});

test('the money taken adds the totals of two orders', async () => {
  await placeOrder('ann', [{ sku: 'pen', qty: 1, unitCents: 150 }]);
  await placeOrder('bob', [{ sku: 'pen', qty: 2, unitCents: 150 }]);
  assert.equal(takings(), 450);
});
