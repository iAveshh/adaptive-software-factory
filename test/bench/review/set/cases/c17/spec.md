# Log every login attempt

## Problem
We cannot tell who tried to sign in, or how often a login failed. Support asks for a trail.

## Goals
One log entry for every login attempt, good or bad.

## Non-goals
Locking an account after failed logins, and alerts.

## Design
`login` in `src/auth.ts` writes an `auth.login` entry with `log` for every attempt, before it gives a token or throws.

## Alternatives
Log only the failures. A trail of successes helps support too.

## Acceptance criteria
1. Every call of `login` adds one `auth.login` entry to the log, whether it works or not.
2. The entry says who tried (`name`) and whether it worked (`ok`).

## Risks and rollback
Low. Revert the commit.

## Assumptions
None

## Open questions
None
