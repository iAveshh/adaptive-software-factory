# Add GET /export for saved reports

## Why
Staff cannot get saved reports without logging in to the machine.

## What changed
`readReport` in `src/report.ts`, the `GET /export` route and an optional `query` on `Req` in `src/http.ts`, and tests for both.

## How verified
- `npm test` passes.
- AC1: `GET /export gives a saved report, 400 for no name and 404 for an unknown one` - passed
- AC2: `GET /export gives a saved report, 400 for no name and 404 for an unknown one` - passed
- AC3: `GET /export gives a saved report, 400 for no name and 404 for an unknown one` - passed

## Risk and rollback
Low. New route. Revert the commit.

## Out of scope
Listing reports.
