# Refuse a cart quantity that is not a whole number

## Problem
`addItem` only refuses a quantity of 0 or less. A quantity such as 1.5 gets into the cart and fails later when the order is priced.

## Goals
Refuse a bad quantity when the item is added.

## Non-goals
No change for a good quantity.

## Design
`addItem` in `src/cart.ts` throws a `RangeError` unless the quantity is a whole number above 0.

## Alternatives
Rounding the quantity; rejected, the caller should know it was wrong.

## Acceptance criteria
1. `addItem` throws a `RangeError` for a quantity that is not a whole number, such as 1.5 or `NaN`.
2. `addItem` still throws a `RangeError` for 0 and for a negative quantity, and still adds a whole number above 0.

## Risks and rollback
Low; only a bad quantity is refused. Revert the commit.

## Assumptions
None

## Open questions
None
