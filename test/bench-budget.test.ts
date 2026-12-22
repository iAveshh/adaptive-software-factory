// Row T3 (offline) and the pieces under it: the pass ceiling, the `claude` wrapper, the pass loop.
import { describe, expect, it } from 'vitest';
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { costUnknown, MODEL_NAME, readRunResult, realBinFor, share, spentSoFar, wrapperLauncher, WRAPPER } from './bench/budget.js';
import { runPass } from './bench/pass.js';
import { runTrial } from './bench/trial.js';
import { CLAUDE, factoryYaml, root, usePipelineBundle } from './helpers/workflow-exec-pipeline.js';

usePipelineBundle();

const tmp = (): string => mkdtempSync(join(tmpdir(), 'bench-budget-'));

describe('share', () => {
  it('a fresh pass: the ceiling over the runs expected, never more than 1 USD', () => {
    expect(share(8, 0, 105)).toBe(0.07);
    expect(share(8, 0, 4)).toBe(1);
    expect(share(1, 0, 3)).toBe(0.33);
  });
  it('a nearly spent pass gets what is left; a spent pass gets 0', () => {
    expect(share(8, 7.9, 5)).toBe(0.02);
    expect(share(8, 7.995, 1)).toBe(0);
    expect(share(8, 8, 5)).toBe(0);
    expect(share(8, 9, 5)).toBe(0);
  });
  it('rounds down to cents; no runs left counts as one', () => {
    expect(share(1, 0, 7)).toBe(0.14);
    expect(share(0.5, 0, 0)).toBe(0.5);
    expect(share(0, 0, 3)).toBe(0);
  });
});

/** What the real CLI prints for `--output-format stream-json --verbose`: one JSON object per line, the result record last. */
const STREAM = [
  { type: 'system', subtype: 'init', session_id: 's', model: 'm' },
  { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'looking' }] } },
  { type: 'result', subtype: 'success', is_error: false, duration_ms: 25000, num_turns: 9, total_cost_usd: 0.4321, result: 'done', usage: {} },
].map((o) => JSON.stringify(o)).join('\n') + '\n';

