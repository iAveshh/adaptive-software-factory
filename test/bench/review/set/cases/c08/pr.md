# Add isEmpty and use it in placeOrder

## Why
A cart of zero-quantity lines was not refused.

## What changed
`isEmpty` in `src/cart.ts`, its use in `src/orders.ts` and tests in both test files.

## How verified
`npm test` passes.
- AC1: test/cart.test.ts, "isEmpty is true for a cart with no items" - passed
- AC2: test/orders.test.ts, "placeOrder refuses an empty cart" - passed

## Risk and rollback
Low. Revert the commit.

## Out of scope
Cleaning zero-quantity lines out of a cart.
