# Let a user change their password

## Why
A user whose password is known to others needs a way to replace it.

## What changed
`setPassword` in `src/users.ts` and `POST /password` in `src/http.ts`. Tests in `test/users.test.ts` and `test/http.test.ts`.

## How verified
`npm test` passes.
- AC1: test/http.test.ts, "POST /password sets a new password that signs in" - passed
- AC2: test/http.test.ts, "POST /password sets a new password that signs in" - passed
- AC3: test/http.test.ts, "POST /password with a short new password gives 400 and keeps the old one" and test/users.test.ts, "setPassword stores the hash of the new password and refuses a short one" - passed

## Risk and rollback
Medium; it changes passwords. Revert the commit.

## Out of scope
Password reset by email.