describe('readRunResult (a stream-json run, the first paid pilot: cost null, turns 0)', () => {
  it('reads the last result line of stream-json output, and the one object of json output', () => {
    expect(readRunResult(STREAM)).toEqual({ seen: true, cost: 0.4321, turns: 9, subtype: 'success', isError: false, keys: expect.arrayContaining(['type', 'subtype', 'total_cost_usd', 'num_turns']), resultCount: 1, foreignResults: 0, models: null });
    expect(readRunResult(JSON.stringify({ type: 'result', subtype: 'error_max_turns', is_error: true, num_turns: 3, total_cost_usd: 0.5 }))).toMatchObject({ seen: true, cost: 0.5, turns: 3, subtype: 'error_max_turns', isError: true });
    // The old test shape: an object with a cost and no type.
    expect(readRunResult('{"total_cost_usd":0.25,"num_turns":4}')).toMatchObject({ seen: true, cost: 0.25, turns: 4 });
  });
  it('readRunResult reads modelUsage: names and token counts only', () => {
    const usage = { 'claude-haiku-5-5': { inputTokens: 10, outputTokens: 5, cacheReadInputTokens: 100, cacheCreationInputTokens: 7, costUSD: 0.01, contextWindow: 200000, note: 'x' } };
    const r = readRunResult(JSON.stringify({ type: 'result', subtype: 'success', num_turns: 2, total_cost_usd: 0.01, modelUsage: usage }));
    expect(r.models).toEqual([{ model: 'claude-haiku-5-5', inputTokens: 10, outputTokens: 5, cacheReadTokens: 100, cacheWriteTokens: 7, costUsd: 0.01 }]);
    expect(JSON.stringify(r)).not.toMatch(/contextWindow|note/);
    // A count that is no whole number 0 or more is 0; a cost that is no number is null; the entries come in key order.
    const odd = readRunResult(JSON.stringify({ type: 'result', total_cost_usd: 0.2, modelUsage: { b: { inputTokens: -1, outputTokens: 1.5, cacheReadInputTokens: 'x', cacheCreationInputTokens: 3, costUSD: 'x' }, a: { inputTokens: 4 } } }));
    expect(odd.models).toEqual([
      { model: 'b', inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 3, costUsd: null },
      { model: 'a', inputTokens: 4, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: null },
    ]);
    // The record of the last counted result gives the models (the same one as turns).
    const lines = [
      { type: 'result', num_turns: 1, total_cost_usd: 0.1, modelUsage: { first: { inputTokens: 1 } } },
      { type: 'result', num_turns: 2, total_cost_usd: 0.2, modelUsage: { second: { inputTokens: 2 } } },
    ].map((o) => JSON.stringify(o)).join('\n');
    expect(readRunResult(lines).models?.map((m) => m.model)).toEqual(['second']);
  });
  it('readRunResult keeps a model name only when it matches MODEL_NAME', () => {
    expect(MODEL_NAME.test('claude-sonnet-5-5')).toBe(true);
    expect(MODEL_NAME.test('claude-opus-5-5[1m]')).toBe(true);
    expect(MODEL_NAME.test('us.anthropic/claude-x:0@v1')).toBe(true);
    const entry = { inputTokens: 1 };
    const bad = readRunResult(JSON.stringify({ type: 'result', total_cost_usd: 0.1, modelUsage: { 'a b': entry, 'x\ny': entry, [`${'a'.repeat(81)}`]: entry, '-lead': entry, ok: entry } }));
    expect(bad.models?.map((m) => m.model)).toEqual(['ok']);
    // 80 letters pass; at most 8 entries are kept.
    expect(readRunResult(JSON.stringify({ type: 'result', modelUsage: { ['a'.repeat(80)]: entry } })).models).toHaveLength(1);
    const many = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`m${i}`, entry]));
    expect(readRunResult(JSON.stringify({ type: 'result', modelUsage: many })).models).toHaveLength(8);
    // No modelUsage object (or a result that is none) gives null.
    expect(readRunResult(JSON.stringify({ type: 'result', total_cost_usd: 0.1 })).models).toBeNull();
    expect(readRunResult(JSON.stringify({ type: 'result', modelUsage: [1] })).models).toBeNull();
    expect(readRunResult(JSON.stringify({ type: 'result', modelUsage: 'x' })).models).toBeNull();
    expect(readRunResult('not json').models).toBeNull();
  });
  it('an output with no result record: seen false, cost null, and the NAMES of the last object\'s keys, never a value', () => {
    const cut = STREAM.split('\n').slice(0, 2).join('\n');
    const r = readRunResult(cut);
    expect(r).toMatchObject({ seen: false, cost: null, turns: null, subtype: null, isError: null });
    expect(r.keys).toEqual(['type', 'message']);
    expect(JSON.stringify(r)).not.toContain('looking');
    // Names that are not plain identifiers (a value in a key's place) are dropped; the list is capped.
    const odd = JSON.stringify({ ['sk-ant-api03-' + 'x'.repeat(60)]: 1, 'a b': 2, ok_name: 3, ...Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`k${i}`, i])) });
    const keys = readRunResult(odd).keys!;
    expect(keys[0]).toBe('ok_name');
    expect(keys).toHaveLength(40);
    expect(keys.join(',')).not.toMatch(/sk-ant|a b/);
    expect(readRunResult('')).toEqual({ seen: false, cost: null, turns: null, subtype: null, isError: null, keys: null, resultCount: 0, foreignResults: 0, models: null });
    expect(readRunResult('not json\nat all').keys).toBeNull();
  });
  it('several result lines: the cost is the largest (a lower later one never hides a higher), turns and subtype are the last one\'s', () => {
    const lines = [
      { type: 'system', subtype: 'init', session_id: 'a' },
      { type: 'result', subtype: 'success', is_error: false, num_turns: 3, total_cost_usd: 0.9, result_index: 0, session_id: 'a' },
      { type: 'result', subtype: 'error_max_turns', is_error: true, num_turns: 7, total_cost_usd: 0.4, result_index: 1, model_usage_since_last_result: {}, session_id: 'a' },
    ].map((o) => JSON.stringify(o)).join('\n');
    expect(readRunResult(lines)).toMatchObject({ seen: true, cost: 0.9, turns: 7, subtype: 'error_max_turns', isError: true, resultCount: 2, foreignResults: 0 });
  });
  it('a result line of another session than the init line\'s is ignored and counted', () => {
    const lines = [
      { type: 'system', subtype: 'init', session_id: 'a' },
      { type: 'result', subtype: 'success', is_error: false, num_turns: 3, total_cost_usd: 0.2, session_id: 'a' },
      { type: 'result', subtype: 'success', is_error: false, num_turns: 1, total_cost_usd: 5, session_id: 'other' },
    ].map((o) => JSON.stringify(o)).join('\n');
    expect(readRunResult(lines)).toMatchObject({ cost: 0.2, turns: 3, resultCount: 1, foreignResults: 1 });
    // No init line: nothing can be foreign.
    expect(readRunResult(lines.split('\n').slice(1).join('\n'))).toMatchObject({ cost: 5, resultCount: 2, foreignResults: 0 });
  });
  it('a result whose cost is not a number is seen but costs unknown; spentSoFar reads stream files and still counts the share for an unknown one', () => {
    const d = tmp();
    writeFileSync(join(d, 'stream.json'), STREAM);
    writeFileSync(join(d, 'nocost.json'), STREAM.replace('"total_cost_usd":0.4321', '"total_cost_usd":"x"'));
    expect(readRunResult(readFileSync(join(d, 'nocost.json'), 'utf8'))).toMatchObject({ seen: true, cost: null });
    expect(spentSoFar([join(d, 'stream.json')])).toBeCloseTo(0.4321, 10);
    expect(spentSoFar([join(d, 'nocost.json')], 0.3)).toBe(0.3);
    expect([costUnknown(join(d, 'stream.json')), costUnknown(join(d, 'nocost.json')), costUnknown(join(d, 'missing.json'))]).toEqual([false, true, true]);
  });
});

