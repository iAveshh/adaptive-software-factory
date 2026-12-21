# Add a stock report as CSV

## Why
People who order supplies need the stock levels in a spreadsheet.

## What changed
`stockCsv(skus)` in `src/report.ts` and three tests in `test/report.test.ts`.

## How verified
`npm test` passes.
- AC1: test/report.test.ts, "stockCsv has a header and one line per sku, in the order given" and "stockCsv shows an unknown sku with 0" - passed
- AC2: test/report.test.ts, "stockCsv rejects with the store error and writes no report" - passed

## Risk and rollback
Low; a new function that nothing calls yet. Revert the commit.

## Out of scope
None
