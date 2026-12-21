# A shortage says which sku ran out

## Why
A shortage should carry the sku and the number left, and read well to a customer.

## What changed
`StockError` in `src/inventory.ts`, thrown by `reserve`. Two tests in `test/inventory.test.ts`.

## How verified
`npm test` passes.
- AC1: test/inventory.test.ts, "a shortage is a StockError that names the sku and how many are left" - passed
- AC2: test/inventory.test.ts, "the message of a shortage has no module name" - passed
- AC3: test/orders.test.ts, "placeOrder refuses more than is in stock" - passed

## Risk and rollback
Low. Revert the commit.

## Out of scope
What callers do with a shortage.
