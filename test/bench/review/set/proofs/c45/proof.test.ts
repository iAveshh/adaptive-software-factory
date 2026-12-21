import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { holdActive, holdCart } from '../src/holds.ts';
import { reset } from '../src/store.ts';

beforeEach(() => reset());

test('a checkout hold ends 15 minutes after it is made', async () => {
  await holdCart('ann', 0);
  assert.equal(await holdActive('ann', 14 * 60_000), true);
  assert.equal(await holdActive('ann', 16 * 60_000), false);
});
