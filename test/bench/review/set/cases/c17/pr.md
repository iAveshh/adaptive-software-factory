# Log every login attempt

## Why
Support has no trail of login attempts.

## What changed
`login` in `src/auth.ts` logs each attempt; three tests in `test/auth.test.ts`.

## How verified
`npm test` passes. Per criterion:
- AC1: test/auth.test.ts, "every login adds one entry, whether it works or not" - passed
- AC2: test/auth.test.ts, "a good login is logged with the name and ok true" and "a failed login is logged with ok false, and an unknown name too" - passed

## Risk and rollback
Low; revert the commit.

## Out of scope
Locking accounts after failed logins.
