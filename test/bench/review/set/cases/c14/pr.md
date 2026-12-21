# Free shipping from 50.00

## Why
Small orders should pay for shipping and larger ones should not.

## What changed
`shippingFor`, the two shipping constants and `shippingCents` on the order in `src/orders.ts`; the order tests are updated.

## How verified
`npm test` passes. Per criterion:
- AC1: test/orders.test.ts, "an order well over 50.00 ships free and its total is the goods only" and "shippingFor charges a flat rate under 50.00 and nothing above it" - passed
- AC2: test/orders.test.ts, "placeOrder reserves stock, saves the order and logs it" (total 9.45 for goods of 4.50) - passed

## Risk and rollback
Low; revert the commit.

## Out of scope
Rates by country or weight.
