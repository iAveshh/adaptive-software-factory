# Add the average order total to the report

## Problem
The report shows the total of the orders but not what a typical order is worth.

## Goals
A function for the average order total.

## Non-goals
No per-owner or per-month averages.

## Design
`averageOrderCents(orders)` in `src/report.ts` sums `totalCents` of the orders and divides by their number. The result is rounded to a whole cent, a half cent up.

## Alternatives
Using `percentOf`; rejected, it works on one amount.

## Acceptance criteria
1. `averageOrderCents` returns the mean of the `totalCents` of the orders, for example 1250 for orders of 1000 and 1500.
2. The result is a whole number of cents; a half cent is rounded up.
3. The orders that are passed in are not changed.

## Risks and rollback
Low; a new function. Revert the commit.

## Assumptions
None

## Open questions
None
