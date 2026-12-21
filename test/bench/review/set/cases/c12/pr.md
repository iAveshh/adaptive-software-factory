# Delete a user account

## Why
Support removes accounts by hand. Owners and admins can now do it.

## What changed
`DELETE /users/:id` in `src/http.ts`, `getUser` and `deleteUser` in `src/users.ts`, three tests in `test/http.test.ts`.

## How verified
`npm test` passes. Per criterion:
- AC1: test/http.test.ts, "a user deletes their own account" - passed
- AC2: test/http.test.ts, "a user cannot delete another account" - passed
- AC3: test/http.test.ts, "an admin deletes any account, and an unknown id gives 404" - passed

## Risk and rollback
Medium; accounts are removed for good. Revert the commit to take the route away.

## Out of scope
Deleting the orders of a removed user.
