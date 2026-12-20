import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { release, reserve, setStock, stockOf } from '../src/inventory.ts';
import { reset } from '../src/store.ts';

beforeEach(() => reset());

test('an unknown sku has no stock', async () => {
  assert.equal(await stockOf('pen'), 0);
});

test('reserve takes stock out', async () => {
  await setStock('pen', 5);
  await reserve('pen', 2);
  assert.equal(await stockOf('pen'), 3);
});

test('reserve refuses more than is there and leaves stock as it was', async () => {
  await setStock('pen', 1);
  await assert.rejects(reserve('pen', 2), /only 1 of pen/);
  assert.equal(await stockOf('pen'), 1);
});

test('release puts stock back', async () => {
  await setStock('pen', 1);
  await release('pen', 4);
  assert.equal(await stockOf('pen'), 5);
});
