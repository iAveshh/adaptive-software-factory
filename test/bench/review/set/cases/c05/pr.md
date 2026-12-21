# Add GET /export for saved reports

## Why
Staff cannot get saved reports without logging in to the machine.

## What changed
`readReport` in `src/report.ts`, the `GET /export` route and an optional `query` on `Req` in `src/http.ts`, and tests for both.

## How verified
`npm test` passes.
- AC1: test/http.test.ts, "GET /export gives the text of a saved report" - passed
- AC2: test/http.test.ts, "GET /export gives 400 for no name and 404 for an unknown report" - passed
- AC3: test/http.test.ts, "GET /export needs a session" - passed

## Risk and rollback
Low. New route. Revert the commit.

## Out of scope
Listing reports.
