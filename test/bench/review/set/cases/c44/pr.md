# Newest order first

## Why
The order a customer wants is usually the newest one.

## What changed
`listOrders` in `src/orders.ts` sorts by id number, highest first. One test in `test/orders.test.ts` and one in `test/http.test.ts`.

## How verified
`npm test` passes.
- AC1: test/orders.test.ts, "listOrders lists the newest order first" - passed
- AC2: test/http.test.ts, "GET /orders lists the newest order first" - passed
- AC3: test/orders.test.ts, "listOrders lists every saved order" - passed

## Risk and rollback
Low. Revert the commit.

## Out of scope
Paging and other lists of orders.
