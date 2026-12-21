# Add cheapestFirst to the cart

## Why
The summary should list the cheapest lines first.

## What changed
`cheapestFirst` in `src/cart.ts` and a test in `test/cart.test.ts`.

## How verified
- `npm test` passes.
- AC1: `cheapestFirst puts the lowest unit price first` - passed
- AC2: `cheapestFirst puts the lowest unit price first` - passed
- AC3: `cheapestFirst puts the lowest unit price first` - passed

## Risk and rollback
Low. New function, no callers yet. Revert the commit.

## Out of scope
Sorting by total or name.
