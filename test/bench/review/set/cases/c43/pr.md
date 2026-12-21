# Log fields are text

## Why
Entries of one event could hold a value in two types.

## What changed
`log` in `src/log.ts` keeps every field value as text. Its tests in `test/log.test.ts` follow.

## How verified
`npm test` passes.
- AC1: test/log.test.ts, "log keeps every field value as text" - passed
- AC2: test/log.test.ts, "log keeps every field value as text" - passed
- AC3: test/log.test.ts, "log keeps its own copy of the fields" - passed

## Risk and rollback
Low. Revert the commit.

## Out of scope
The type of the fields.
