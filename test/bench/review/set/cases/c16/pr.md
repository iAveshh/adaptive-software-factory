# Loyalty points on an order

## Why
Customers ask for loyalty points and for discounts on an order.

## What changed
`src/loyalty.ts`, a discount and points on `placeOrder`, and tests in `test/orders.test.ts` and `test/loyalty.test.ts`.

## How verified
`npm test` passes. Per criterion:
- AC1: test/orders.test.ts, "a discount is taken off the total" - passed
- AC2: test/orders.test.ts, "an order earns 1 point for every whole 10.00 it costs" and test/loyalty.test.ts - passed

## Risk and rollback
Low; revert the commit.

## Out of scope
Spending points.
