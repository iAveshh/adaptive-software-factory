import { describe, expect, it } from 'vitest';
import type { RunCost } from '../src/evidence/cost.js';
import { shortCount, spendLine, spendTable, summarize } from '../src/evidence/spend.js';

const tokens = { input: 1200, cacheWrite: 40_000, cacheRead: 210_500, output: 6100 };
const run = (stage: string, costUsd: number | null, more: Partial<RunCost> = {}): RunCost => ({ stage, model: null, costUsd, tokens, billing: 'api', ...more });
const spend = (runs: RunCost[], costUsd = runs.reduce((a, r) => a + (r.costUsd ?? 0), 0)) => summarize({ costUsd, runs });

describe('shortCount', () => {
  it.each([[0, '0'], [950, '950'], [1000, '1.0k'], [41_200, '41.2k'], [999_949, '999.9k'], [999_999, '1.0M'], [1_234_000, '1.2M'], [2_500_000_000, '2.5B']])('%d is %s', (n, t) => {
    expect(shortCount(n)).toBe(t);
  });
});

describe('spend line', () => {
  it('says what an API key was billed', () => {
    expect(spendLine(spend([run('draft-spec', 0.3), run('build', 1.1)]))).toBe('Spend: about $1.40 by API key; 515.6k tokens in 2 agent runs');
  });
  it('never calls licence use a charge', () => {
    expect(spendLine(spend([run('build', 1.4, { billing: 'licence' })]))).toBe('Spend: worth about $1.40 at API prices, on a Claude licence (not an API charge); 257.8k tokens in 1 agent run');
  });
  it('splits a change billed both ways, and names billing that was not recorded', () => {
    expect(spendLine(spend([run('build', 0.8), run('verify', 0.6, { billing: 'licence' })]))).toMatch(/^Spend: about \$0\.80 by API key, plus use of a Claude licence worth about \$0\.60 at API prices; /);
    expect(spendLine(summarize({ costUsd: 1.4 }))).toBe('Spend: about $1.40 at API prices (billing not recorded)');
    expect(spendLine(spend([run('build', 1.4, { billing: undefined })]))).toMatch(/^Spend: about \$1\.40 at API prices \(billing not recorded\); /);
  });
  it('says "at least" and how many runs gave no figure', () => {
    expect(spendLine(spend([run('build', 1.4), run('build', null, { tokens: undefined, failed: true })]))).toBe('Spend: at least $1.40 by API key; at least 257.8k tokens in 2 agent runs; 1 run gave no figure');
  });
  it('nothing reported (Copilot)', () => {
    const none = (): RunCost => ({ stage: 'build', model: null, costUsd: null });
    const s = summarize({ costUsd: 0, reported: false, runs: [none(), none(), none()] });
    expect(spendLine(s)).toBe('Spend: not reported by the agent (3 runs)');
    expect(spendTable(s)).toBe('');
  });
});

describe('spend table', () => {
  it('has one row per agent in stage order, a total, and marks what is unknown', () => {
    const s = spend([run('build', 1), run('draft-spec', 0.3), run('build', null, { tokens: undefined, failed: true }), run('deploy', 0.1), run('something', 0.1)]);
    expect(spendTable(s).split('\n')).toEqual([
      '| Agent | Runs | New input | Cached input | Output | At API prices |',
      '|---|---:|---:|---:|---:|---:|',
      '| Spec | 1 | 41.2k | 210.5k | 6.1k | $0.30 |',
      '| Build | 2 (1 failed) | 41.2k+ | 210.5k+ | 6.1k+ | $1.00+ |',
      '| Deploy check | 1 | 41.2k | 210.5k | 6.1k | $0.10 |',
      '| Other | 1 | 41.2k | 210.5k | 6.1k | $0.10 |',
      '| **Total** | 5 | 164.8k+ | 842.0k+ | 24.4k+ | **$1.50+** |',
    ]);
  });
  it('shows the part of the total no run explains as earlier runs', () => {
    const s = summarize({ costUsd: 3, runs: [run('build', 1)] });
    expect(spendTable(s)).toContain('| Earlier runs | — | — | — | — | $2.00 |');
    expect(spendTable(s)).toContain('| **Total** | 1 | 41.2k+ | 210.5k+ | 6.1k+ | **$3.00** |');
    expect(spendLine(s)).toBe('Spend: about $1.00 by API key, plus about $2.00 at API prices (billing not recorded); at least 257.8k tokens in 1 agent run');
  });
  it('a token sum past the safe numbers is unknown, and no text of cost.json comes out', () => {
    const huge = { input: Number.MAX_SAFE_INTEGER, cacheWrite: 0, cacheRead: 0, output: 0 };
    const s = spend([run('<img src=x>', 1, { model: '@everyone', tokens: huge }), run('@team #1', 1, { tokens: huge })]);
    const text = `${spendLine(s)}\n${spendTable(s)}`;
    expect(text).not.toMatch(/img|everyone|@team/);
    expect(text).toContain('| Other | 2 | 9007199.3B+ |');
  });
});
