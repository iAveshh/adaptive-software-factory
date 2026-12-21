# Days in a month

## Problem
The monthly report needs the number of days in a month, and today each report works it out by hand.

## Goals
A function that gives the number of days in a month of a given year.

## Non-goals
No other calendar, no week numbers.

## Design
`daysInMonth(year, month)` in `src/report.ts`. The year is a whole number from 1000 to 9999 and the month a whole number from 1 (January) to 12 (December); anything else throws a `RangeError`. The usual leap year rules of the Gregorian calendar apply.

## Alternatives
A table of month lengths; rejected, February needs the year anyway.

## Acceptance criteria
1. `daysInMonth(year, month)` gives the number of days of that month: 28 or 29 for February by the leap year rules, 30 for April, June, September and November, 31 for the others.
2. A month that is not a whole number from 1 to 12, or a year that is not a whole number from 1000 to 9999, throws a `RangeError`.

## Risks and rollback
Low; a new read-only function. Revert the commit.

## Assumptions
None

## Open questions
None
