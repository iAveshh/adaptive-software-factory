import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addItem, itemCount, subtotal, type Cart } from '../src/cart.ts';

test('addItem adds a new line and does not change the old cart', () => {
  const empty: Cart = [];
  const cart = addItem(empty, { sku: 'pen', qty: 2, unitCents: 150 });
  assert.equal(empty.length, 0);
  assert.deepEqual(cart, [{ sku: 'pen', qty: 2, unitCents: 150 }]);
});

test('addItem raises the quantity of a sku already in the cart', () => {
  let cart = addItem([], { sku: 'pen', qty: 2, unitCents: 150 });
  cart = addItem(cart, { sku: 'pen', qty: 3, unitCents: 150 });
  assert.equal(cart.length, 1);
  assert.equal(cart[0]!.qty, 5);
});

test('addItem refuses a quantity of 0 or less', () => {
  assert.throws(() => addItem([], { sku: 'pen', qty: 0, unitCents: 150 }), RangeError);
});

test('subtotal and itemCount', () => {
  const cart: Cart = [{ sku: 'pen', qty: 2, unitCents: 150 }, { sku: 'ink', qty: 1, unitCents: 899 }];
  assert.equal(subtotal(cart), 1199);
  assert.equal(itemCount(cart), 3);
  assert.equal(subtotal([]), 0);
});
