import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sleep } from '../src/retry.ts';

test('sleep waits at least the time asked', async () => {
  const start = Date.now();
  await sleep(20);
  assert.ok(Date.now() - start >= 15);
});

test('sleep gives a promise', () => {
  assert.ok(sleep(0) instanceof Promise);
});
