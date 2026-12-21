# Move stock between two places

## Why
Stock is moved between places by editing numbers by hand.

## What changed
`stockAt`, `setStockAt` and `transfer` in `src/inventory.ts`, three tests in `test/inventory.test.ts`.

## How verified
`npm test` passes.
- AC1: test/inventory.test.ts, "transfer moves stock from one place to another" - passed
- AC2: test/inventory.test.ts, "transfer throws when the source has too little and changes nothing" - passed
- AC3: test/inventory.test.ts, "transfer refuses a quantity that is not a whole number above 0, and the same place twice" - passed

## Risk and rollback
Low; revert the commit.

## Out of scope
Moving several skus in one call.
