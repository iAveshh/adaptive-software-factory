# Tax on a cart

## Problem
The cart has no tax amount. Some items, such as books, are marked tax exempt and must not be taxed.

## Goals
A function that gives the tax of a cart at a given percentage.

## Non-goals
Different rates per item, and showing tax on the order.

## Design
Add `taxOf(cart, pct)` to `src/cart.ts`. It takes `pct` percent of the lines that are not tax exempt, rounded half up to a cent, using `percentOf`.

## Alternatives
Store tax on each line. It would repeat the rate on every line.

## Acceptance criteria
1. Tax is taken only on lines that are not marked `taxExempt`.
2. The tax is rounded half up to a whole cent.
3. The tax of an empty cart is 0.

## Risks and rollback
Low. A new function; revert the commit.

## Assumptions
None

## Open questions
None
