# Salt each password

## Why
Equal passwords should not give equal stored hashes.

## What changed
`hashPassword` and `createUser` in `src/users.ts`. Three tests in `test/users.test.ts`.

## How verified
`npm test` passes.
- AC1: test/users.test.ts, "two users with one password get different hashes" - passed
- AC2: test/users.test.ts, "the password is not stored as it was typed" - passed
- AC3: test/auth.test.ts, "login gives a token that names the user" - passed

## Risk and rollback
Low. Revert the commit.

## Out of scope
A stronger hash function.
