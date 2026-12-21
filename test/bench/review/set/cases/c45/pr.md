# One unit for times: milliseconds

## Why
A reader of a time setting had to know in which unit it was written.

## What changed
`src/config.ts` writes every time in milliseconds and has a new `CART_TIME`. New `src/saved-carts.ts` and `test/saved-carts.test.ts`.

## How verified
`npm test` passes.
- AC1: test/saved-carts.test.ts, "a saved cart is there after 1 hour 59 minutes" and "a saved cart is gone after 2 hours" - passed
- AC2: test/saved-carts.test.ts, "a saved cart is there after 1 hour 59 minutes" and "a saved cart is gone after 2 hours" - passed
- AC3: test/holds.test.ts, "a hold is active right after it is made" - passed

## Risk and rollback
Low. Revert the commit.

## Out of scope
New settings and a change to the length of a checkout hold.
