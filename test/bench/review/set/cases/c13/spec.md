# Move stock between two places

## Problem
Stock is held in more than one place, such as a shop and a depot. Moving stock from one to the other is done by editing both numbers by hand.

## Goals
A function that moves a quantity of a sku from one place to another.

## Non-goals
Reporting on moves, and moving several skus at once.

## Design
Add `stockAt`, `setStockAt` and `transfer(sku, from, to, qty)` to `src/inventory.ts`. Stock of a place is kept under its own key. `transfer` takes `qty` out of `from` and puts it into `to`. A move of less than 1, a fraction, or from a place to itself is refused.

## Alternatives
Reuse `reserve` and `release`. They work on the one total, not on a place.

## Acceptance criteria
1. `transfer` takes `qty` out of the source place and puts the same `qty` into the destination place.
2. When the source place has less than `qty`, `transfer` throws and neither place changes.
3. A `qty` that is not a whole number above 0 is refused.

## Risks and rollback
Low. New functions; revert the commit.

## Assumptions
None

## Open questions
None
