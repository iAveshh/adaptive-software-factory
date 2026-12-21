# Move the routes into their own files and add cancel

## Why
`src/http.ts` was getting long, and customers asked to cancel an order.

## What changed
The login and orders routes now live in `src/routes/session.ts` and `src/routes/orders.ts`; `src/http.ts` is a dispatcher. New `DELETE /orders/<id>` and `cancelOrder(id)` in `src/orders.ts`. The orders route tests moved to `test/routes-orders.test.ts`; `test/routes-session.test.ts` is new.

## How verified
`npm test` passes.
- AC1: test/routes-orders.test.ts, "the owner cancels a placed order and the stock comes back" and test/orders.test.ts, "cancelOrder saves the order as cancelled, returns the stock and logs it" - passed
- AC2: test/routes-orders.test.ts, "the owner cancels a placed order and the stock comes back" - passed
- AC3: test/routes-orders.test.ts, "another user gets 404 and the order stays as it was" and "an unknown order id gives 404" - passed
- AC4: test/routes-orders.test.ts, "POST /orders places an order and GET /orders lists it", and test/http.test.ts and test/routes-session.test.ts for the login route - passed

## Risk and rollback
Low to medium; routes were moved. Revert the commit.

## Out of scope
Refunds.
