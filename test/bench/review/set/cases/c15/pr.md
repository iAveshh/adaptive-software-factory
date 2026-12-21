# Tax on a cart

## Why
The cart has no tax amount.

## What changed
`taxOf` in `src/cart.ts` and three tests in `test/cart.test.ts`.

## How verified
`npm test` passes.
- AC1: test/cart.test.ts, "taxOf takes the tax only on lines that are not exempt" - passed
- AC2: test/cart.test.ts, "taxOf rounds half up to a cent" - passed
- AC3: test/cart.test.ts, "taxOf of an empty cart is 0" - passed

## Risk and rollback
Low; revert the commit.

## Out of scope
Tax rates per item.
