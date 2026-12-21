import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseAmount } from '../src/money.ts';

test('every amount with up to two decimals gives its exact cents', () => {
  assert.equal(parseAmount('19.99'), 1999);
  assert.equal(parseAmount('1.15'), 115);
  assert.equal(parseAmount('0.29'), 29);
  for (let c = 0; c <= 20000; c++) {
    const text = `${Math.floor(c / 100)}.${String(c % 100).padStart(2, '0')}`;
    assert.equal(parseAmount(text), c, text);
  }
});
