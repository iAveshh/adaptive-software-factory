# Add removeItem to the cart

## Why
Customers need to take items out of a cart.

## What changed
`removeItem` in `src/cart.ts` and two tests in `test/cart.test.ts`.

## How verified
- `npm test` passes.
- AC1: `removeItem lowers the quantity of a line and does not change the old cart` - passed
- AC2: `removeItem lowers the quantity of a line and does not change the old cart` - passed
- AC3: `removeItem refuses a quantity of 0 or less and a sku that is not there` - passed

## Risk and rollback
Low. New function, no callers yet. Revert the commit.

## Out of scope
Clearing a cart.
