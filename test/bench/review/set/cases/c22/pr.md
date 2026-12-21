# Add the average order total to the report

## Why
The report does not say what a typical order is worth.

## What changed
`averageOrderCents(orders)` in `src/report.ts` and three tests in `test/report.test.ts`.

## How verified
`npm test` passes.
- AC1: test/report.test.ts, "averageOrderCents is the mean of the totals" - passed
- AC2: test/report.test.ts, "averageOrderCents rounds a half cent up" - passed
- AC3: test/report.test.ts, "averageOrderCents leaves the orders as they were" - passed

## Risk and rollback
Low; a new function that nothing calls yet. Revert the commit.

## Out of scope
None
