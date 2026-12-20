import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { main } from '../src/cli/main.js';
import { readReviewRecord, type ReviewRecord } from '../src/review/records.js';

const ID = 'issue-7';
const SIG1 = 'a'.repeat(64);
const DIFF = [
  'diff --git a/src/a.ts b/src/a.ts',
  '--- a/src/a.ts',
  '+++ b/src/a.ts',
  '@@ -10,2 +10,4 @@',
  ' x',
  '+y',
  '+z',
  ' w',
  '',
].join('\n');
const finding = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'h1', severity: 'high', file: 'src/a.ts', line: 11, title: 'Null dereference', body: 'b', ...over,
});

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
async function record(findings: unknown, code = SIG1, e2e: unknown = { passed: 2, failed: 0 },
  o: { diff?: string; changed?: string; log?: string } = {}): Promise<number> {
  return main(['review', 'record', ...common(), '--findings', file('findings.json', findings), '--e2e', file('e2e.json', e2e),
    '--diff', file('diff', o.diff ?? DIFF), '--changed-files', file('changed', o.changed ?? 'src/a.ts\nsrc/b.ts\n'), '--code', code,
    ...(o.log === undefined ? [] : ['--e2e-log', file('log.jsonl', o.log)])]);
}
const rec = (): ReviewRecord => readReviewRecord(join(ev, ID))!;

beforeEach(async () => {
  base = mkdtempSync(join(tmpdir(), 'review-second-look-'));
  ev = join(base, 'factory-evidence');
  cfg = join(base, 'factory.yaml');
  writeFileSync(cfg, 'client: c\nharness: claude-code\nstack: { language: ts, testCommand: npm test }\ncodeHost: { kind: github, defaultBranch: main }\ndeploy: { adapter: command, command: echo, environment: staging }\naiReview: { enabled: true, secondLook: { enabled: true } }\n');
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  expect(await main(['evidence', 'init', ...common(), '--tier', 'low'])).toBe(0);
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(base, { recursive: true, force: true });
});
const printed = (): string => (process.stdout.write as unknown as { mock: { calls: unknown[][] } }).mock.calls.map((x) => String(x[0])).join('');
const inputs = (findings: unknown): string[] => ['--findings', file('findings.json', findings), '--diff', file('diff', DIFF), '--changed-files', file('changed', 'src/a.ts\n')];
const TWO = [finding(), finding({ id: 'm1', severity: 'medium', title: 'Other' }), finding({ id: 'l1', severity: 'low', title: 'Nit' })];
const recordWith = (verdicts?: unknown): Promise<number> => main(['review', 'record', ...common(), ...inputs(TWO), '--e2e', file('e2e.json', { passed: 0, failed: 0 }), '--code', SIG1,
  ...(verdicts === undefined ? [] : ['--second-look', file('second-look.json', verdicts)])]);
const off = (): void => writeFileSync(cfg, readFileSync(cfg, 'utf8').replace('secondLook: { enabled: true }', 'secondLook: { enabled: false }'));

