# A user may have more than one role

## Why
Support staff need more than one role at a time.

## What changed
`Role`, `User`, `createUser` and the new `hasRole` in `src/users.ts`. Tests in `test/users.test.ts`.

## How verified
`npm test` passes.
- AC1: test/users.test.ts, "createUser then findUser" - passed
- AC2: test/users.test.ts, "a user can hold more than one role" - passed
- AC3: test/users.test.ts, "hasRole tells the roles a user holds" - passed

## Risk and rollback
Low. Revert the commit.

## Out of scope
Passwords, names and sessions.
