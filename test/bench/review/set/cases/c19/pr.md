# Let an order be cancelled

## Why
Stock stays held for orders that nobody wants.

## What changed
`cancelOrder(id)` in `src/orders.ts`; three new tests and an import change in `test/orders.test.ts`.

## How verified
`npm test` passes.
- AC1: test/orders.test.ts, "cancelOrder cancels a placed order and puts the stock back" and "cancelOrder cancels a paid order" - passed
- AC2: test/orders.test.ts, "cancelOrder refuses a shipped or cancelled order and an unknown id" - passed

## Risk and rollback
Low; a new function that nothing calls yet. Revert the commit.

## Out of scope
None
