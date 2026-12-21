# Keep the order number in the store

## Why
Numbers started again at 1 after a restart.

## What changed
`nextOrderNumber()` in `src/orders.ts`, used by `placeOrder`; the in-memory counter is gone. Four tests in `test/orders.test.ts`.

## How verified
`npm test` passes.
- AC1: test/orders.test.ts, "nextOrderNumber counts 1, 2, 3" and "nextOrderNumber keeps the last number in the store" - passed
- AC2: test/orders.test.ts, "two orders placed at the same time get different numbers" and "two orders both get saved under their own id" - passed

## Risk and rollback
Low; the id format `o<number>` is unchanged. Revert the commit.

## Out of scope
None
