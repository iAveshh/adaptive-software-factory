# Add formatMoney for display

## Why
Screens and mails need amounts as text.

## What changed
`formatMoney` in `src/money.ts` and three tests in `test/money.test.ts`.

## How verified
- `npm test` passes.
- AC1: `formatMoney shows the symbol, the sign and two decimals` - passed
- AC2: `formatMoney keeps the sign of a small negative amount` - passed
- AC3: `formatMoney writes the code of a currency it has no symbol for` - passed

## Risk and rollback
Low. New function, no callers yet. Revert the commit.

## Out of scope
Locale rules.
