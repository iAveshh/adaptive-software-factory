# Add a stock report as CSV

## Problem
The shop has no way to hand the stock levels to the people who order supplies. They ask for a CSV they can open in a spreadsheet.

## Goals
A function that returns the stock of a list of skus as CSV text.

## Non-goals
No file writing, no sorting, no low-stock filter.

## Design
`stockCsv(skus)` in `src/report.ts` reads each sku with `stockOf` and writes a header line `sku,qty` and one line per sku, in the order given, using `toCsv`.

## Alternatives
Reading all stock keys from the store; rejected because the caller knows which skus it wants.

## Acceptance criteria
1. `stockCsv(skus)` returns a header line `sku,qty` and one line per sku in the order given; a sku with no stock is shown with 0.
2. When the store cannot be read, `stockCsv` rejects with the store error; it never returns a report with made-up numbers.

## Risks and rollback
Low; one new function, nothing calls it yet. Revert the commit.

## Assumptions
None

## Open questions
None
