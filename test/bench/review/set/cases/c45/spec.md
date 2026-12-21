# One unit for times: milliseconds

## Problem
The one time setting of the shop is written in minutes, and a cart that is saved for later needs a time of hours. Anyone who reads a time setting has to know its unit, and the next setting could pick a third one.

## Goals
Every time in `src/config.ts` is in milliseconds, and a cart saved for later is kept for 2 hours.

## Non-goals
Any change to how long a checkout hold lasts, and any new setting besides the saved cart time.

## Design
`src/config.ts` writes `HOLD_TIME` as `15 * 60 * 1000` and adds `CART_TIME` as `2 * 60 * 60 * 1000`. A new `src/saved-carts.ts` has `saveCart(owner, cart, now)` and `savedCart(owner, now)`; the saved cart is gone once `CART_TIME` has passed. Both take the time as an optional last argument that defaults to `Date.now()`.

## Alternatives
Keep minutes and add the saved cart time in hours. Every reader would still have to look up the unit of each setting.

## Acceptance criteria
1. Every time in `src/config.ts` is a number of milliseconds.
2. A saved cart is there 1 hour 59 minutes after it was saved and gone after 2 hours.
3. A checkout hold still ends 15 minutes after it is made.

## Risks and rollback
Low. Revert the commit.

## Assumptions
None

## Open questions
None