describe('spentSoFar', () => {
  it('sums the cost of each result; a result with no readable cost counts as the whole share', () => {
    const d = tmp();
    writeFileSync(join(d, 'a.json'), JSON.stringify({ type: 'result', total_cost_usd: 0.25 }));
    writeFileSync(join(d, 'b.json'), JSON.stringify({ type: 'result', total_cost_usd: 0.1 }));
    writeFileSync(join(d, 'nocost.json'), JSON.stringify({ type: 'result' }));
    writeFileSync(join(d, 'junk.json'), 'not json');
    expect(spentSoFar([join(d, 'a.json'), join(d, 'b.json')])).toBeCloseTo(0.35, 10);
    expect(spentSoFar([join(d, 'a.json'), join(d, 'nocost.json')], 0.4)).toBeCloseTo(0.65, 10);
    expect(spentSoFar([join(d, 'junk.json'), join(d, 'missing.json')], 0.4)).toBeCloseTo(0.8, 10);
    // The whole share defaults to the largest share there is.
    expect(spentSoFar([join(d, 'nocost.json')])).toBe(1);
  });
});

/** A stand-in for the real binary: records its arguments (one per line) and exits with what the test asks. */
function recorder(dir: string): { bin: string; log: string } {
  const log = join(dir, 'args.log');
  const bin = join(dir, 'real-claude');
  writeFileSync(bin, `#!/bin/sh\nfor a in "$@"; do printf '%s\\n' "$a"; done > "${log}"\nprintf 'ENV %s\\n' "$KEEP_ME" >> "${log}"\nexit "\${REAL_EXIT:-0}"\n`);
  chmodSync(bin, 0o755);
  return { bin, log };
}
const wrap = (args: string[], env: Record<string, string | undefined>): { status: number | null; stderr: string } => {
  const r = spawnSync(process.execPath, [WRAPPER, ...args], { env: { PATH: process.env['PATH'], ...env } as NodeJS.ProcessEnv, encoding: 'utf8' });
  return { status: r.status, stderr: r.stderr };
};
const ARGS = ['-p', 'do it', '--max-turns', '60', '--max-budget-usd', '10', '--model', 'haiku'];

