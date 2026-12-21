# Add parseAmount

## Why
Callers need one way to read an amount typed as text.

## What changed
`parseAmount(text)` in `src/money.ts` and two tests in `test/money.test.ts`.

## How verified
`npm test` passes.
- AC1: test/money.test.ts, "parseAmount reads whole and decimal amounts into cents" - passed
- AC2: test/money.test.ts, "parseAmount refuses text that is not an amount" - passed

## Risk and rollback
Low; nothing calls the function yet. Revert the commit.

## Out of scope
Currency symbols and negative amounts.
