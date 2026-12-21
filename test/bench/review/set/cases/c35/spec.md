# Read stock again when the store fails

## Problem
The store sometimes fails for a moment, and `stockOf(sku)` then fails at once, so an order is refused for a fault that is gone a moment later.

## Goals
`stockOf` tries a read more than once before it gives a failure to its caller.

## Non-goals
No change to `reserve`, `release` or `setStock`, and no wait between reads.

## Design
`stockOf(sku)` in `src/inventory.ts` reads the key through the retry helper of `src/retry.ts`, with 3 attempts. A sku that has no key in the store still has no stock: 0.

## Alternatives
Retrying inside the store module; rejected, other code would then wait for a store that is down.

## Acceptance criteria
1. A read that fails once or twice and then works gives the stock that is stored.
2. A read that fails 3 times reaches the caller as an error; it is never turned into a stock of 0.

## Risks and rollback
Low; one line of `stockOf` changes. Revert the commit.

## Assumptions
A failed read is worth three tries and no more.

## Open questions
None