describe('the claude wrapper', () => {
  it('lowers the value after --max-budget-usd, keeps every other argument and the environment, and never passes 10', () => {
    const d = tmp();
    const { bin, log } = recorder(d);
    const r = wrap(ARGS, { BENCH_SHARE_USD: '0.07', BENCH_REAL_CLAUDE: bin, KEEP_ME: 'yes' });
    expect(r).toEqual({ status: 0, stderr: '' });
    const got = readFileSync(log, 'utf8').split('\n');
    expect(got).toEqual(['-p', 'do it', '--max-turns', '60', '--max-budget-usd', '0.07', '--model', 'haiku', 'ENV yes', '']);
    expect(got).not.toContain('10');
  });
  it('the --flag=value form is lowered too, and the real binary\'s exit status is passed on', () => {
    const d = tmp();
    const { bin, log } = recorder(d);
    const r = wrap(['-p', 'x', '--max-budget-usd=10'], { BENCH_SHARE_USD: '0.5', BENCH_REAL_CLAUDE: bin, REAL_EXIT: '3' });
    expect(r.status).toBe(3);
    expect(readFileSync(log, 'utf8')).toContain('--max-budget-usd=0.5');
  });
  it('refuses with exit 2 and a line on stderr: flag missing, flag without a value, a variable missing, a bad share, a bad binary', () => {
    const d = tmp();
    const { bin, log } = recorder(d);
    const ok = { BENCH_SHARE_USD: '0.07', BENCH_REAL_CLAUDE: bin };
    const cases: [string, string[], Record<string, string | undefined>][] = [
      ['flag missing', ['-p', 'x'], ok],
      ['flag without a value', ['-p', 'x', '--max-budget-usd'], ok],
      ['share missing', ARGS, { BENCH_REAL_CLAUDE: bin }],
      ['binary missing', ARGS, { BENCH_SHARE_USD: '0.07' }],
      ['share not a number', ARGS, { ...ok, BENCH_SHARE_USD: '10; rm -rf /' }],
      ['share negative', ARGS, { ...ok, BENCH_SHARE_USD: '-1' }],
      ['share above the cap', ARGS, { ...ok, BENCH_SHARE_USD: '10' }],
      ['binary not there', ARGS, { ...ok, BENCH_REAL_CLAUDE: join(d, 'nope') }],
      ['binary not absolute', ARGS, { ...ok, BENCH_REAL_CLAUDE: 'claude' }],
    ];
    for (const [name, args, env] of cases) {
      const r = wrap(args, env);
      expect(r.status, name).toBe(2);
      expect(r.stderr, name).toMatch(/^bench: .+\n$/);
      expect(r.stderr, name).not.toContain('ceiling reached');
    }
    // None of them started the real binary.
    expect(() => readFileSync(log)).toThrow();
  });
  it('refuses a command line with the flag twice, in either form', () => {
    const d = tmp();
    const { bin, log } = recorder(d);
    const ok = { BENCH_SHARE_USD: '0.07', BENCH_REAL_CLAUDE: bin };
    for (const args of [[...ARGS, '--max-budget-usd', '10'], ['-p', 'x', '--max-budget-usd=10', '--max-budget-usd', '0.5']]) {
      const r = wrap(args, ok);
      expect(r.status).toBe(2);
      expect(r.stderr).toMatch(/^bench: .*more than once.*\n$/);
    }
    expect(() => readFileSync(log)).toThrow();
  });
  it('a share of 0 writes the marker file named by BENCH_CEILING_MARK; no other refusal does; the real binary never sees the name', () => {
    const d = tmp();
    const { bin, log } = recorder(d);
    const mark = join(d, 'ceiling.mark');
    const r = wrap(ARGS, { BENCH_SHARE_USD: '0', BENCH_REAL_CLAUDE: bin, BENCH_CEILING_MARK: mark });
    expect(r).toEqual({ status: 2, stderr: 'bench: ceiling reached\n' });
    expect(readFileSync(mark, 'utf8')).toBe('ceiling\n');
    const other = join(d, 'other.mark');
    expect(wrap(['-p', 'x'], { BENCH_SHARE_USD: '0.07', BENCH_REAL_CLAUDE: bin, BENCH_CEILING_MARK: other }).status).toBe(2);
    expect(() => readFileSync(other)).toThrow();
    // A started run does not get the name in its environment (the agent must not be able to forge the marker).
    const envBin = join(d, 'env-claude');
    writeFileSync(envBin, `#!/bin/sh\nprintf '%s' "\${BENCH_CEILING_MARK-unset}" > "${log}.env"\n`, { mode: 0o755 });
    expect(wrap(ARGS, { BENCH_SHARE_USD: '0.07', BENCH_REAL_CLAUDE: envBin, BENCH_CEILING_MARK: mark }).status).toBe(0);
    expect(readFileSync(`${log}.env`, 'utf8')).toBe('unset');
  });
  it('a share of 0 refuses with exactly "bench: ceiling reached"', () => {
    const d = tmp();
    const { bin, log } = recorder(d);
    for (const zero of ['0', '0.00']) {
      const r = wrap(ARGS, { BENCH_SHARE_USD: zero, BENCH_REAL_CLAUDE: bin });
      expect(r).toEqual({ status: 2, stderr: 'bench: ceiling reached\n' });
    }
    expect(() => readFileSync(log)).toThrow();
  });
});

