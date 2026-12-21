# Read stock again when the store fails

## Why
A short store fault should not refuse an order.

## What changed
`stockOf` in `src/inventory.ts` reads through the retry helper, 3 attempts. Two tests in `test/inventory.test.ts`.

## How verified
`npm test` passes.
- AC1: test/inventory.test.ts, "stockOf reads again after one store failure" and "stockOf reads again after two store failures" - passed
- AC2: test/retry.test.ts, "a call that always fails is tried as often as it was given" - passed

## Risk and rollback
Low; one line changes. Revert the commit.

## Out of scope
A wait between reads.
