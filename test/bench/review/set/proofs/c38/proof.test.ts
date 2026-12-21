import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { nextInvoiceNumber } from '../src/invoice.ts';
import { failNext, get, reset } from '../src/store.ts';

beforeEach(() => reset());

test('fifty calls at once give 1 to 50, each once', async () => {
  const numbers = await Promise.all(Array.from({ length: 50 }, () => nextInvoiceNumber()));
  assert.deepEqual(numbers, Array.from({ length: 50 }, (_, i) => i + 1));
  assert.equal(await get('invoice:last'), '50');
});

test('a failed call among calls at once rejects and leaves no gap', async () => {
  assert.equal(await nextInvoiceNumber(), 1);
  failNext(1);
  const results = await Promise.allSettled(Array.from({ length: 5 }, () => nextInvoiceNumber()));
  assert.equal(results.filter((r) => r.status === 'rejected').length, 1);
  const got = results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
  assert.deepEqual(got, [2, 3, 4, 5]);
  assert.equal(await nextInvoiceNumber(), 6);
});
