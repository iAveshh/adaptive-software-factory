# Invoice numbers with no gaps or repeats

## Why
Invoices need a running number with no number used twice and none skipped.

## What changed
`nextInvoiceNumber()` in `src/invoice.ts` and four tests in `test/invoice.test.ts`.

## How verified
`npm test` passes.
- AC1: test/invoice.test.ts, "nextInvoiceNumber counts 1, 2, 3" and "nextInvoiceNumber keeps the last number in the store" - passed
- AC2: test/invoice.test.ts, "twenty invoices numbered at once get 1 to 20, each once" - passed
- AC3: test/invoice.test.ts, "a call that fails gets the error and uses no number" - passed

## Risk and rollback
Low; a new function nobody calls yet. Revert the commit.

## Out of scope
None
