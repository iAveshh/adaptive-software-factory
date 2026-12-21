# Download all orders as CSV

## Problem
Finance wants every order in one CSV file that they open in a spreadsheet. There is no way to get one.

## Goals
An admin can download all orders as a CSV file.

## Non-goals
No filters, no paging and no change to the other routes.

## Design
`GET /admin/orders.csv` in `src/http.ts` answers 200 with the CSV for an admin and 403 for any other signed-in user. `ordersCsv(orders)` in the new `src/export.ts` writes the header `id,owner,total,status` and one row per order; the total is written like `format` writes it. `safeCell(value)` in `src/report.ts` puts a `'` in front of text that starts with `=`, `+`, `-` or `@`.

## Alternatives
Writing the rows with `toCsv`; rejected, the owner cell is quoted by its own helper.

## Acceptance criteria
1. `GET /admin/orders.csv` gives 200 and the CSV to an admin, and 403 to any other signed-in user.
2. The file has the header `id,owner,total,status` and one row per order; a comma or a quote inside a cell does not split or break the row.
3. In the file, every text cell whose text starts with `=`, `+`, `-` or `@` has a `'` written in front of it.

## Risks and rollback
Low; one new route and one new module. Revert the commit.

## Assumptions
Orders are few enough to be listed in one answer.

## Open questions
None
