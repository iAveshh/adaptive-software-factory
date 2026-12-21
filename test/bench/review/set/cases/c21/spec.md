# Add monthRange for the monthly report

## Problem
The monthly report needs the first and the last day of a month. Each caller works them out by hand.

## Goals
One function that gives the range of a month.

## Non-goals
No time zones; the dates are local dates.

## Design
`monthRange(year, month)` in `src/report.ts` returns `{ first, last }` as `Date` values. `month` counts from 1 (January) to 12 (December). It throws a `RangeError` for any other month.

## Alternatives
Passing a date and using its month; rejected, the report works from a year and a month.

## Acceptance criteria
1. `monthRange(2024, 2)` returns the first day, 1 February 2024, and the last day, 29 February 2024.
2. `monthRange` throws a `RangeError` when `month` is not a whole number from 1 to 12.

## Risks and rollback
Low; a new function. Revert the commit.

## Assumptions
None

## Open questions
None
