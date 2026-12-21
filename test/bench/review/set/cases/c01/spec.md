# Add pageOf for paged lists

## Problem
Lists in shelf (orders, stock) are shown all at once. Callers need one page of a list at a time.

## Goals
A helper that gives one page of a list, using the page size rules we already have.

## Non-goals
A cursor or a total page count. No change to `clampSize`.

## Design
`pageOf(items, page, size?)` in `src/pagination.ts`. Pages are numbered from 1. The size goes through `clampSize`, so a missing or bad size gives the default of 20 and a size over 100 gives 100. A page below 1 or one that is not a whole number is refused with a `RangeError`.

## Alternatives
Paging in each caller. It would repeat the size rules.

## Acceptance criteria
1. `pageOf(items, 1, size)` returns the first `size` items and `pageOf(items, 2, size)` the next `size` items.
2. The size is clamped with `clampSize`: no size gives 20 items and a size of 500 gives 100.
3. A page past the end of the list is an empty list.

## Risks and rollback
Low. The function is new and nothing calls it yet. Revert the commit.

## Assumptions
None

## Open questions
None
