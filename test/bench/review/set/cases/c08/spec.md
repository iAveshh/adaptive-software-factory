# Add isEmpty and use it in placeOrder

## Problem
`placeOrder` checks the length of the cart list. A cart that holds only lines with a quantity of 0 gets through and reserves nothing.

## Goals
A named check for an empty cart that `placeOrder` uses.

## Non-goals
Removing zero-quantity lines from a cart.

## Design
`isEmpty(cart)` in `src/cart.ts` is true when the cart holds no items at all (`itemCount` is 0). `placeOrder` uses it in place of the length check, with the same message and before it reserves anything.

## Alternatives
Check `cart.length` and `qty` in `placeOrder`. It puts cart rules in the orders module.

## Acceptance criteria
1. `isEmpty(cart)` is true for a cart with no lines and for a cart whose lines all have a quantity of 0.
2. `placeOrder` refuses an empty cart with the message `orders: the cart is empty` and the stock is unchanged.

## Risks and rollback
Low. Revert the commit.

## Assumptions
None

## Open questions
None
