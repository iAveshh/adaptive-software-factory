# Loyalty points on an order

## Problem
Customers ask for loyalty points. An order can already be placed, but it earns nothing and cannot carry a discount.

## Goals
Each order earns points, and `placeOrder` accepts a percentage discount.

## Non-goals
Spending points, and points that expire.

## Design
Add `pointsFor(totalCents)` in a new `src/loyalty.ts`: 1 point for every whole 10.00. `placeOrder(owner, cart, discountPct = 0)` takes the discount off the goods and stores `discountCents`, `totalCents` and `points` on the order. A discount below 0 or above 100 is refused with a `RangeError`.

## Alternatives
Give points per item. The customer thinks in what they pay.

## Acceptance criteria
1. The discount is taken off the goods, rounded half up to a cent, and the order total is what is left.
2. An order earns 1 point for every whole 10.00 of its total after the discount.

## Risks and rollback
Low. Revert the commit; orders already saved keep the extra fields.

## Assumptions
None

## Open questions
None
