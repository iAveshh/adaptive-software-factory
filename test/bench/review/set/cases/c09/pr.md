# Add cheapestFirst to the cart

## Why
The summary should list the cheapest lines first.

## What changed
`cheapestFirst` in `src/cart.ts` and three tests in `test/cart.test.ts`.

## How verified
`npm test` passes.
- AC1: test/cart.test.ts, "cheapestFirst puts the lowest unit price first" - passed
- AC2: test/cart.test.ts, "cheapestFirst gives a new list and the cart keeps its order" - passed
- AC3: test/cart.test.ts, "cheapestFirst gives an empty list for an empty cart" - passed

## Risk and rollback
Low. New function, no callers yet. Revert the commit.

## Out of scope
Sorting by total or name.
