import { describe, expect, it } from 'vitest';
import { parseJsonLines } from '../src/harness/jsonl.js';

describe('parseJsonLines', () => {
  it('collects JSON object lines, skips others, flags an error object', () => {
    const r = parseJsonLines('{"a":1}\nnot json\n{"type":"error"}');
    expect(r.objects).toHaveLength(2);
    expect(r.hasError).toBe(true);
  });
  it('gives no objects for empty output', () => {
    const r = parseJsonLines('');
    expect(r.objects).toHaveLength(0);
    expect(r.hasError).toBe(false);
  });
  it('parses one pretty-printed multi-line object', () => {
    expect(parseJsonLines('{\n  "a": 1,\n  "b": 2\n}\n').objects).toHaveLength(1);
  });
  it('ignores arrays and scalars', () => {
    expect(parseJsonLines('[1,2]\n3\n"x"\ntrue\nnull').objects).toHaveLength(0);
  });
  it('treats an empty error string as no error and an error object as an error', () => {
    expect(parseJsonLines('{"error":""}').hasError).toBe(false);
    expect(parseJsonLines('{"error":{"m":1}}').hasError).toBe(true);
  });
});