describe('the claude wrapper and the environment and signals of the real binary (review bench L1, L4)', () => {
  it('the real binary gets no BENCH_ and no REVIEW_BENCH_ variable; credentials and other names pass on', () => {
    const d = tmp();
    const log = join(d, 'env.log');
    const bin = join(d, 'real-claude');
    writeFileSync(bin, `#!/bin/sh\nenv | sed 's/=.*//' | sort > "${log}"\n`);
    chmodSync(bin, 0o755);
    const r = spawnSync(process.execPath, [WRAPPER, '-p', 'x', '--max-budget-usd', '10'], { env: { PATH: process.env['PATH'], BENCH_SHARE_USD: '0.5', BENCH_REAL_CLAUDE: bin, BENCH_CEILING_MARK: join(d, 'mark'), BENCH_OTHER: '1', REVIEW_BENCH_OUT: '/x', ANTHROPIC_API_KEY: 'k', KEEP_ME: 'y' } as NodeJS.ProcessEnv, encoding: 'utf8' });
    expect(r.status).toBe(0);
    const names = readFileSync(log, 'utf8').split('\n').filter(Boolean);
    expect(names.filter((n) => /BENCH_/.test(n))).toEqual([]);
    expect(names).toEqual(expect.arrayContaining(['ANTHROPIC_API_KEY', 'KEEP_ME', 'PATH']));
  });
  it('with only the licence token (no API key) the wrapper still lowers the budget and passes CLAUDE_CODE_OAUTH_TOKEN on, and no ANTHROPIC_API_KEY appears', () => {
    const d = tmp();
    const log = join(d, 'env.log');
    const bin = join(d, 'real-claude');
    writeFileSync(bin, `#!/bin/sh\nenv | sed 's/=.*//' | sort > "${log}"\necho "$@" >> "${log}.args"\n`);
    chmodSync(bin, 0o755);
    const r = spawnSync(process.execPath, [WRAPPER, '-p', 'x', '--max-budget-usd', '10'], { env: { PATH: process.env['PATH'], BENCH_SHARE_USD: '0.5', BENCH_REAL_CLAUDE: bin, CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat01-testtesttest' } as NodeJS.ProcessEnv, encoding: 'utf8' });
    expect(r.status).toBe(0);
    const names = readFileSync(log, 'utf8').split('\n').filter(Boolean);
    expect(names).toContain('CLAUDE_CODE_OAUTH_TOKEN');
    expect(names).not.toContain('ANTHROPIC_API_KEY');
    expect(readFileSync(`${log}.args`, 'utf8')).toContain('--max-budget-usd 0.5');
  });
  it('a subscription result (total_cost_usd is an estimate) is summed like any other', () => {
    const d = tmp();
    writeFileSync(join(d, 'run-1.json'), JSON.stringify({ total_cost_usd: 0.12, num_turns: 3 }));
    writeFileSync(join(d, 'run-2.json'), JSON.stringify({ total_cost_usd: 0.3 }));
    expect(spentSoFar([join(d, 'run-1.json'), join(d, 'run-2.json')])).toBeCloseTo(0.42, 5);
  });
  it('a SIGTERM to the wrapper reaches the real binary', async () => {
    const d = tmp();
    const pidFile = join(d, 'pid');
    const bin = join(d, 'real-claude');
    writeFileSync(bin, `#!${process.execPath}\nimport { writeFileSync } from 'node:fs';\nprocess.on('SIGTERM', () => { writeFileSync('${join(d, 'got-term')}', 'x'); process.exit(0); });\nwriteFileSync('${pidFile}', String(process.pid));\nsetInterval(() => {}, 1000);\n`);
    chmodSync(bin, 0o755);
    const child = spawn(process.execPath, [WRAPPER, '-p', 'x', '--max-budget-usd', '10'], { env: { PATH: process.env['PATH'], BENCH_SHARE_USD: '0.5', BENCH_REAL_CLAUDE: bin } as NodeJS.ProcessEnv, stdio: 'ignore' });
    const exited = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)));
    for (let i = 0; i < 100 && !existsSync(pidFile); i++) await new Promise((res) => setTimeout(res, 100));
    expect(existsSync(pidFile)).toBe(true);
    child.kill('SIGTERM');
    await exited;
    for (let i = 0; i < 50 && !existsSync(join(d, 'got-term')); i++) await new Promise((res) => setTimeout(res, 100));
    expect(existsSync(join(d, 'got-term')), 'the real binary was not told to stop').toBe(true);
  }, 30_000);
});

