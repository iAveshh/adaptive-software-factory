import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { setStock, stockOf } from '../src/inventory.ts';
import { placeOrder } from '../src/orders.ts';
import { sleep } from '../src/retry.ts';
import { reset } from '../src/store.ts';

beforeEach(() => reset());

test('an order with a line that is short takes no stock, also after the other reservations are over', async () => {
  await setStock('a', 5);
  await setStock('b', 0);
  await setStock('c', 5);
  await assert.rejects(placeOrder('ann', [{ sku: 'a', qty: 1, unitCents: 100 }, { sku: 'b', qty: 1, unitCents: 100 }, { sku: 'c', qty: 1, unitCents: 100 }]), /only 0 of b/);
  await sleep(20);
  assert.equal(await stockOf('a'), 5);
  assert.equal(await stockOf('b'), 0);
  assert.equal(await stockOf('c'), 5);
});
