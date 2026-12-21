# Sessions end after eight hours

## Problem
A session token works for ever once it is made. A token that leaks stays useful to whoever holds it.

## Goals
A session stops working eight hours after the login that made it.

## Non-goals
Refreshing a session, a "remember me" option, and any change to who may sign in. Nothing else about sessions changes.

## Design
`login` in `src/auth.ts` saves the time the session ends with the user name. `sessionOf` takes the current time as an optional second argument (it defaults to `Date.now()`) and gives no user once that time is reached.

## Alternatives
A cleanup job that deletes old sessions. It leaves a gap between the job runs.

## Acceptance criteria
1. `sessionOf` gives the user for a token during the 8 hours after its login.
2. `sessionOf` gives no user for a token 8 hours or more after its login.
3. An unknown or empty token still gives no user.

## Risks and rollback
Low. Users who stay signed in for more than 8 hours sign in again. Revert the commit.

## Assumptions
None

## Open questions
None
