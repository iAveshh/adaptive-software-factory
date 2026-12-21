# Add formatMoney for display

## Problem
Amounts are whole cents. Screens and mails need them as text with a currency symbol, for example `$12.50`.

## Goals
One function that turns cents and a currency code into display text.

## Non-goals
Locales, thousands separators and rounding. `format` stays as it is.

## Design
`formatMoney(cents, currency)` in `src/money.ts`. It writes a minus sign first for a negative amount, then the symbol (`$`, `€`, `£`), then the whole units, a point and two digits for the cents. A currency with no known symbol is written as its code and a space.

## Alternatives
Use `Intl.NumberFormat`. It depends on the locale data of the machine and is hard to test the same everywhere.

## Acceptance criteria
1. `formatMoney(12345, "USD")` is `$123.45`, and a zero amount is written with two decimals (`£0.00`).
2. A negative amount has a minus sign before the symbol, also when it is under 1.00: `-5` cents is `-$0.05`.
3. A currency with no known symbol is written as its code and a space: `CHF 10.50`.

## Risks and rollback
Low. New function. Revert the commit.

## Assumptions
None

## Open questions
None
