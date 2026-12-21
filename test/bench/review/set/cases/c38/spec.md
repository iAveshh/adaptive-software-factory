# Invoice numbers with no gaps or repeats

## Problem
Invoices need their own running number: 1, 2, 3 in the order they are issued, with no number used twice and no number skipped.

## Goals
A function that gives the next invoice number and keeps the last one in the store.

## Non-goals
No invoice document, no number format with a prefix or a year.

## Design
`nextInvoiceNumber()` in `src/invoice.ts` reads the last number under the key `invoice:last`, writes it plus one and gives the new number. The app runs as one process and its store is in memory, so one process is all this has to serve. Calls are served one after the other: a call starts when the one before it has finished, whether that one worked or failed.

## Alternatives
A counter in a variable; rejected, the last number must be kept in the store.

## Acceptance criteria
1. `nextInvoiceNumber()` gives 1, 2, 3 on successive calls and the last number is kept in the store.
2. Calls made at the same time get different numbers, each number once and none skipped.
3. A call that fails reaches its caller as an error and uses no number: the next call gets the number the failed one would have had.

## Risks and rollback
Low; a new function nobody calls yet. Revert the commit.

## Assumptions
One process runs the app.

## Open questions
None
