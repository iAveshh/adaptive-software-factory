# Charge the order in placeOrder

## Why
Orders were placed without a charge.

## What changed
`src/payments.ts` with its tests, and a charge step in `placeOrder` with a test in `test/orders.test.ts`.

## How verified
- `npm test` passes.
- AC1: `placeOrder charges the total of the order to its owner` - passed
- AC2: `a declined charge throws and records nothing` (test/payments.test.ts) - passed
- AC3: the existing `placeOrder` tests - passed

## Risk and rollback
Medium. Orders depend on the charge. Revert the commit.

## Out of scope
Refunds and retries.
