# Add reserveAll to the inventory

## Why
Callers repeat the same reserve loop.

## What changed
`reserveAll` in `src/inventory.ts` and two tests in `test/inventory.test.ts`.

## How verified
`npm test` passes.
- AC1: test/inventory.test.ts, "reserveAll takes the stock of every line" - passed
- AC2: test/inventory.test.ts, "reserveAll with no lines does nothing" - passed

## Risk and rollback
Low. New function, no callers yet. Revert the commit.

## Out of scope
Rolling back a failed reservation.
