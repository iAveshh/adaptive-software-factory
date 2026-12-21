import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { del, failNext, get, keys, reset, set } from '../src/store.ts';

beforeEach(() => reset());

test('set then get', async () => {
  await set('a', '1');
  assert.equal(await get('a'), '1');
  assert.equal(await get('b'), undefined);
});

test('del says whether the key was there', async () => {
  await set('a', '1');
  assert.equal(await del('a'), true);
  assert.equal(await del('a'), false);
});

test('keys lists a prefix in order', async () => {
  await set('x:2', 'b');
  await set('x:1', 'a');
  await set('y:1', 'c');
  assert.deepEqual(await keys('x:'), ['x:1', 'x:2']);
});

test('failNext makes the next calls fail, then it recovers', async () => {
  failNext(2);
  await assert.rejects(get('a'), /unavailable/);
  await assert.rejects(set('a', '1'), /unavailable/);
  await set('a', '1');
  assert.equal(await get('a'), '1');
});
