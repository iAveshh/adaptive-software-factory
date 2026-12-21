# Change your password

## Problem
A user cannot change their password. Someone whose password is known to others has no way to replace it.

## Goals
A signed-in user can set a new password.

## Non-goals
No password reset by email and no change to how the password is stored.

## Design
`setPassword(name, next)` in `src/users.ts` stores the hash of the new password for a user and refuses one shorter than 8 characters with a `RangeError`. `POST /password` in `src/http.ts` takes `{ current, next }` for the signed-in user and answers 204 when the password was changed, 403 when `current` is not the user's password and 400 for a bad request, such as a short `next`.

## Alternatives
Letting any session set a new password with only `next`; rejected, a session alone must not be enough to take over an account.

## Acceptance criteria
1. `POST /password` with the wrong `current` gives 403 and the password stays as it was.
2. `POST /password` with the right `current` and a `next` of 8 characters or more gives 204, and the user then signs in with `next` and no longer with the old password.
3. A `next` shorter than 8 characters gives 400 and the password stays as it was.

## Risks and rollback
Medium; passwords are changed by this route. Revert the commit.

## Assumptions
The hash of `src/users.ts` stays as it is.

## Open questions
None
