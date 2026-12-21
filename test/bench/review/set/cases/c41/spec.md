# Clearer names for the store functions

## Problem
The store functions `get`, `set`, `del` and `keys` have names that say little at the place where they are called, and `set` and `get` are easy to mix up with other things of the same name.

## Goals
Names that say what each function does, used everywhere in the app.

## Non-goals
No change in what any function does. No change in the store's errors or in the `failNext` and `reset` helpers.

## Design
In `src/store.ts`, `get`, `set`, `del` and `keys` become `readKey`, `writeKey`, `deleteKey` and `listKeys`, and every module and test of the app uses the new names. The old names stay exported as aliases of the new functions, for code outside this app, and so does `delete`, the alias of `del`. The functions are put in a new order in the file.

## Alternatives
Removing the old names; rejected, code outside this app still imports them.

## Acceptance criteria
1. `readKey`, `writeKey`, `deleteKey` and `listKeys` do what `get`, `set`, `del` and `keys` did, and the modules of the app call them under the new names.
2. The old names `get`, `set`, `del`, `keys` and `delete` are still exported and give the same results as before.

## Risks and rollback
Low; no behaviour changes. Revert the commit.

## Assumptions
None

## Open questions
None
