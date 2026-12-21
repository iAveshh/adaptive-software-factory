# An order page and its receipt

## Why
Customers and support need to read a single order and its receipt.

## What changed
Two read routes in `src/http.ts` and two tests in `test/http.test.ts`.

## How verified
`npm test` passes.
- AC1: test/http.test.ts, "a person who did not place an order gets 404 for its page, and an unknown id gives 404" - passed
- AC2: test/http.test.ts, "the owner reads an order and its receipt" - passed
- AC3: test/http.test.ts, "a person who did not place an order gets 404 for its page, and an unknown id gives 404" - passed

## Risk and rollback
Low. Read-only routes. Revert the commit.

## Out of scope
Paging the order list.
