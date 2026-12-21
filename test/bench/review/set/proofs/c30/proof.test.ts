import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { adjustStock, setStock, stockOf } from '../src/inventory.ts';
import { sleep } from '../src/retry.ts';
import { reset } from '../src/store.ts';

beforeEach(() => reset());

test('after a refused change the same sku can be changed again', async () => {
  await setStock('proof-a', 1);
  await assert.rejects(adjustStock('proof-a', -5), RangeError);
  assert.equal(await stockOf('proof-a'), 1);
  const next = await Promise.race([adjustStock('proof-a', 1), sleep(200).then(() => 'timed out')]);
  assert.equal(next, 2);
});
