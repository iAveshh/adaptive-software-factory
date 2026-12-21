# Call the stock route /admin/inventory

## Why
The path should use the name the shop uses.

## What changed
The route in `src/http.ts`, and two tests in `test/http.test.ts`.

## How verified
`npm test` passes.
- AC1: test/http.test.ts, "an admin sets the stock of a sku and lists every order" - passed
- AC2: test/http.test.ts, "the old stock path is gone: an admin gets 404 and the stock stays as it was" - passed
- AC3: test/http.test.ts, "an admin sets the stock of a sku and lists every order" - passed

## Risk and rollback
Low. Revert the commit.

## Out of scope
Who may use which route.
