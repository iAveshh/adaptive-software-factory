# A shortage says which sku ran out

## Problem
When there is not enough stock, `reserve` throws a plain error. Code that wants to say which sku ran out, or how many are left, has to read it out of the message. The message is also shown to the customer, with a module name in it.

## Goals
A shortage is an error of its own kind that carries the sku and the number left, and its message is fit to show to the customer as it is.

## Non-goals
No change to what callers do with a shortage, to `release`, to `setStock` or to how stock is stored.

## Design
`src/inventory.ts` exports `class StockError extends Error` with the fields `sku` and `left`. `reserve` throws it when the stock is short. Its message is `only <left> of <sku> left`, with no module name in front.

## Alternatives
Keep the plain error and put the sku and the number in a second field. A reader would still have to know the error is a shortage.

## Acceptance criteria
1. `reserve` throws a `StockError` with the `sku` and the number `left` when the stock is short, and the stock is unchanged.
2. The message of that error is `only <left> of <sku> left`.
3. `placeOrder` still refuses an order that is larger than the stock, with that message, and takes nothing from stock.

## Risks and rollback
Low. The text of the message loses its module name. Revert the commit.

## Assumptions
None

## Open questions
None
