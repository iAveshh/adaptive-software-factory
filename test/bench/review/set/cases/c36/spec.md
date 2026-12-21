# Read a price typed as text

## Problem
Prices arrive as text, such as `12.34`, from forms and files. The app has no function that turns such text into whole cents, so every caller writes its own.

## Goals
One function that reads an amount typed as text.

## Non-goals
No currency symbols, no thousands separators and no negative amounts.

## Design
`parseAmount(text)` in `src/money.ts` accepts digits with an optional point and one or two decimals, and gives the amount in whole cents. Any other text is a `RangeError`.

## Alternatives
Reading the text in each caller; rejected, the rule would be written many times.

## Acceptance criteria
1. Every amount with up to two decimals gives its exact amount in whole cents: `12.34` gives 1234, `0.5` gives 50 and `7` gives 700.
2. Text that is not such an amount (empty, a sign, a comma, three decimals, a point with no digit before or after) gives a `RangeError`.

## Risks and rollback
Low; one new function that nothing calls yet. Revert the commit.

## Assumptions
Amounts are below one million.

## Open questions
None
