# Days in a month

## Why
Each monthly report worked out the number of days by hand.

## What changed
`daysInMonth(year, month)` in `src/report.ts` and four tests in `test/report.test.ts`.

## How verified
`npm test` passes.
- AC1: test/report.test.ts, "daysInMonth gives 29 for February of a leap year and 28 otherwise" and "daysInMonth gives 31 for December and 30 for April" - passed
- AC2: test/report.test.ts, "daysInMonth refuses a month below 1 or above 12" and "daysInMonth refuses a year below 1000 and one that is not whole" - passed

## Risk and rollback
Low; read-only. Revert the commit.

## Out of scope
None
