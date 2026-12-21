# Add cheapestFirst to the cart

## Problem
The cart shows its lines in the order they were added. A summary should list the cheapest lines first.

## Goals
A function that gives the cart lines ordered by unit price.

## Non-goals
Sorting by total or by name.

## Design
`cheapestFirst(cart)` in `src/cart.ts` gives a new list of the lines, the lowest unit price first. The cart that was passed in is not changed.

## Alternatives
Sort in the view. Each view would repeat it.

## Acceptance criteria
1. `cheapestFirst(cart)` gives the lines ordered by unit price, the lowest first.
2. It gives a new list: the cart that was passed in keeps its order.
3. An empty cart gives an empty list.

## Risks and rollback
Low. New function, no callers yet. Revert the commit.

## Assumptions
None

## Open questions
None
