import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { getAdapter } from '../src/harness/index.js';

const fixture = readFileSync(new URL('./fixtures/claude-stream.jsonl', import.meta.url), 'utf8');
const claude = getAdapter('claude-code');
const copilot = getAdapter('copilot');
const opts = { cwd: '.', advisorEnabled: false };

describe('claude-code stream-json', () => {
  it('uses stream-json with --verbose only for a local run', () => {
    const local = claude.headless('p', { ...opts, local: true }).args;
    expect(local).toContain('stream-json');
    expect(local).toContain('--verbose');
    const ci = claude.headless('p', opts).args;
    expect(ci).toContain('json');
    expect(ci).not.toContain('stream-json');
    expect(ci).not.toContain('--verbose');
  });

  it('parseRun reads the result line of a stream', () => {
    const r = claude.parseRun(fixture);
    expect(r.costUsd).toBe(0.0032134);
    expect(r.isError).toBe(false);
  });

  it('parseRun of a stream without a result line is an error', () => {
    const noResult = fixture.split('\n').filter((l) => l !== '' && !l.includes('"type": "result"')).join('\n') + '\n';
    expect(claude.parseRun(noResult).isError).toBe(true);
  });

  it('parseRun keeps reading one JSON object as before', () => {
    expect(claude.parseRun('{"is_error":false,"total_cost_usd":0.5}')).toMatchObject({ costUsd: 0.5, isError: false });
  });

  it('streamLine gives the assistant text and null for anything else', () => {
    const lines = fixture.split('\n').filter((l) => l !== '');
    expect(claude.streamLine?.(lines[1]!)).toBe('ok');
    expect(claude.streamLine?.(lines[0]!)).toBeNull();
    expect(claude.streamLine?.(lines[2]!)).toBeNull();
    const tool = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: {} }] } });
    expect(claude.streamLine?.(tool)).toBeNull();
    expect(claude.streamLine?.('not json')).toBeNull();
    const two = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'a' }, { type: 'tool_use' }, { type: 'text', text: 'b' }] } });
    expect(claude.streamLine?.(two)).toBe('a\nb');
  });
});

describe('copilot streamLine', () => {
  it('gives the text of an assistant message event', () => {
    expect(copilot.streamLine?.(JSON.stringify({ type: 'assistant.message', data: { content: 'hello' } }))).toBe('hello');
    expect(copilot.streamLine?.(JSON.stringify({ type: 'assistant', content: 'hi' }))).toBe('hi');
    expect(copilot.streamLine?.(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'yo' }] } }))).toBe('yo');
  });

  it('is null for anything else', () => {
    expect(copilot.streamLine?.(JSON.stringify({ type: 'tool.call', data: { content: 'x' } }))).toBeNull();
    expect(copilot.streamLine?.(JSON.stringify({ type: 'assistant.message', data: {} }))).toBeNull();
    expect(copilot.streamLine?.('plain text')).toBeNull();
    expect(copilot.streamLine?.('[1,2]')).toBeNull();
  });
});

describe('opencode', () => {
  it('has no streamLine', () => {
    expect(getAdapter('opencode').streamLine).toBeUndefined();
  });
});
