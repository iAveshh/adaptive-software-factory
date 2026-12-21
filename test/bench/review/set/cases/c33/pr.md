# Add taxOf for a cart

## Why
The order needs a tax amount, and some goods are exempt.

## What changed
`taxOf(cart, pct)` in `src/cart.ts` and two tests in `test/cart.test.ts`.

## How verified
`npm test` passes.
- AC1: test/cart.test.ts, "tax is rounded once, half up" - passed
- AC2: test/cart.test.ts, "taxOf leaves out the lines that are tax exempt" - passed

## Risk and rollback
Low; nothing calls the function yet. Revert the commit.

## Out of scope
Adding the tax to the order total.
