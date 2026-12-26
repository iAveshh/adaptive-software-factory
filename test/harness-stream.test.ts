import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { getAdapter } from '../src/harness/index.js';
import { spawnStreaming, streamHandler } from '../src/local/run.js';

const fixture = readFileSync(new URL('./fixtures/claude-stream.jsonl', import.meta.url), 'utf8');
const claude = getAdapter('claude-code');
const copilot = getAdapter('copilot');
const opts = { cwd: '.', advisorEnabled: false };

describe('claude-code stream-json', () => {
  it('uses stream-json with --verbose for a builder run, local or CI, and json for the CI reviewer', () => {
    const local = claude.headless('p', { ...opts, local: true }).args;
    expect(local).toContain('stream-json');
    expect(local).toContain('--verbose');
    expect(claude.headless('p', opts).args).toContain('stream-json');
    const ci = claude.headless('p', { ...opts, reviewer: { browser: false } }).args;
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

describe('claude-code runFailure', () => {
  it('gives the subtype and the result text of the final result event of a stream', () => {
    const out = [
      JSON.stringify({ type: 'system', subtype: 'init' }),
      JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'earlier' }),
      JSON.stringify({ type: 'result', subtype: 'error_max_turns', is_error: true, result: 'Reached the turn limit\nmore' }),
    ].join('\n');
    expect(claude.runFailure?.(out)).toBe('error_max_turns: Reached the turn limit\nmore');
  });
  it('reads one JSON object too, and is null when nothing says why', () => {
    expect(claude.runFailure?.('{"subtype":"error_during_execution","is_error":true}')).toBe('error_during_execution');
    expect(claude.runFailure?.('not json')).toBeNull();
    expect(claude.runFailure?.('{"type":"result","is_error":true}')).toBeNull();
  });
});

describe('streamHandler', () => {
  const take = (adapter: Parameters<typeof streamHandler>[0], lines: string[]) => {
    const shown: string[] = [];
    const progress: string[] = [];
    const h = streamHandler(adapter, (l) => shown.push(l), { line: (t) => progress.push(t) });
    for (const l of lines) h?.(l);
    return { shown, progress };
  };
  const tool = JSON.stringify({ type: 'tool.call', data: {} });
  const said = (t: string) => JSON.stringify({ type: 'assistant.message', data: { content: t } });

  it('copilot: echoes raw lines until streamLine recognises one, then only assistant text and non-JSON lines', () => {
    const r = take(copilot, [tool, 'plain', said('Reading'), tool, 'oops: failed']);
    expect(r.shown).toEqual([tool, 'plain', '  › Reading', 'oops: failed']);
    expect(r.progress).toEqual(['Reading']);
  });
  it('claude-code: never echoes JSON events raw, but always echoes non-JSON lines', () => {
    const init = JSON.stringify({ type: 'system', subtype: 'init' });
    const text = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Hi\u001b[31m there\nmore' }] } });
    const r = take(claude, [init, 'Error: not signed in', text]);
    expect(r.shown).toEqual(['Error: not signed in', '  › Hi there']);
    expect(r.progress).toEqual(['Hi there']);
  });
  it('is undefined without streamLine', () => expect(streamHandler({ ...copilot, streamLine: undefined }, () => {}, null)).toBeUndefined());
});

describe('spawnStreaming', () => {
  it('does not garble a multibyte character split across two chunks', async () => {
    // "é" is two bytes in UTF-8; the child writes them in separate chunks, 50 ms apart.
    const script = "process.stdout.write(Buffer.from([0x63, 0x61, 0x66, 0xc3])); setTimeout(() => process.stdout.write(Buffer.from([0xa9, 0x0a])), 50);";
    const lines: string[] = [];
    const r = await spawnStreaming(process.execPath, ['-e', script], { cwd: '.', env: process.env, timeoutMs: 10_000, onLine: (l) => lines.push(l) });
    expect(r.exitCode).toBe(0);
    expect(lines).toEqual(['café']);
    expect(r.stdout).toBe('café\n');
  });
});

describe('spawnStreaming and a signal', () => {
  it.each(['SIGINT', 'SIGTERM'] as const)('reports %s, though the harness ends with 0; without one there is no such field', async (sig) => {
    expect('signalled' in (await spawnStreaming('true', [], { cwd: '.', env: process.env, timeoutMs: 10_000, onLine: () => {} }))).toBe(false);
    const before = process.listeners(sig);
    let ready = false;
    const done = spawnStreaming('sh', ['-c', `trap "exit 0" ${sig.slice(3)}; echo ready; sleep 5 >/dev/null & wait`], { cwd: '.', env: process.env, timeoutMs: 20_000, onLine: () => { ready = true; } });
    await vi.waitFor(() => expect(ready).toBe(true));
    process.listeners(sig).filter((l) => !before.includes(l))[0]!(sig);
    expect(await done).toMatchObject({ exitCode: 0, signalled: true, timedOut: false });
  });
});

describe('claude-code usageLimit', () => {
  const real = readFileSync(new URL('./fixtures/claude-run-usage-limit.json', import.meta.url), 'utf8');
  const limited = (result: string, extra: Record<string, unknown> = {}): string => JSON.stringify({ type: 'result', is_error: true, result, ...extra });
  const of = (out: string): unknown => claude.usageLimit?.(out);

  it('reads the real 5-hour result', () => {
    expect(of(real)).toEqual({ name: '5-hour', resets: '3:20am (UTC)' });
  });
  it('reads the weekly limit with a date, with or without a year, and a model limit', () => {
    expect(of(limited("You've hit your weekly limit · resets Dec 27, 6:11am (UTC)"))).toEqual({ name: 'weekly', resets: 'Dec 27, 6:11am (UTC)' });
    expect(of(limited('You’ve hit your weekly limit · resets Jan 2, 2027, 11pm (America/Los_Angeles)'))).toEqual({ name: 'weekly', resets: 'Jan 2, 2027, 11pm (America/Los_Angeles)' });
    expect(of(limited("You've hit your Opus limit · resets 3pm (Asia/Calcutta)"))).toEqual({ name: 'Opus', resets: '3pm (Asia/Calcutta)' });
  });
  it('gives no name for "usage limit" and no reset when there is none', () => {
    expect(of(limited("You've hit your usage limit · resets 3:20am (UTC)"))).toEqual({ name: null, resets: '3:20am (UTC)' });
    expect(of(limited("You've hit your 5-hour limit"))).toEqual({ name: '5-hour', resets: null });
  });
  it('is found by the field alone, and by the text alone', () => {
    expect(of(limited('something new', { api_error: 'usage_limit_reached' }))).toEqual({ name: null, resets: null });
    expect(of(limited('You’ve hit your 5-hour limit · resets 3:20am (UTC)'))).toEqual({ name: '5-hour', resets: '3:20am (UTC)' });
  });
  it('takes no hostile text into the name or the reset time', () => {
    const at = { api_error: 'usage_limit_reached' };
    expect(of(limited("You've hit your 5-hour\n@team limit · resets 3am (UTC)", at))).toEqual({ name: null, resets: '3am (UTC)' });
    expect(of(limited("You've hit your <b>x</b> limit · resets <img src=x>", at))).toEqual({ name: null, resets: null });
    expect(of(limited("You've hit your @name limit · resets @name", at))).toEqual({ name: null, resets: null });
    expect(of(limited(`You've hit your ${'a'.repeat(200)} limit · resets 3am (${'Z'.repeat(200)})`, at))).toEqual({ name: null, resets: null });
    expect(of(limited("You've hit your 5-hour limit · resets 3am (@team)", at))).toEqual({ name: '5-hour', resets: null });
    expect(of(limited("You've hit your 5-hour limit · resets\n3am (UTC)", at))).toEqual({ name: '5-hour', resets: null });
  });
  it('is null when the run is no error, an ordinary 429, too little credit or not JSON', () => {
    expect(of(JSON.stringify({ type: 'result', is_error: false, result: "You've hit your 5-hour limit" }))).toBeNull();
    expect(of(limited('API Error: Request rejected (429) · slow down', { api_error_status: 429, api_error_type: 'rate_limit_error' }))).toBeNull();
    expect(of(limited('Credit balance is too low'))).toBeNull();
    expect(of(limited('The test said: You\'ve hit your 5-hour limit'))).toBeNull();
    expect(of('not json')).toBeNull();
    expect(of('')).toBeNull();
  });
  it('reads the last result line of a stream', () => {
    const out = [JSON.stringify({ type: 'system', subtype: 'init' }), real.trim()].join('\n') + '\n';
    expect(of(out)).toEqual({ name: '5-hour', resets: '3:20am (UTC)' });
  });
  it('copilot reports no limit', () => {
    expect(copilot.usageLimit).toBeUndefined();
  });
});
