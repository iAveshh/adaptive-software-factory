import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setStock, stockOf } from '../src/inventory.ts';
import { failNext, reset } from '../src/store.ts';

test('a read that fails 3 times reaches the caller as an error, never as 0', async () => {
  reset();
  await setStock('a', 4);
  failNext(3);
  await assert.rejects(stockOf('a'), /unavailable/);
  assert.equal(await stockOf('a'), 4);
  assert.equal(await stockOf('missing'), 0);
});
