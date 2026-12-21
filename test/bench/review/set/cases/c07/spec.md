# Add reserveAll to the inventory

## Problem
Callers that reserve several lines call `reserve` one by one. Each caller writes the same loop.

## Goals
One function that reserves a list of lines.

## Non-goals
Rolling back when one line fails.

## Design
`reserveAll(lines)` in `src/inventory.ts` reserves the stock of each line with `reserve`.

## Alternatives
Leave the loop in each caller.

## Acceptance criteria
1. `reserveAll(lines)` reserves every line, and when it returns the stock of all of them is taken out.
2. An empty list of lines does nothing.

## Risks and rollback
Low. New function, no callers yet. Revert the commit.

## Assumptions
None

## Open questions
None
