import assert from 'node:assert/strict';
import { test } from 'node:test';
import { add, format, multiply, percentOf } from '../src/money.ts';

test('add and multiply work in whole cents', () => {
  assert.equal(add(150, 275), 425);
  assert.equal(multiply(199, 3), 597);
  assert.equal(multiply(199, 0), 0);
});

test('multiply refuses a bad quantity', () => {
  assert.throws(() => multiply(100, -1), RangeError);
  assert.throws(() => multiply(100, 1.5), RangeError);
});

test('percentOf rounds half up', () => {
  assert.equal(percentOf(1000, 10), 100);
  assert.equal(percentOf(25, 10), 3);
  assert.equal(percentOf(24, 10), 2);
  assert.equal(percentOf(0, 20), 0);
});

test('format shows dollars and cents', () => {
  assert.equal(format(5), '0.05');
  assert.equal(format(12345), '123.45');
  assert.equal(format(-250), '-2.50');
});
