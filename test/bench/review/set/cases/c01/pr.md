# Add pageOf for paged lists

## Why
Callers need one page of a list at a time.

## What changed
`pageOf` in `src/pagination.ts` and four tests in `test/pagination.test.ts`.

## How verified
`npm test` passes.
- AC1: test/pagination.test.ts, "pageOf gives the first size items on page 1 and the next size on page 2" - passed
- AC2: test/pagination.test.ts, "pageOf gives a full page of the clamped size" - passed
- AC3: test/pagination.test.ts, "pageOf gives an empty page past the end" - passed

## Risk and rollback
Low. New function, no callers yet. Revert the commit.

## Out of scope
Using `pageOf` in the order list.
