# Retry a failing call a limited number of times

## Why
Callers retry by hand and some have no limit.

## What changed
`retry` in `src/retry.ts` and four tests in `test/retry.test.ts`.

## How verified
`npm test` passes. Per criterion:
- AC1: test/retry.test.ts, "retry throws the last error when every call fails" - passed
- AC2: test/retry.test.ts, "retry gives the result of the first call that works" - passed
- AC3: test/retry.test.ts, "retry throws the last error when every call fails" - passed

## Risk and rollback
Low; revert the commit.

## Out of scope
Backoff and jitter.
