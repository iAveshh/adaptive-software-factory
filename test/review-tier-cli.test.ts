import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { main } from '../src/cli/main.js';
import { readReviewRecord, type ReviewRecord } from '../src/review/records.js';

const ID = 'issue-7';
const SIG1 = 'a'.repeat(64);
const DIFF = ['diff --git a/src/a.ts b/src/a.ts', '--- a/src/a.ts', '+++ b/src/a.ts', '@@ -10,2 +10,4 @@', ' x', '+y', '+z', ' w', ''].join('\n');
const CFG = (by: string): string =>
  'client: c\nagents: [{ harness: claude-code, auth: anthropic-key, model: m-agent }]\nstack: { language: ts, testCommand: npm test }\ncodeHost: { kind: github, defaultBranch: main }\n' +
  `deploy: { adapter: command, command: echo, environment: staging }\naiReview: { enabled: true, level: balanced, ${by}levels: { low: { model: m-low }, max: { model: m-max } } }\n`;
const BY = 'levelByTier: { low: low, high: max }, ';

let base: string;
let ev: string;
let cfg: string;
let n = 0;

function file(name: string, content: unknown): string {
  const p = join(base, 'in', `${n++}-${name}`);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, typeof content === 'string' ? content : JSON.stringify(content));
  return p;
}
const common = (): string[] => ['--change', ID, '--evidence-dir', ev, '--config', cfg];
async function record(findings: unknown, code: string, e2e: unknown, o: { flags?: string[] } = {}): Promise<number> {
  return main(['review', 'record', ...common(), '--findings', file('findings.json', findings), '--e2e', file('e2e.json', e2e),
    '--diff', file('diff', DIFF), '--changed-files', file('changed', 'src/a.ts\nsrc/b.ts\n'), '--code', code,
    '--reviewer-changed-files', 'no', '--app-started', 'yes', ...(o.flags ?? [])]);
}
const rec = (): ReviewRecord => readReviewRecord(join(ev, ID))!;

beforeEach(async () => {
  base = mkdtempSync(join(tmpdir(), 'review-tier-'));
  ev = join(base, 'factory-evidence');
  cfg = join(base, 'factory.yaml');
  writeFileSync(cfg, CFG(BY));
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  expect(await main(['evidence', 'init', ...common(), '--tier', 'low'])).toBe(0);
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(base, { recursive: true, force: true });
});

describe('levelByTier on the trusted commands (C3)', () => {
  it('review record writes the level and model of the tier', async () => {
    await record([], SIG1, { passed: 0, failed: 0 }, { flags: ['--tier', 'high'] });
    expect([rec().level, rec().depth, rec().model]).toEqual(['max', 'thorough', 'm-max']);
    await record([], SIG1, { passed: 0, failed: 0 }, { flags: ['--tier', 'low'] });
    expect([rec().level, rec().depth, rec().model]).toEqual(['low', 'balanced', 'm-low']);
    await record([], SIG1, { passed: 0, failed: 0 });
    expect(rec().level).toBe('balanced');
  });
  it('review record names the second look\'s model by the tier of the change, not by the default level', async () => {
    writeFileSync(cfg, 'client: c\nagents: [{ harness: claude-code, auth: anthropic-key, model: m-agent }]\nstack: { language: ts, testCommand: npm test }\ncodeHost: { kind: github, defaultBranch: main }\n' +
      'deploy: { adapter: command, command: echo, environment: staging }\naiReview: { enabled: true, level: balanced, levelByTier: { high: max }, levels: { max: { model: m-max }, balanced: { model: m-bal } }, secondLook: { enabled: true } }\n');
    const finding = { findings: [{ id: 'f1', severity: 'medium', file: 'src/a.ts', line: 11, title: 'A problem', body: 'It breaks.', status: 'open' }], criteria: [] };
    const verdicts = file('verdicts.json', { verdicts: [{ id: 'f1', verdict: 'confirmed' }] });
    await record(finding, SIG1, { passed: 0, failed: 0 }, { flags: ['--tier', 'high', '--second-look', verdicts] });
    expect(rec().secondLook).toMatchObject({ state: 'done', checked: 1, confirmed: 1 });
    expect([rec().model, rec().secondLook?.model]).toEqual(['m-max', 'm-max']);
    // A tier with no entry in levelByTier: the level of the review, balanced.
    const again = { ...finding, findings: [{ ...finding.findings[0]!, id: 'f2' }] };
    await record(again, 'b'.repeat(64), { passed: 0, failed: 0 }, { flags: ['--tier', 'low', '--second-look', file('verdicts2.json', { verdicts: [{ id: 'f2', verdict: 'confirmed' }] })] });
    expect([rec().model, rec().secondLook?.model]).toEqual(['m-bal', 'm-bal']);
  });
  it('review facts names the max level only for the tier that gets it', async () => {
    const out = async (flags: string[]): Promise<string> => { const w = vi.mocked(process.stdout.write); w.mockClear(); await main(['review', 'facts', ...common(), '--app-started', 'yes', ...flags]); return w.mock.calls.map((c) => String(c[0])).join(''); };
    expect(await out(['--tier', 'high'])).toContain('Review level: max.');
    expect(await out(['--tier', 'low'])).not.toContain('Review level: max.');
    expect(await out([])).not.toContain('Review level: max.');
  });
  it('harness-args takes the tier for both stages and refuses another word', async () => {
    const args = async (flags: string[]): Promise<string[]> => { const w = vi.mocked(process.stdout.write); w.mockClear(); expect(await main(['harness-args', '--harness', 'claude-code', '--config', cfg, ...flags])).toBe(0); return (JSON.parse(w.mock.calls.map((c) => String(c[0])).join('')) as { args: string[] }).args; };
    const modelOf = (a: string[]): string => a[a.indexOf('--model') + 1]!;
    expect(modelOf(await args(['--stage', 'ai-review', '--tier', 'high']))).toBe('m-max');
    expect(modelOf(await args(['--stage', 'second-look', '--tier', 'low']))).toBe('m-low');
    for (const cmd of [['harness-args', '--stage', 'ai-review', '--harness', 'claude-code', '--config', cfg, '--tier', 'urgent'], ['review', 'facts', ...common(), '--app-started', 'yes', '--tier', 'HIGH']]) expect(await main(cmd), cmd.join(' ')).not.toBe(0);
  });
  it('without levelByTier a tier changes nothing', async () => {
    writeFileSync(cfg, CFG(''));
    await record([], SIG1, { passed: 0, failed: 0 }, { flags: ['--tier', 'high'] });
    expect(rec().level).toBe('balanced');
  });
});
