# Find a user by name in any letter case

## Problem
Support finds accounts by name, and `Ann`, `ann` and `ANN` are three different lookups today. Two people can also take names that differ only in their capital letters.

## Goals
A name is found whatever letters the caller types in capitals, and the user record keeps the name as it was first typed.

## Non-goals
Changing the password rules, the roles or the session code.

## Design
`findUser` and `createUser` in `src/users.ts` share one key for the name index, built from the name in lower case. The name in the user record is not changed.

## Alternatives
Scan every user and compare the names. It reads the whole store for each lookup.

## Acceptance criteria
1. A user created as `Ann` is found with `Ann`, `ann` and `ANN`, and the record still says `Ann`.
2. A name that differs from a taken name only in letter case is refused as taken.
3. Every name that is stored is found, whatever letter case the lookup uses.

## Risks and rollback
Low. Names already stored with capitals are not found until their index is written again. Revert the commit.

## Assumptions
None

## Open questions
None
