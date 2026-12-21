# Clearer names for the store functions

## Why
The names `get`, `set`, `del` and `keys` said little where they were called.

## What changed
`src/store.ts` has `readKey`, `writeKey`, `deleteKey` and `listKeys`, with the old names kept as aliases; `src/users.ts`, `src/auth.ts`, `src/inventory.ts` and `src/orders.ts` use the new names; `test/store.test.ts` uses them too, and `test/store-old-names.test.ts` covers the old names.

## How verified
`npm test` passes.
- AC1: test/store.test.ts, "writeKey then readKey", "deleteKey says whether the key was there", "listKeys lists a prefix in order" and "failNext makes the next calls fail, then it recovers" - passed
- AC2: test/store-old-names.test.ts, "each old name is the function of its new name", "set then get through the old names", "del and delete say whether the key was there" and "keys lists a prefix in order" - passed

## Risk and rollback
Low; no behaviour changes. Revert the commit.

## Out of scope
None
