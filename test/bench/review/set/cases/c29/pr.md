# Reserve the lines of an order faster

## Why
Orders with many lines waited for each line in turn.

## What changed
`placeOrder` in `src/orders.ts` and two tests in `test/orders.test.ts`.

## How verified
`npm test` passes.
- AC1: test/orders.test.ts, "placeOrder reserves every line of an order" - passed
- AC2: test/orders.test.ts, "an order with a line that is short is refused and takes no stock" - passed
- AC3: test/orders.test.ts, "placeOrder refuses an empty cart" - passed

## Risk and rollback
Medium. Revert the commit.

## Out of scope
Orders that list one sku twice.
