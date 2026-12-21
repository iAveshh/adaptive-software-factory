# Reserve the lines of an order faster

## Problem
`placeOrder` reserves the stock of one line, waits for the store, then does the next line. An order with many lines is slow, because every line waits for the one before it.

## Goals
Order placement takes about as long as the slowest line, not the sum of all lines.

## Non-goals
Changing how a single reservation works, and orders that list one sku twice.

## Design
`placeOrder` in `src/orders.ts` starts the reservation of every line without waiting for the one before it, and goes on when all are done. When a line cannot be reserved, the stock of the lines that were reserved is put back and the error reaches the caller.

## Alternatives
A batch call in the store. The store has none.

## Acceptance criteria
1. An order whose lines are all in stock reserves every line and is saved as placed.
2. When any line cannot be reserved, no stock stays taken for the order and the error reaches the caller.
3. An empty cart is still refused.

## Risks and rollback
Medium: stock is money. Revert the commit.

## Assumptions
None

## Open questions
None
