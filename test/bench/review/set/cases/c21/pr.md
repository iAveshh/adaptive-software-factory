# Add monthRange for the monthly report

## Why
The report needs the first and the last day of a month.

## What changed
`monthRange(year, month)` in `src/report.ts` and two tests in `test/report.test.ts`.

## How verified
`npm test` passes.
- AC1: test/report.test.ts, "monthRange starts on the 1st and ends on the last day of a month" - passed
- AC2: test/report.test.ts, "monthRange refuses a month outside 1 to 12" - passed

## Risk and rollback
Low; a new function that nothing calls yet. Revert the commit.

## Out of scope
None