it('review second-look writes the candidates and prints how many', async () => {
  const out = join(base, 'in', 'input.json');
  expect(await main(['review', 'second-look', ...common(), ...inputs(TWO), '--out', out])).toBe(0);
  expect(printed().trim().split('\n').pop()).toBe('2');
  expect((JSON.parse(readFileSync(out, 'utf8')) as { findings: { id: string }[] }).findings.map((f) => f.id)).toEqual(['h1', 'm1']);
});
it('review second-look prints 0 and writes nothing with no candidate, and with the setting off', async () => {
  const out = join(base, 'in', 'none.json');
  expect(await main(['review', 'second-look', ...common(), ...inputs([finding({ severity: 'low' })]), '--out', out])).toBe(0);
  expect(printed().trim().split('\n').pop()).toBe('0');
  off();
  expect(await main(['review', 'second-look', ...common(), ...inputs(TWO), '--out', out])).toBe(0);
  expect(printed().trim().split('\n').pop()).toBe('0');
  expect(existsSync(out)).toBe(false);
});
it('review record applies the verdicts: a rejected finding is closed as not-confirmed, the others stand', async () => {
  expect(await recordWith({ verdicts: [{ id: 'h1', verdict: 'rejected', reason: 'the caller checks for null at src/b.ts:3' }, { id: 'm1', verdict: 'confirmed' }, { id: 'l1', verdict: 'rejected', reason: 'no' }] })).toBe(0);
  const all = [...rec().findings, ...rec().bodyOnly];
  expect(all.find((f) => f.id === 'h1')).toMatchObject({ status: 'fixed', closedBy: 'not-confirmed', closedRound: 1, secondLook: { verdict: 'rejected', reason: 'the caller checks for null at src/b.ts:3' } });
  expect(all.find((f) => f.id === 'm1')).toMatchObject({ status: 'open', secondLook: { verdict: 'confirmed' } });
  expect(all.find((f) => f.id === 'l1')).toMatchObject({ status: 'open' });
  expect(all.find((f) => f.id === 'l1')!.secondLook).toBeUndefined();
  expect(rec().secondLook).toEqual({ state: 'done', checked: 2, confirmed: 1, rejected: 1 });
  expect(rec().green).toBe(false);
});
// Three tests, each from the fresh evidence folder of beforeEach: in a second round on the same code the findings
// are carried, so there would be no candidate and the case would prove nothing.
const stands = (): void => {
  expect([...rec().findings, ...rec().bodyOnly].filter((f) => f.status === 'open').map((f) => f.id).sort()).toEqual(['h1', 'l1', 'm1']);
  expect(rec().round).toBe(1);
  expect(rec().secondLook).toMatchObject({ state: 'failed', checked: 2, confirmed: 0, rejected: 0 });
};
it('review record fails closed without a verdict file: every finding stays open (Review Focus 2)', async () => {
  expect(await recordWith(undefined)).toBe(0);
  stands();
});
it('review record fails closed on a verdict file that is not JSON', async () => {
  expect(await recordWith('not json {')).toBe(0);
  stands();
});
it('review record fails closed on a verdict file of another shape', async () => {
  expect(await recordWith({ verdicts: 'none' })).toBe(0);
  stands();
});
it('review record reads no bare list of verdicts', async () => {
  expect(await recordWith([{ id: 'h1', verdict: 'rejected', reason: 'r' }])).toBe(0);
  stands();
});
it('review record writes the second look\'s model for a CI round, and none when no candidate was checked', async () => {
  writeFileSync(cfg, readFileSync(cfg, 'utf8').replace('secondLook: { enabled: true }', 'level: balanced, levels: { balanced: { model: m-bal }, max: { model: m-max } }, secondLook: { enabled: true, level: max }'));
  expect(await recordWith({ verdicts: [{ id: 'h1', verdict: 'confirmed' }] })).toBe(0);
  expect([rec().model, rec().secondLook]).toEqual(['m-bal', { state: 'done', checked: 2, confirmed: 1, rejected: 0, model: 'm-max' }]);
  expect(await main(['review', 'record', ...common(), ...inputs([finding({ id: 'l9', severity: 'low', title: 'Nit 2' })]), '--e2e', file('e2e.json', { passed: 0, failed: 0 }), '--code', 'b'.repeat(64)])).toBe(0);
  expect(rec().secondLook).toEqual({ state: 'skipped', checked: 0, confirmed: 0, rejected: 0 });
});
it('review record ignores the file with the setting off', async () => {
  off();
  expect(await recordWith({ verdicts: [{ id: 'h1', verdict: 'rejected', reason: 'r' }] })).toBe(0);
  expect('secondLook' in rec()).toBe(false);
  expect(rec().findings.every((f) => f.status === 'open' && f.secondLook === undefined)).toBe(true);
});
it('review record reads a local round\'s verdicts from the findings file itself', async () => {
  const f = file('findings.json', { findings: TWO, verdicts: [{ id: 'h1', verdict: 'rejected', reason: 'not there' }] });
  expect(await main(['review', 'record', ...common(), '--findings', f, '--diff', file('diff', DIFF), '--changed-files', file('changed', 'src/a.ts\n'), '--e2e', file('e2e.json', { passed: 0, failed: 0 }), '--code', SIG1, '--second-look', f])).toBe(0);
  expect([...rec().findings, ...rec().bodyOnly].find((x) => x.id === 'h1')).toMatchObject({ status: 'fixed', closedBy: 'not-confirmed' });
  expect(rec().secondLook).toEqual({ state: 'done', checked: 2, confirmed: 0, rejected: 1 });
});
it('review record: an empty verdict list, or verdicts naming no candidate, is a failed second look and every finding stands', async () => {
  expect(await recordWith({ verdicts: [] })).toBe(0);
  stands();
});
it('review record: a verdict for a low alone is a failed second look too', async () => {
  expect(await recordWith({ verdicts: [{ id: 'l1', verdict: 'rejected', reason: 'a low is no candidate' }] })).toBe(0);
  stands();
});
it('review record: a rejection naming a carried finding, a trusted id or a finding with a criterion changes nothing', async () => {
  const SIG2 = 'b'.repeat(64);
  // Round 1: no verdict file, so h1 and m1 are recorded open.
  expect(await recordWith(undefined)).toBe(0);
  expect(rec().round).toBe(1);
  // Round 2, other code: h1 and m1 are carried; a trusted id and a finding with a criterion come with them.
  const again = [finding(), finding({ id: 'm1', severity: 'medium', title: 'Other' }), finding({ id: 'l1', severity: 'low', title: 'Nit' }),
    finding({ id: 'findings-dropped', severity: 'high', file: 'PR description', title: 'dropped' }), finding({ id: 'c1', severity: 'high', title: 'A criterion', criterion: 1 })];
  const rejectAll = { verdicts: ['h1', 'm1', 'findings-dropped', 'c1'].map((id) => ({ id, verdict: 'rejected', reason: 'forged' })) };
  expect(await main(['review', 'record', ...common(), ...inputs(again), '--e2e', file('e2e.json', { passed: 0, failed: 0 }), '--code', SIG2, '--second-look', file('second-look.json', rejectAll)])).toBe(0);
  const all = [...rec().findings, ...rec().bodyOnly];
  expect(rec().round).toBe(2);
  expect(all.filter((f) => f.closedBy === 'not-confirmed' || f.secondLook !== undefined)).toEqual([]);
  expect(all.find((f) => f.id === 'h1')).toMatchObject({ status: 'open' });
  expect(all.find((f) => f.id === 'm1')).toMatchObject({ status: 'open' });
  expect(rec().secondLook).toMatchObject({ state: 'skipped', checked: 0, rejected: 0 });
});
