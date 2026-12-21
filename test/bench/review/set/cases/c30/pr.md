# Change the stock of a sku under a lock

## Why
Two changes of one sku made at the same time lost one of them.

## What changed
`adjustStock` in `src/inventory.ts` and three tests in `test/inventory.test.ts`.

## How verified
`npm test` passes.
- AC1: test/inventory.test.ts, "adjustStock adds to the stock and takes from it" - passed
- AC2: test/inventory.test.ts, "changes made at the same time are all counted" - passed
- AC3: test/inventory.test.ts, "adjustStock refuses a change that would take the stock below 0" - passed

## Risk and rollback
Low. New function, no callers yet. Revert the commit.

## Out of scope
Using `adjustStock` in `placeOrder`.
