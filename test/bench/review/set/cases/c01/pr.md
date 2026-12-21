# Add pageOf for paged lists

## Why
Callers need one page of a list at a time.

## What changed
`pageOf` in `src/pagination.ts` and four tests in `test/pagination.test.ts`.

## How verified
- `npm test` passes.
- AC1: `pageOf gives other items on page 2 than on page 1` - passed
- AC2: `pageOf gives a full page of the clamped size` - passed
- AC3: `pageOf gives an empty page past the end` - passed

## Risk and rollback
Low. New function, no callers yet. Revert the commit.

## Out of scope
Using `pageOf` in the order list.
