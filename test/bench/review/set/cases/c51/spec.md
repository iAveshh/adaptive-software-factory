# Staff with more than one role

## Problem
A user has exactly one role today. Support staff need to see the support tools and also keep their admin rights, so they need two roles at once.

## Goals
A user can have more than one role, and there is a new role `support`.

## Non-goals
Nothing that reads user records gives another result than before for a user with one role.

## Design
`User` in `src/users.ts` holds a list `roles` in place of the single `role`. `createUser` takes one role or a list of roles; one role gives a list of one. A new `hasRole(user, role)` says whether a user has a role. `Role` gains `support`.

## Alternatives
Keep `role` and add a second field `extraRoles`; rejected, two fields can disagree.

## Acceptance criteria
1. A user made with one role has a list of that one role; a user made with a list has that list.
2. `hasRole(user, role)` is true for each role the user has and false for any other.
3. A user can have the role `support` with or without `admin`.

## Risks and rollback
Low. Revert the commit.

## Assumptions
The shop has no accounts yet, so no user record is stored with the single `role` before this ships.

## Open questions
None
