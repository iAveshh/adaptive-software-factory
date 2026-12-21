import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ordersCsv } from '../src/export.ts';
import { setStock } from '../src/inventory.ts';
import { listOrders, placeOrder } from '../src/orders.ts';
import { reset } from '../src/store.ts';

// Reads one CSV line into its cells, with the CSV quotes taken off.
function cells(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') quoted = false; else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { out.push(cur); cur = ''; } else cur += ch;
  }
  out.push(cur);
  return out;
}

test('every text cell that starts with = + - or @ has a quote in front, the owner cell too', async () => {
  reset();
  await setStock('pen', 10);
  for (const name of ['=HYPERLINK("http://x")', '+1', '-2', '@x', 'ann']) await placeOrder(name, [{ sku: 'pen', qty: 1, unitCents: 150 }]);
  const lines = ordersCsv(await listOrders()).split('\n').filter((l) => l !== '');
  const owners = lines.slice(1).map((l) => cells(l)[1]);
  assert.deepEqual(owners, ["'=HYPERLINK(\"http://x\")", "'+1", "'-2", "'@x", 'ann']);
});
