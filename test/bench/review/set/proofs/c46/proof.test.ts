import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { checkout } from '../src/checkout.ts';
import { setStock } from '../src/inventory.ts';
import { failNext, reset } from '../src/store.ts';

beforeEach(() => reset());

test('a shortage is an answer to the caller, and a store fault is still an error', async () => {
  await setStock('pen', 1);
  const res = await checkout('ann', [{ sku: 'pen', qty: 2, unitCents: 150 }]);
  assert.equal(res.ok, false);
  if (!res.ok) assert.equal(res.reason, 'stock');
  failNext(1);
  await assert.rejects(checkout('ann', [{ sku: 'pen', qty: 1, unitCents: 150 }]), /unavailable/);
});
