# Show one order

## Why
A buyer could list their orders but not open one, and support could not look at one.

## What changed
The `GET /orders/<id>` branch in `src/http.ts` and three tests in `test/http.test.ts`.

## How verified
`npm test` passes.
- AC1: test/http.test.ts, "GET /orders/<id> gives the order to its owner" and "GET /orders/<id> gives any order to an admin" - passed
- AC2: test/http.test.ts, "GET /orders/<id> gives 404 to another user and for an unknown id" - passed

## Risk and rollback
Low; a new read-only route. Revert the commit.

## Out of scope
None
