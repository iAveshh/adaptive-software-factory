# Add applyDiscount to the cart

## Problem
Marketing wants percentage discounts, for example 10 percent off. The cart can only give its subtotal.

## Goals
A function that gives the cart total after a percentage discount.

## Non-goals
Discount codes, a discount per line and stacking discounts.

## Design
`applyDiscount(cart, pct)` in `src/cart.ts` gives the subtotal minus the discount. The discount is a whole number of cents. A percentage outside 0 to 100 is refused with a `RangeError`.

## Alternatives
Discount each line. It gives different totals from rounding on each line.

## Acceptance criteria
1. `applyDiscount(cart, pct)` returns the subtotal minus `pct` percent of it.
2. The discount is rounded half up to a whole cent: 5 percent of 1010 cents is 50.5 and counts as 51, so the total is 959.
3. A percentage below 0 or above 100 throws a `RangeError`.

## Risks and rollback
Low. New function, no callers yet. Revert the commit.

## Assumptions
None

## Open questions
None
