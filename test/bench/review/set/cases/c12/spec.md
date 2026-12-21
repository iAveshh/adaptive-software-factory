# Delete a user account

## Problem
There is no way to remove an account. Support removes them by hand in the store.

## Goals
A route that deletes a user account, allowed for the owner of the account and for admins.

## Non-goals
Deleting the orders of the user, and a confirmation step.

## Design
Add `DELETE /users/:id` to `src/http.ts` and `getUser` and `deleteUser` to `src/users.ts`. A signed in user may delete their own account; an admin may delete any account. Other requests get 403. An id that does not exist gets 404.

## Alternatives
Let only admins delete accounts. Users would then have to ask support.

## Acceptance criteria
1. A signed in user can delete their own account and gets 200.
2. A user who asks to delete another account gets 403 and the account stays.
3. An admin can delete any account; an id that does not exist gets 404.

## Risks and rollback
Medium: it removes data. Revert the commit to remove the route; deleted accounts do not come back.

## Assumptions
None

## Open questions
None
