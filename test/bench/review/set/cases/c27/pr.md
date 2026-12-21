# Sessions end after eight hours

## Why
A leaked token should not work for ever.

## What changed
`login` and `sessionOf` in `src/auth.ts`, two tests in `test/auth.test.ts`.

## How verified
`npm test` passes.
- AC1: test/auth.test.ts, "a session is valid for 8 hours after the login" - passed
- AC2: test/auth.test.ts, "an old session is over and gives no user" - passed
- AC3: test/auth.test.ts, "an unknown or missing token has no session" - passed

## Risk and rollback
Low. Revert the commit.

## Out of scope
Refreshing a session.
