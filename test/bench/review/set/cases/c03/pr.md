# Add applyDiscount to the cart

## Why
Marketing wants percentage discounts.

## What changed
`applyDiscount` in `src/cart.ts` and three tests in `test/cart.test.ts`.

## How verified
`npm test` passes.
- AC1: test/cart.test.ts, "applyDiscount takes a percentage off the subtotal" - passed
- AC2: test/cart.test.ts, "applyDiscount rounds the discount to a whole cent" - passed
- AC3: test/cart.test.ts, "applyDiscount refuses a percentage outside 0 to 100" - passed

## Risk and rollback
Low. New function, no callers yet. Revert the commit.

## Out of scope
Discount codes.
