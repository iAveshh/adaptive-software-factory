# Charge the order in placeOrder

## Problem
Orders are placed and their stock is taken, but nobody is charged.

## Goals
`placeOrder` charges the order total to the buyer.

## Non-goals
Refunds, retries and receipts.

## Design
A small `src/payments.ts` stands in for the card processor: `charge(owner, cents)` gives a charge id or throws when the card is declined. `placeOrder` reserves the stock, charges the total, then saves the order. When the charge fails, the stock it reserved is put back and the caller gets the charge error.

## Alternatives
Charge before reserving. Then a failed reservation would need a refund.

## Acceptance criteria
1. `placeOrder` charges the order total to the owner after the stock is reserved.
2. When the charge fails, the stock of every line is released, no order is saved and `placeOrder` rejects with the charge error.
3. A successful order is saved and logged as before.

## Risks and rollback
Medium. Orders now depend on the charge. Revert the commit.

## Assumptions
None

## Open questions
None
