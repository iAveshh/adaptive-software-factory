# Keep the order number in the store

## Problem
Order ids come from a counter in the process memory. After a restart the numbers begin at 1 again and collide with saved orders.

## Goals
A shared order number kept in the store.

## Non-goals
No change to the id format `o<number>`.

## Design
`nextOrderNumber()` in `src/orders.ts` keeps the last number under the key `order-number` and gives the next one. `placeOrder` builds its id from it.

## Alternatives
A random id; rejected because support quotes the short numbers.

## Acceptance criteria
1. `nextOrderNumber()` gives 1, 2, 3 on successive calls and the last number is kept in the store.
2. Two orders that are placed at the same time get different numbers, so every order is saved under its own id.

## Risks and rollback
Low; the id format is the same. Revert the commit.

## Assumptions
None

## Open questions
None
