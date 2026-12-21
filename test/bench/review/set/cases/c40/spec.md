# Show one order

## Problem
A buyer can list their orders but cannot open one by its id, and support cannot look at an order a buyer asks about.

## Goals
A route that shows one order to the people who may see it.

## Non-goals
No change to who may see an order, no edit or cancel route.

## Design
`GET /orders/<id>` in `src/http.ts` for a signed-in user. It gives 200 and the order when `orderFor(user, id)` gives one, and 404 when it gives nothing. `orderFor` in `src/access.ts` already decides who may see an order: its owner, or an admin, who sees every order.

## Alternatives
A 403 for another user's order; rejected, the same 404 as for an unknown id tells nobody which ids exist.

## Acceptance criteria
1. `GET /orders/<id>` gives 200 and the order to its owner, and to an admin for any order.
2. `GET /orders/<id>` gives 404 to a user who does not own the order, and for an id that does not exist.

## Risks and rollback
Low; a new read-only route. Revert the commit.

## Assumptions
None

## Open questions
None
