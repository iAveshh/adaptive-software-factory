import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bulkDiscount } from '../src/cart.ts';

test('a line under 10 gets nothing off, whatever the other lines hold', () => {
  assert.equal(bulkDiscount([{ sku: 'a', qty: 6, unitCents: 100 }, { sku: 'b', qty: 4, unitCents: 100 }]), 0);
});

test('only the line of 10 or more gets a tenth off its own price', () => {
  assert.equal(bulkDiscount([{ sku: 'a', qty: 10, unitCents: 100 }, { sku: 'b', qty: 1, unitCents: 500 }]), 100);
  assert.equal(bulkDiscount([{ sku: 'a', qty: 10, unitCents: 100 }, { sku: 'b', qty: 12, unitCents: 105 }]), 100 + 126);
});
