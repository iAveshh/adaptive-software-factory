import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clampSize, DEFAULT_SIZE, MAX_SIZE } from '../src/pagination.ts';

test('clampSize keeps a good size', () => {
  assert.equal(clampSize(1), 1);
  assert.equal(clampSize(50), 50);
  assert.equal(clampSize(MAX_SIZE), MAX_SIZE);
});

test('clampSize cuts a size that is too big', () => {
  assert.equal(clampSize(MAX_SIZE + 1), MAX_SIZE);
  assert.equal(clampSize(100000), MAX_SIZE);
});

test('clampSize gives the default for a missing or bad size', () => {
  for (const bad of [undefined, 0, -5, 2.5, Number.NaN]) assert.equal(clampSize(bad), DEFAULT_SIZE);
});
