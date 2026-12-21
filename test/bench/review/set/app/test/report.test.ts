import assert from 'node:assert/strict';
import { test } from 'node:test';
import { csvField, toCsv } from '../src/report.ts';

test('a plain field is left as it is', () => {
  assert.equal(csvField('pen'), 'pen');
  assert.equal(csvField(42), '42');
});

test('a field with a comma, a quote or a line break is quoted', () => {
  assert.equal(csvField('a,b'), '"a,b"');
  assert.equal(csvField('say "hi"'), '"say ""hi"""');
  assert.equal(csvField('a\nb'), '"a\nb"');
});

test('toCsv writes one line per row', () => {
  assert.equal(toCsv([['sku', 'qty'], ['pen', 2]]), 'sku,qty\npen,2\n');
  assert.equal(toCsv([]), '');
});
