# List the skus that are low on stock

## Problem
Buyers want to know which skus are running out. Today they read every sku by hand.

## Goals
A function that lists the skus with little stock.

## Non-goals
No report file, no alert.

## Design
`listLowStock(threshold)` in `src/inventory.ts` lists every stored sku whose stock is at or below `threshold`, in sku order.

## Alternatives
Taking the skus as an argument; rejected, the store already knows them.

## Acceptance criteria
1. `listLowStock(threshold)` lists the skus whose stock is at or below `threshold`, in sku order.
2. A sku with more stock than `threshold` is not listed; the list is empty when there is none.

## Risks and rollback
Low; a new read-only function. Revert the commit.

## Assumptions
None

## Open questions
None
