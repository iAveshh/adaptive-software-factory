import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import * as store from '../src/store.ts';

beforeEach(() => store.reset());

test('set then get, del and delete, keys in order, and failNext, through the old names', async () => {
  await store.set('a', '1');
  assert.equal(await store.get('a'), '1');
  assert.equal(await store.get('b'), undefined);
  assert.equal(await store.del('a'), true);
  assert.equal(await store.del('a'), false);
  await store.set('c', '3');
  assert.equal(await store.delete('c'), true);
  assert.equal(await store.delete('c'), false);
  await store.set('x:2', 'b');
  await store.set('x:1', 'a');
  await store.set('y:1', 'c');
  assert.deepEqual(await store.keys('x:'), ['x:1', 'x:2']);
  store.failNext(1);
  await assert.rejects(store.get('x:1'), /unavailable/);
  assert.equal(await store.get('x:1'), 'a');
});

test('the new names give the same results', async () => {
  await store.writeKey('a', '1');
  assert.equal(await store.readKey('a'), '1');
  assert.equal(await store.deleteKey('a'), true);
  assert.equal(await store.deleteKey('a'), false);
  await store.writeKey('x:2', 'b');
  await store.writeKey('x:1', 'a');
  assert.deepEqual(await store.listKeys('x:'), ['x:1', 'x:2']);
});
