# Names are the same in any letter case

## Problem
Support finds accounts by name, and `Ann`, `ann` and `ANN` are three different lookups today. Two people can also take names that differ only in their capital letters.

## Goals
A name is found whatever letters the caller types in capitals, and the user record keeps the name as it was first typed.

## Non-goals
Changing the password rules, the roles or the session code.

## Design
`nameKey` in `src/users.ts` builds the key of the name index. It now builds it from the name in lower case. The name in the user record is not changed.

## Alternatives
Scan every user and compare the names. It reads the whole store for each lookup.

## Acceptance criteria
1. A user created as `Ann` is found with `Ann`, `ann` and `ANN`, and the record still says `Ann`.
2. A name that differs from a taken name only in letter case is refused as taken.
3. Every name that is stored is found, whatever letter case the lookup uses.

## Risks and rollback
Low. Revert the commit.

## Assumptions
The shop has no accounts yet, so no name is stored with capitals before this ships.

## Open questions
None
