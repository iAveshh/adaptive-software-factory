import assert from 'node:assert/strict';
import { test } from 'node:test';
import { daysInMonth } from '../src/report.ts';

const COMMON = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const LEAP = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

test('every month of 2023 and 2024 has its length', () => {
  for (let m = 1; m <= 12; m++) {
    assert.equal(daysInMonth(2023, m), COMMON[m - 1], `2023-${m}`);
    assert.equal(daysInMonth(2024, m), LEAP[m - 1], `2024-${m}`);
  }
});

test('century years follow the Gregorian rule', () => {
  assert.equal(daysInMonth(1900, 2), 28);
  assert.equal(daysInMonth(2000, 2), 29);
});

test('the ends of the allowed years work and outside them is refused', () => {
  assert.equal(daysInMonth(1000, 12), 31);
  assert.equal(daysInMonth(9999, 12), 31);
  assert.throws(() => daysInMonth(999, 1), RangeError);
  assert.throws(() => daysInMonth(10000, 1), RangeError);
  assert.throws(() => daysInMonth(2023, 0), RangeError);
  assert.throws(() => daysInMonth(2023, 13), RangeError);
});
