# Names are the same in any letter case

## Why
Lookups by name depended on the exact letters typed.

## What changed
`nameKey` in `src/users.ts` lower-cases the name, and two tests in `test/users.test.ts`.

## How verified
`npm test` passes.
- AC1: test/users.test.ts, "findUser finds a name in any letter case, and the user keeps the name as it was typed" - passed
- AC2: test/users.test.ts, "two names that differ only in letter case are the same name" - passed
- AC3: test/users.test.ts, "findUser finds a name in any letter case, and the user keeps the name as it was typed" - passed

## Risk and rollback
Low. Revert the commit.

## Out of scope
None
