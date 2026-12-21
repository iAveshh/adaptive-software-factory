# Ten percent off a line of ten or more

## Why
Sales wants a bulk price for lines of 10 or more units.

## What changed
`bulkDiscount` in `src/cart.ts` and three tests in `test/cart.test.ts`.

## How verified
`npm test` passes.
- AC1: test/cart.test.ts, "a line of 10 gets a tenth off" - passed
- AC2: test/cart.test.ts, "a line of 9 gets nothing off" - passed
- AC3: test/cart.test.ts, "an empty cart gets nothing off" - passed

## Risk and rollback
Low. New function, no callers yet. Revert the commit.

## Out of scope
Using `bulkDiscount` in `placeOrder`.
