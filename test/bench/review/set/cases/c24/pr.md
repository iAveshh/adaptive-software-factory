# Use one rule for the price of a cart line

## Why
The price of a line was written in one place and the order total needed it too.

## What changed
`lineTotal(item)` in `src/cart.ts`, used by `subtotal` and by `placeOrder`. Two tests in `test/cart.test.ts`.

## How verified
`npm test` passes; the existing order and cart tests did not change.
- AC1: test/cart.test.ts, "lineTotal is the unit price times the quantity" - passed
- AC2: test/cart.test.ts, "subtotal is the sum of the line totals" and test/orders.test.ts, "placeOrder reserves stock, saves the order and logs it" (unchanged) - passed

## Risk and rollback
Low; the same amounts as before. Revert the commit.

## Out of scope
None
