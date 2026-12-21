# Call the stock route /admin/inventory

## Problem
The admin route that sets the stock of a sku is called `POST /admin/stock`. The rest of the shop, and the admin tool, call that data the inventory, so the path surprises the people who use it.

## Goals
The route that sets stock is `POST /admin/inventory`, and the old path is no longer served.

## Non-goals
No change to who may use which route, to the body `{ sku, qty }` or to the answers.

## Design
`src/http.ts` serves the route under the new path. Nothing else about it changes.

## Alternatives
Serve both paths for a while. Only the admin tool calls the route, and it is updated with this change, so a second path would only be left behind.

## Acceptance criteria
1. An admin who sends `{ sku, qty }` to `POST /admin/inventory` gets 204, and the stock of the sku is `qty`.
2. `POST /admin/stock` is no longer served: an admin who sends it gets 404 and the stock is unchanged.
3. `GET /admin/orders` still lists every order for an admin.

## Risks and rollback
Low. The admin tool must use the new path from the day this ships. Revert the commit.

## Assumptions
None

## Open questions
None
