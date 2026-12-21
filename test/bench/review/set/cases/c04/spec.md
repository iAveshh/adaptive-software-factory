# Add removeItem to the cart

## Problem
A cart can only grow. Customers need to take items out of it.

## Goals
A function that takes a quantity of one sku out of a cart.

## Non-goals
Clearing a cart and removing several skus at once.

## Design
`removeItem(cart, sku, qty)` in `src/cart.ts` gives a new cart and leaves the old one as it was. A quantity of 0 or less, or a sku that is not in the cart, is refused.

## Alternatives
Let `addItem` take a negative quantity. It would blur two actions into one.

## Acceptance criteria
1. `removeItem(cart, sku, qty)` lowers the quantity of that line by `qty` and does not change the cart that was passed in.
2. Removing as many as the line holds, or more, takes the line out of the cart.
3. A `qty` of 0 or less, or a sku that is not in the cart, throws.

## Risks and rollback
Low. New function, no callers yet. Revert the commit.

## Assumptions
None

## Open questions
None
