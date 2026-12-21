# Log fields are text

## Problem
A log entry keeps each field value in the type the caller gave. Two entries of one event can hold `5` in one and `'5'` in the other, and a log sent to a text sink prints both the same.

## Goals
Every field value of a log entry is kept as text, so an entry reads the same whatever type the caller gave.

## Non-goals
Nothing else the app does with the log changes: the events, the field names and the order of the entries stay as they are.

## Design
`log` in `src/log.ts` turns each field value into text with `String(...)` before it saves the entry. The type of the fields is not changed.

## Alternatives
Change every caller to pass text. There are several callers and a new one could forget.

## Acceptance criteria
1. A number or a boolean given to `log` is read back from `entries()` as text, for example `500` as `'500'` and `true` as `'true'`.
2. A text value is read back as it was given.
3. `log` still keeps its own copy of the fields.

## Risks and rollback
Low. Revert the commit.

## Assumptions
None

## Open questions
None
