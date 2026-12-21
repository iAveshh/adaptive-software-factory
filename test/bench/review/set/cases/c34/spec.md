# Order routes in their own file, and cancel

## Problem
`src/http.ts` holds the login route and the orders routes in one function, and a customer cannot cancel an order. The next routes would make the file harder to read.

## Goals
The routes move into their own files, and a customer can cancel an order of their own.

## Non-goals
No change to the answers of the routes that exist, and no refund.

## Design
`src/routes/session.ts` holds the login route and `requireUser`. `src/routes/orders.ts` holds the orders routes: list, place and the new `DELETE /orders/<id>`. `src/http.ts` keeps only a small dispatcher. `cancelOrder(id)` in `src/orders.ts` saves the order as `cancelled` and returns the stock of each of its lines. The tests of the orders routes move from `test/http.test.ts` to `test/routes-orders.test.ts`.

## Alternatives
Leaving the routes in `src/http.ts`; rejected, the file would keep growing.

## Acceptance criteria
1. `DELETE /orders/<id>` by the owner of a placed or paid order gives 200, the order is saved as `cancelled`, and the stock of each of its lines is back as it was before the order.
2. An order that is shipped, or cancelled already, is not cancelled: the route gives 409 and the order and the stock stay as they were.
3. The order of another user and an id that does not exist give 404.
4. `POST /login`, `GET /orders` and `POST /orders` give the same answers as before the move.

## Risks and rollback
Low to medium; the routes are moved and one is new. Revert the commit.

## Assumptions
An order is saved with its status as one of `placed`, `paid`, `shipped` or `cancelled`.

## Open questions
None
