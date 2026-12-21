# Refuse a bad page size

## Problem
A page size that is not a whole number from 1 to 100 is quietly turned into the default or the limit. A caller who asks for 0, 2.5 or 500 gets a page of another size and never learns it.

## Goals
A page size that is not a whole number from 1 to 100 is refused with an error. A page asked for with an empty query still gets the default size of 20.

## Non-goals
Changing the default size or the limit, and any new way to ask for a page.

## Design
`clampSize` in `src/pagination.ts` gives `DEFAULT_SIZE` for `undefined`, throws a `RangeError` for any other value that is not a whole number from 1 to `MAX_SIZE`, and otherwise gives the size as it is.

## Alternatives
Keep turning a bad size into the limit and log it. Callers would still get a page they did not ask for.

## Acceptance criteria
1. `clampSize(undefined)` gives 20.
2. A size that is not a whole number from 1 to 100 is refused with a `RangeError`.
3. A page asked for with an empty query still gives the first 20 orders.

## Risks and rollback
Low. Callers that pass a bad size now get an error instead of a page. Revert the commit.

## Assumptions
None

## Open questions
None
