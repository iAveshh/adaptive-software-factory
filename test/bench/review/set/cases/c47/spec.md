# A user may have more than one role

## Problem
A user has exactly one role. Support staff sometimes need the admin tools as well, so they would need two roles at once, and the record cannot hold that.

## Goals
A user can hold a list of roles. A new role `support` exists, and `hasRole(user, role)` tells whether a role is in the list of a user.

## Non-goals
Nothing that reads user records gives another result. Passwords, names and sessions do not change.

## Design
`User` in `src/users.ts` holds `roles: Role[]` in place of the single role. `createUser` takes one role or a list, and stores a list either way. `hasRole` looks for a role in that list.

## Alternatives
A second field next to the single role for the extra ones. Every check would have to look in two places.

## Acceptance criteria
1. A user made with one role holds a list with that one role.
2. A user made with a list of roles holds the whole list, in the order given.
3. `hasRole` is true for each role a user holds and false for any other.

## Risks and rollback
Low. Revert the commit.

## Assumptions
The shop has no accounts yet, so no stored record has the old shape.

## Open questions
None
