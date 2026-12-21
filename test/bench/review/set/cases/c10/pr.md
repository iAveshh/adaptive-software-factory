# Read a quantity from text

## Why
Callers check typed quantities in different ways. This gives them one function.

## What changed
New `src/quantity.ts` with `parseQuantity`, and `test/quantity.test.ts`.

## How verified
`npm test` passes. Per criterion:
- AC1: test/quantity.test.ts, "parseQuantity reads whole numbers from 1 to 999" and "parseQuantity ignores spaces around the number" - passed
- AC2: test/quantity.test.ts, "parseQuantity refuses a negative number and a fraction" - passed

## Risk and rollback
Low; revert the commit.

## Out of scope
Using it in the cart and the routes.
