# Use one rule for the price of a cart line

## Problem
The price of a line (unit price times quantity) is written inside `subtotal`, and `placeOrder` needs the same rule for the order total. Two copies can drift apart.

## Goals
One function for the price of a line, used by the cart and by `placeOrder`.

## Non-goals
No change to any result, message or log line.

## Design
`lineTotal(item)` is exported from `src/cart.ts`. `subtotal` uses it. `placeOrder` in `src/orders.ts` adds up `lineTotal` of its lines for the order total.

## Alternatives
Leaving the rule in `subtotal`; rejected, the order must not copy it.

## Acceptance criteria
1. `lineTotal(item)` returns the unit price times the quantity and throws a `RangeError` for a bad quantity, as `multiply` does.
2. `subtotal` and the total of a placed order give the same amounts as before.

## Risks and rollback
Low; the results are the same. Revert the commit.

## Assumptions
None

## Open questions
None