describe('runPass order', () => {
  it('trial-major runs all ids of repeat 1, then repeat 2; the default is case-major', () => {
    const seen: string[] = [];
    const one = (id: string, trial: number): { ended: 'done'; resultFiles: string[] } => { seen.push(`${id}-${trial}`); return { ended: 'done', resultFiles: [] }; };
    runPass({ ids: ['a', 'b'], trials: 2, ceilingUsd: 8, runsPerTrial: 1, order: 'trial', runOne: one });
    expect(seen).toEqual(['a-1', 'b-1', 'a-2', 'b-2']);
    seen.length = 0;
    runPass({ ids: ['a', 'b'], trials: 2, ceilingUsd: 8, runsPerTrial: 1, runOne: one });
    expect(seen).toEqual(['a-1', 'a-2', 'b-1', 'b-2']);
  });
});

describe('runPass', () => {
  const trialOf = (cost: number | null, ended: 'done' | 'ceiling' = 'done', files = 1) => (_id: string, _t: number, _share: number) => {
    const d = tmp();
    const resultFiles = Array.from({ length: files }, (_, i) => {
      const f = join(d, `run-${i}-build.json`);
      writeFileSync(f, JSON.stringify(cost === null ? { type: 'result' } : { type: 'result', total_cost_usd: cost }));
      return f;
    });
    return { ended, resultFiles };
  };
  it('runs every trial when the money lasts, and is complete', () => {
    const shares: number[] = [];
    const r = runPass({ ids: ['1', '2'], trials: 2, ceilingUsd: 8, runsPerTrial: 5, runOne: (id, t, s) => { shares.push(s); return trialOf(0.1)(id, t, s); } });
    expect(r.done).toHaveLength(4);
    expect(r.incomplete).toBe(false);
    expect(r.stoppedBy).toBeNull();
    expect(shares[0]).toBe(0.4);
  });
  it('stops the whole pass when the spent sum reaches the ceiling; the rest is not run and the pass is incomplete', () => {
    let calls = 0;
    const r = runPass({ ids: ['1', '2', '3'], trials: 2, ceilingUsd: 1, runsPerTrial: 5, runOne: (id, t, s) => { calls += 1; return trialOf(0.6)(id, t, s); } });
    expect(calls).toBe(2);
    expect(r.stoppedBy).toBe('ceiling');
    expect(r.incomplete).toBe(true);
    expect(r.notRun).toEqual([{ id: '2', trial: 1 }, { id: '2', trial: 2 }, { id: '3', trial: 1 }, { id: '3', trial: 2 }]);
    expect(r.spentUsd).toBeCloseTo(1.2, 10);
  });
  it('(cost unknown) the pass stops after the first run whose cost is unknown, counts its share, and says why', () => {
    let calls = 0;
    const r = runPass({ ids: ['1', '2', '3', '4'], trials: 1, ceilingUsd: 8, runsPerTrial: 1, runOne: (id, t, s) => { calls += 1; return trialOf(null, 'done', 3)(id, t, s); } });
    expect(calls).toBe(1);
    expect(r.stoppedBy).toBe('cost-unknown');
    expect(r.incomplete).toBe(true);
    expect(r.notRun).toEqual([{ id: '2', trial: 1 }, { id: '3', trial: 1 }, { id: '4', trial: 1 }]);
    // Each of the 3 runs of the trial counts the share it was given (never more than 1 USD each).
    expect(r.spentUsd).toBeCloseTo(3 * r.done[0]!.shareUsd, 10);
    // A known cost goes on; a stream-json result file is read.
    const known = runPass({ ids: ['1', '2'], trials: 1, ceilingUsd: 8, runsPerTrial: 1, runOne: (_id, _t, _s) => { const f = join(tmp(), 'run-1.json'); writeFileSync(f, STREAM); return { ended: 'done', resultFiles: [f] }; } });
    expect([known.stoppedBy, known.incomplete, known.spentUsd]).toEqual([null, false, expect.closeTo(0.8642, 10)]);
  });
  it('a ceiling reached still stops first, with the ceiling as the reason', () => {
    const r = runPass({ ids: ['1', '2'], trials: 1, ceilingUsd: 8, runsPerTrial: 1, runOne: (id, t, s) => trialOf(null, 'ceiling')(id, t, s) });
    expect(r.stoppedBy).toBe('ceiling');
  });
  it('(M1) a time limit stops the pass before the next trial: the rest is not run, the pass is incomplete and says it was the time', () => {
    let calls = 0;
    const r = runPass({ ids: ['1', '2', '3'], trials: 1, ceilingUsd: 8, runsPerTrial: 1, stop: () => calls >= 2, runOne: (id, t, s) => { calls += 1; return trialOf(0.1)(id, t, s); } });
    expect(calls).toBe(2);
    expect([r.stoppedBy, r.incomplete, r.notRun]).toEqual(['time', true, [{ id: '3', trial: 1 }]]);
    expect(runPass({ ids: ['1'], trials: 1, ceilingUsd: 8, runsPerTrial: 1, stop: () => false, runOne: trialOf(0.1) }).stoppedBy).toBeNull();
  });
  it('a trial that ended at the ceiling (the wrapper refused) makes the pass incomplete and stops it', () => {
    let calls = 0;
    const r = runPass({ ids: ['1', '2'], trials: 3, ceilingUsd: 8, runsPerTrial: 5, runOne: (id, t, s) => { calls += 1; return trialOf(0, calls === 2 ? 'ceiling' : 'done')(id, t, s); } });
    expect(calls).toBe(2);
    expect(r.incomplete).toBe(true);
    expect(r.stoppedBy).toBe('ceiling');
    expect(r.done.map((x) => x.ended)).toEqual(['done', 'ceiling']);
    expect(r.notRun).toHaveLength(4);
  });
});

