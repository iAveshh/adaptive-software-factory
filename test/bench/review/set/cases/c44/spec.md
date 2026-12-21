# Newest order first

## Problem
`GET /orders` lists a customer's orders with the first one they placed at the top. After a few months the order they want is at the bottom of a long list.

## Goals
The list of orders that `GET /orders` shows has the newest order first.

## Non-goals
Any other list of orders, a paged list, and the fields of an order.

## Design
`listOrders` in `src/orders.ts` sorts the orders it reads by the number in the id, the highest number first, so `o10` comes before `o9`. The route keeps its filter by owner and gives the list as it is.

## Alternatives
Sort in the route. Other callers of `listOrders` would not get the new order.

## Acceptance criteria
1. `listOrders` gives the orders with the highest id number first, so `o10` comes before `o9` and `o9` before `o2`.
2. `GET /orders` lists the orders of the signed-in user, the newest first.
3. No order is left out of the list.

## Risks and rollback
Low. Revert the commit.

## Assumptions
None

## Open questions
None
