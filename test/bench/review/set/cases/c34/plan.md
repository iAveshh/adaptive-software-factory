1. Add `src/routes/types.ts`, `src/routes/session.ts` and `src/routes/orders.ts`; move the login and orders code out of `src/http.ts`, which keeps a small dispatcher.
2. Add `cancelOrder(id)` to `src/orders.ts` and the `DELETE /orders/<id>` route.
3. Move the orders route tests to `test/routes-orders.test.ts` and add the cancel tests; add tests for the session routes and for `cancelOrder`.
4. Run `npm test`.
