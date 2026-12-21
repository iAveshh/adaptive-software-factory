import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { clearLog, entries, log } from '../src/log.ts';

beforeEach(() => clearLog());

test('log appends entries in order', () => {
  log('start');
  log('order.placed', { id: 'o1', total: 500 });
  assert.deepEqual(entries().map((e) => e.event), ['start', 'order.placed']);
  assert.deepEqual(entries()[1]!.fields, { id: 'o1', total: 500 });
});

test('log keeps its own copy of the fields', () => {
  const fields = { id: 'o1' };
  log('x', fields);
  fields.id = 'changed';
  assert.equal(entries()[0]!.fields.id, 'o1');
});

test('clearLog empties the list', () => {
  log('x');
  clearLog();
  assert.equal(entries().length, 0);
});
