# Read a quantity from text

## Problem
Quantities arrive as text typed by customers. Each caller has its own ad hoc check, and they disagree about what is allowed.

## Goals
One function that turns the text into a quantity, or refuses it.

## Non-goals
Wiring it into the cart or the order routes.

## Design
Add `parseQuantity(text)` in a new `src/quantity.ts`. It trims spaces, accepts only digits, and accepts 1 to 999. Anything else throws a `RangeError`.

## Alternatives
Use `Number()` and check the result; it would accept `1e2` and `0x10`.

## Acceptance criteria
1. `parseQuantity` returns the number for a whole number from 1 to 999, with spaces around it ignored.
2. `parseQuantity` throws a `RangeError` for a negative number, a fraction, 0, a number above 999, and text that is not a number.

## Risks and rollback
Low. Nothing calls it yet; revert the commit.

## Assumptions
None

## Open questions
None
