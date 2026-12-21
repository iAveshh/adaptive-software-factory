# Download all orders as CSV

## Why
Finance needs all orders in one file.

## What changed
`GET /admin/orders.csv` (admin only), `ordersCsv` in the new `src/export.ts`, and `safeCell` in `src/report.ts`. Tests in `test/export.test.ts`, `test/report.test.ts` and `test/http.test.ts`.

## How verified
`npm test` passes.
- AC1: test/http.test.ts, "GET /admin/orders.csv gives the orders to an admin and 403 to anyone else" - passed
- AC2: test/export.test.ts, "ordersCsv has a header and one row per order" and "an owner name with a comma or a quote stays in one cell" - passed
- AC3: test/report.test.ts, "safeCell puts a quote before text that starts with =, +, - or @" and test/export.test.ts, "an id that starts with = gets a quote in front" - passed

## Risk and rollback
Low; a new route and a new module. Revert the commit.

## Out of scope
Filters and paging.
