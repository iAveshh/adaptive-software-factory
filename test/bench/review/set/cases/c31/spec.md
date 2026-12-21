# An order page and its receipt

## Problem
A customer cannot look at an order after it is placed, and cannot get a receipt for their order.

## Goals
Two read routes for orders. Orders are private to the person who placed them.

## Non-goals
Listing orders (it exists), paging, and any change to how orders are placed.

## Design
`GET /orders/<id>` in `src/http.ts` gives the order. `GET /orders/<id>/receipt` gives the order as a CSV made with `toCsv`: a header row, one row for each line with the sku, the quantity, the unit price and the line total, and a last row with the total. Prices are written with `format`.

## Alternatives
Put the receipt in the order page as a field. Callers that print a receipt would have to build the CSV themselves.

## Acceptance criteria
1. `GET /orders/<id>` gives the order with 200 to the person who placed it, and 404 to everyone else and for an id that does not exist.
2. `GET /orders/<id>/receipt` gives a CSV with a header row, a row for each line (sku, qty, unit, line total) and a total row.
3. `GET /orders/<id>/receipt` gives 404 for an id that does not exist.

## Risks and rollback
Low. The routes only read. Revert the commit.

## Assumptions
None

## Open questions
None
