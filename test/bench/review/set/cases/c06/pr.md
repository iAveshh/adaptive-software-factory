# Charge the order in placeOrder

## Why
Orders were placed without a charge.

## What changed
`src/payments.ts` with its tests, and a charge step in `placeOrder` with a test in `test/orders.test.ts`.

## How verified
`npm test` passes.
- AC1: test/orders.test.ts, "placeOrder charges the total of the order to its owner" - passed
- AC2: test/payments.test.ts, "placeOrder rejects with the charge error and saves no order" - passed
- AC3: test/orders.test.ts, "the existing placeOrder tests" - passed

## Risk and rollback
Medium. Orders depend on the charge. Revert the commit.

## Out of scope
Refunds and retries.
