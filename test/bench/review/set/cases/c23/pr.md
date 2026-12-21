# List the skus that are low on stock

## Why
Buyers read every sku by hand to see what runs out.

## What changed
`listLowStock(threshold)` in `src/inventory.ts` and three tests in `test/inventory.test.ts`.

## How verified
`npm test` passes.
- AC1: test/inventory.test.ts, "listLowStock lists the skus at or below the threshold, in sku order" - passed
- AC2: test/inventory.test.ts, "listLowStock is empty when every sku has more" and "listLowStock lists a sku with no stock left for a threshold of 0" - passed

## Risk and rollback
Low; read-only. Revert the commit.

## Out of scope
None
