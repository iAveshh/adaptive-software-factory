# Let an order be cancelled

## Problem
Customers and support staff cannot cancel an order once it is placed, so stock stays held for orders nobody wants.

## Goals
A `cancelOrder(id)` function.

## Non-goals
No refunds, no notification to the customer.

## Design
`cancelOrder(id)` in `src/orders.ts` loads the order, refuses it unless its status is `placed` or `paid`, puts the stock of each line back with `release`, saves it as `cancelled` and logs `order.cancelled`.

## Alternatives
Cancelling any order that is not shipped; rejected, a cancelled order cannot be cancelled again.

## Acceptance criteria
1. `cancelOrder(id)` on a placed or a paid order saves it as `cancelled`, returns it and puts the stock of every line back.
2. `cancelOrder(id)` refuses an order that is shipped or already cancelled and an id that does not exist, and changes nothing.

## Risks and rollback
Low; one new function. Revert the commit.

## Assumptions
None

## Open questions
None