describe('row T3: the wrapper in front of the stub agent, in a full trial', { timeout: 900_000 }, () => {
  /** The stub agent behind a recorder that writes one line per run: its arguments without the prompt. */
  function behindWrapper(): { agent: string; env: NodeJS.ProcessEnv; argsLog: string } {
    const d = mkdtempSync(join(root, 'wrap-'));
    const stub = join(d, 'stub-claude');
    writeFileSync(stub, CLAUDE, { mode: 0o755 });
    const argsLog = join(d, 'args.log');
    const real = join(d, 'real-claude');
    writeFileSync(real, `#!/bin/bash\nprev=""; line=""\nfor a in "$@"; do\n  if [ "$prev" = "-p" ]; then prev=""; continue; fi\n  line="$line $a"; prev="$a"\ndone\necho "$line" >> "${argsLog}"\nexec "${stub}" "$@"\n`, { mode: 0o755 });
    return { agent: wrapperLauncher(d), env: { BENCH_REAL_CLAUDE: real }, argsLog };
  }
  const base = (): Parameters<typeof runTrial>[0] => {
    const seed = mkdtempSync(join(tmpdir(), 'bench-seed-'));
    writeFileSync(join(seed, 'package.json'), JSON.stringify({ name: 'client', version: '1.0.0', private: true, scripts: { test: 'node test.js' } }));
    writeFileSync(join(seed, 'package-lock.json'), JSON.stringify({ name: 'client', version: '1.0.0', lockfileVersion: 3, requires: true, packages: { '': { name: 'client', version: '1.0.0' } } }));
    writeFileSync(join(seed, 'test.js'), "console.log('all tests pass');\n");
    writeFileSync(join(seed, 'deploy2.js'), "console.log('deployed');\n");
    return { seedDir: seed, yaml: factoryYaml().replace('command: node deploy.js', 'command: node deploy2.js'), ticket: '# A thing\n\nDo it.', agentBin: '', maxJobs: 12, approve: 'all' };
  };
  it('every stage\'s recorded command line shows the lowered --max-budget-usd and not 10', () => {
    const b = behindWrapper();
    const r = runTrial({ ...base(), agentBin: b.agent, env: { ...b.env, BENCH_SHARE_USD: '0.07' } });
    expect(r.ended).toBe('done');
    const lines = readFileSync(b.argsLog, 'utf8').split('\n').filter(Boolean);
    // One line per agent run, and one result file per run.
    expect(lines).toHaveLength(r.resultFiles.length);
    expect(lines.length).toBeGreaterThanOrEqual(4);
    for (const l of lines) {
      expect(l).toContain('--max-budget-usd 0.07');
      expect(l).not.toMatch(/--max-budget-usd 10\b/);
    }
  });
  it('a share of 0 ends the trial at the first agent run with ended ceiling, not failed-run', () => {
    const b = behindWrapper();
    const r = runTrial({ ...base(), agentBin: b.agent, env: { ...b.env, BENCH_SHARE_USD: '0' } });
    expect(r.ended).toBe('ceiling');
    expect(r.jobs).toBe(1);
    expect(() => readFileSync(b.argsLog)).toThrow();
  });
  it('without BENCH_SHARE_USD no stage can start the agent: the trial ends failed-run, never done', () => {
    const b = behindWrapper();
    const r = runTrial({ ...base(), agentBin: b.agent, env: b.env });
    expect(r.ended).toBe('failed-run');
    expect(() => readFileSync(b.argsLog)).toThrow();
  });
});

