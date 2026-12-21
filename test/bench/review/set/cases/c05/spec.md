# Add GET /export for saved reports

## Problem
Saved CSV reports sit in a folder on the server. Staff can only get them by logging in to the machine.

## Goals
A route that gives the text of a saved report to a signed-in user.

## Non-goals
Listing the reports, uploading them or choosing a format.

## Design
`GET /export` takes the report name from the `name` query value and answers with the text of that file from the reports folder. The folder is `REPORTS_DIR`, or `reports` under the working directory. The route is behind the same sign-in as the others. `Req` gets an optional `query`.

## Alternatives
Put the reports in the store. They are large and the store is in memory.

## Acceptance criteria
1. `GET /export` with `name=sales.csv` answers 200 and the text of the saved report `sales.csv`.
2. A request with no name answers 400, and a name with no saved report answers 404.
3. A request with no session answers 401, as the other routes do.

## Risks and rollback
Low. New route, nothing else calls it. Revert the commit.

## Assumptions
None

## Open questions
None
