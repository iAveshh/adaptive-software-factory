import assert from 'node:assert/strict';
import { test } from 'node:test';
import { taxOf } from '../src/cart.ts';

test('the tax is a percent of the sum of the taxable prices, rounded once, half up', () => {
  assert.equal(taxOf([{ sku: 'a', qty: 1, unitCents: 105 }, { sku: 'b', qty: 1, unitCents: 105 }], 10), 21);
  assert.equal(taxOf([{ sku: 'a', qty: 1, unitCents: 105 }, { sku: 'b', qty: 1, unitCents: 105 }, { sku: 'c', qty: 1, unitCents: 9999, taxExempt: true }], 10), 21);
  assert.equal(taxOf([{ sku: 'a', qty: 1, unitCents: 105 }], 10), 11);
});
