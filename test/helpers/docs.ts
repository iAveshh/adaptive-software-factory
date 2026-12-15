/** A spec and a pr.md that meet the documentation standard (src/evidence/document.ts). */
export const GOOD_SPEC = `# Add a thing

## Problem
Users cannot do the thing.

## Goals
Let them do it.

## Non-goals
Everything else.

## Design
A small change.

## Alternatives
Doing nothing.

## Acceptance criteria
The thing works.

## Risks and rollback
Low; revert the commit.

## Assumptions
None

## Open questions
None
`;

export const GOOD_PR = `# Add a thing

## Why
Users asked for it.

## What changed
One file.

## How verified
The tests pass.

## Risk and rollback
Low; revert.

## Out of scope
None
`;

/** GOOD_SPEC with a Jira id in its title. */
export const jiraSpec = (id: string): string => GOOD_SPEC.replace('# Add a thing', `# ${id} Add a thing`);
