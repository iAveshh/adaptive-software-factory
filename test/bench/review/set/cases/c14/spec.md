# Free shipping from 50.00

## Problem
Orders carry no shipping charge at all. We want to charge a flat rate on small orders and ship larger ones free.

## Goals
A shipping charge on every order, free for orders of 50.00 or more.

## Non-goals
Rates by country or weight.

## Design
Add `shippingFor(goodsCents)` to `src/orders.ts`: free from 50.00, otherwise a flat 4.95. `placeOrder` stores `shippingCents` on the order and adds it to `totalCents`.

## Alternatives
Charge shipping in the cart. The order is where the total is fixed.

## Acceptance criteria
1. An order whose goods come to 50.00 or more has a shipping charge of 0.
2. An order whose goods come to less than 50.00 pays a flat 4.95, and the order total is the goods plus the shipping.

## Risks and rollback
Low. Revert the commit to go back to no shipping charge.

## Assumptions
None

## Open questions
None
