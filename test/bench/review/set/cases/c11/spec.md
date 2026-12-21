# Retry a failing call a limited number of times

## Problem
Calls to the store sometimes fail for a moment. Callers retry by hand and some of them retry without a limit.

## Goals
A helper that calls a function again after a failure, up to a limit.

## Non-goals
Backoff that grows, jitter, and retrying only some kinds of error.

## Design
Add `retry(fn, maxAttempts, delayMs = 0)` to `src/retry.ts`. It calls `fn` until it works, waits `delayMs` after a failure, and throws the last error when it gives up. A `maxAttempts` below 1 is refused with a `RangeError`.

## Alternatives
Take the limit as a time budget. Callers think in attempts.

## Acceptance criteria
1. `fn` is called at most `maxAttempts` times.
2. `retry` returns the result of the first call that works.
3. When every call fails, the error of the last call is thrown.

## Risks and rollback
Low. A new function; revert the commit.

## Assumptions
None

## Open questions
None
