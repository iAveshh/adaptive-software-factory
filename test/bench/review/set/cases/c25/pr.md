# Refuse a cart quantity that is not a whole number

## Why
A fraction got into the cart and failed later at pricing.

## What changed
The quantity check in `addItem` (`src/cart.ts`) and tests in `test/cart.test.ts`.

## How verified
`npm test` passes.
- AC1: test/cart.test.ts, "addItem refuses a quantity that is not a whole number" - passed
- AC2: test/cart.test.ts, "addItem refuses a quantity of 0 or less" and "addItem adds a new line and does not change the old cart" - passed

## Risk and rollback
Low; a good quantity behaves as before. Revert the commit.

## Out of scope
None
