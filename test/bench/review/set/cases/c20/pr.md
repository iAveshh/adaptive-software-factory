# Keep the order number in the store

## Why
Numbers started again at 1 after a restart.

## What changed
`nextOrderNumber()` in `src/orders.ts`, used by `placeOrder`; the in-memory counter is gone. Two tests in `test/orders.test.ts`.

## How verified
`npm test` passes.
- AC1: test/orders.test.ts, "nextOrderNumber counts 1, 2, 3" and "orders placed one after the other get ids o1, o2" - passed
- AC2: reviewed `nextOrderNumber` and `placeOrder` for two orders at once - passed

## Risk and rollback
Low; the id format `o<number>` is unchanged. Revert the commit.

## Out of scope
None
