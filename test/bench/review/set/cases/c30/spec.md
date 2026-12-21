# Change the stock of a sku under a lock

## Problem
Stock is changed by reading it and writing it back. Two changes of one sku made at the same time can read the same number, and one of them is lost.

## Goals
A function that adds a number to the stock of a sku, so that changes of one sku are applied one after the other.

## Non-goals
Changing `reserve` and `release`, and changes of different skus, which stay independent.

## Design
`adjustStock(sku, delta)` in `src/inventory.ts` takes the lock of the sku with `acquire`, reads the stock, adds `delta`, writes the result and gives it back. A result below 0 is refused with a `RangeError`.

## Alternatives
A compare-and-set in the store. The store has none.

## Acceptance criteria
1. `adjustStock` adds a positive or negative `delta` to the stock and gives the new stock.
2. Changes of one sku made at the same time are all counted.
3. A change that would take the stock below 0 is refused with a `RangeError` and the stock stays as it was.

## Risks and rollback
Low. The function is new and nothing calls it yet. Revert the commit.

## Assumptions
None

## Open questions
None
