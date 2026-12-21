# Staff with more than one role

## Why
Support staff need two roles at once, and a user could have only one.

## What changed
`User.roles`, the role `support`, `createUser` with a list and `hasRole` in `src/users.ts`, and tests in `test/users.test.ts`.

## How verified
`npm test` passes.
- AC1: test/users.test.ts, "createUser then findUser", "an admin can be made" and "a user may have more than one role" - passed
- AC2: test/users.test.ts, "hasRole says whether the user has the role" - passed
- AC3: test/users.test.ts, "a user may have more than one role" and "hasRole says whether the user has the role" - passed

## Risk and rollback
Low. Revert the commit.

## Out of scope
None
