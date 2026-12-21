# Tax on the taxable lines, rounded once

## Problem
An order needs its tax, and there is no function for it. Some goods, such as books, are tax exempt.

## Goals
A `taxOf(cart, pct)` function for the tax of a cart.

## Non-goals
No change to `subtotal`, to `percentOf` or to the order total.

## Design
`taxOf(cart, pct)` in `src/cart.ts` leaves out the items marked `taxExempt` and gives the tax on what is left, in whole cents, using `percentOf` from `src/money.ts`.

## Alternatives
Adding the tax to the order total in `placeOrder`; rejected, a later change.

## Acceptance criteria
1. `taxOf(cart, pct)` is `pct` percent of the sum of the prices of the taxable items, rounded once, half up, to a whole cent.
2. Items marked `taxExempt` do not count, and a cart with no taxable item gives 0.

## Risks and rollback
Low; one new function that nothing calls yet. Revert the commit.

## Assumptions
`pct` is a number from 0 to 100.

## Open questions
None
