# Ten percent off a line of ten or more

## Problem
Customers who buy many units of one product pay the full price. Sales wants a bulk price.

## Goals
A function that gives the money taken off a cart, in cents, for lines of 10 or more units.

## Non-goals
Applying the amount in `placeOrder`, and other kinds of discount.

## Design
`bulkDiscount(cart)` in `src/cart.ts`. A line with a quantity of 10 or more gets 10 percent off the price of that line, rounded half up to a cent with `percentOf`. The amounts of the lines are added. A line under 10 units gets nothing, whatever else is in the cart.

## Alternatives
A flat amount per order. It treats a large and a small purchase the same.

## Acceptance criteria
1. Each line with a quantity of 10 or more gets 10 percent off the price of that line.
2. A line with a quantity under 10 gets nothing off, whatever the other lines hold.
3. An empty cart gets nothing off.

## Risks and rollback
Low. The function is new and nothing calls it yet. Revert the commit.

## Assumptions
None

## Open questions
None
