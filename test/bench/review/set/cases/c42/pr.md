# Refuse a bad page size

## Why
A bad page size was changed without a word, so a caller could not tell.

## What changed
`clampSize` in `src/pagination.ts` throws a `RangeError` for a size that is not a whole number from 1 to 100. Its tests in `test/pagination.test.ts` follow the new rule.

## How verified
`npm test` passes.
- AC1: test/pagination.test.ts, "clampSize gives the default size when none is given" - passed
- AC2: test/pagination.test.ts, "clampSize refuses a size that is not a whole number from 1 to the limit" - passed
- AC3: test/pagination.test.ts, "clampSize gives the default size when none is given" - passed

## Risk and rollback
Low. Revert the commit.

## Out of scope
A new default size or a new limit.