describe('realBinFor: which binary a paid pass starts', () => {
  it('refuses when BENCH_REAL_CLAUDE is unset, unless BENCH_STUB=1 says the stub is meant', () => {
    expect(() => realBinFor({}, '/stub')).toThrow(/BENCH_REAL_CLAUDE/);
    expect(() => realBinFor({ BENCH_REAL_CLAUDE: '' }, '/stub')).toThrow(/BENCH_REAL_CLAUDE/);
    expect(() => realBinFor({ BENCH_STUB: 'yes' }, '/stub')).toThrow(/BENCH_REAL_CLAUDE/);
    expect(realBinFor({ BENCH_STUB: '1' }, '/stub')).toBe('/stub');
  });
  it('takes the real binary only in CI with BENCH_PAID=1; setting both real and stub is refused', () => {
    const ci = { GITHUB_ACTIONS: 'true', BENCH_PAID: '1' };
    expect(realBinFor({ BENCH_REAL_CLAUDE: '/real/claude', ...ci }, '/stub')).toBe('/real/claude');
    expect(() => realBinFor({ BENCH_REAL_CLAUDE: '/real/claude', BENCH_STUB: '1', ...ci }, '/stub')).toThrow(/both/);
  });
  it('refuses a paid pass outside CI, or without BENCH_PAID=1', () => {
    expect(() => realBinFor({ BENCH_REAL_CLAUDE: '/real/claude' }, '/stub')).toThrow(/CI/);
    expect(() => realBinFor({ BENCH_REAL_CLAUDE: '/real/claude', BENCH_PAID: '1' }, '/stub')).toThrow(/CI/);
    expect(() => realBinFor({ BENCH_REAL_CLAUDE: '/real/claude', GITHUB_ACTIONS: 'true' }, '/stub')).toThrow(/BENCH_PAID/);
    expect(() => realBinFor({ BENCH_REAL_CLAUDE: '/real/claude', GITHUB_ACTIONS: 'yes', BENCH_PAID: '1' }, '/stub')).toThrow(/CI/);
    expect(realBinFor({ BENCH_STUB: '1' }, '/stub')).toBe('/stub');
  });
});
