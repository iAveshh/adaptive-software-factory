import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const CLI = resolve('src/cli.ts');
const FIXTURE = resolve('test/fixtures/factory.valid.yaml');
const OK_RUN = 'ok-run.json';
const ERR_RUN = 'err-run.json';
let dir: string;

function run(args: string[], input = '') {
  const r = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), CLI, ...args], {
    cwd: dir, encoding: 'utf8', input, env: { ...process.env },
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
}
const git = (...a: string[]) => {
  const r = spawnSync('git', a, { cwd: dir, encoding: 'utf8' });
  expect(r.status, r.stderr).toBe(0);
  return r.stdout.trim();
};
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'factory-facts-'));
  copyFileSync(FIXTURE, join(dir, 'factory.yaml'));
  copyFileSync(resolve('test/fixtures/claude-run.json'), join(dir, OK_RUN));
  copyFileSync(resolve('test/fixtures/claude-run-real-error.json'), join(dir, ERR_RUN));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const ev = (id: string, f: string) => join(dir, 'factory-evidence', id, f);
const init = (id: string, tier = 'low') => expect(run(['evidence', 'init', '--change', id, '--tier', tier]).code).toBe(0);
const wr = (id: string, name: string, input = 'content') => expect(run(['evidence', 'write', '--change', id, '--name', name], input).code).toBe(0);
const facts = (id: string) => {
  const r = run(['facts', '--change', id]);
  expect(r.code, r.err).toBe(0);
  expect(r.out.trim().split('\n').length).toBe(1);
  return JSON.parse(r.out) as Record<string, unknown>;
};

describe('facts', () => {
  it('fresh folder: all false, no timestamps', () => {
    init('a');
    expect(facts('a')).toEqual({ specDrafted: false, planDrafted: false, built: false, verified: false, deployed: false });
  });
  it('reflects spec/plan/test-output written through the CLI', () => {
    init('b');
    wr('b', 'spec.md'); wr('b', 'plan.md'); wr('b', 'test-output.txt');
    const f = facts('b');
    expect(f).toMatchObject({ specDrafted: true, planDrafted: true, built: true, verified: false, deployed: false });
    expect(f['specUpdatedAt']).toBe(new Date(statSync(ev('b', 'spec.md')).mtimeMs).toISOString());
    expect(typeof f['planUpdatedAt']).toBe('string');
  });
  it('blank spec is not drafted', () => {
    init('c');
    wr('c', 'spec.md', '  \n');
    expect(facts('c')['specDrafted']).toBe(false);
  });
  it('uses the committer date for committed files and flips approvals stale when changed after', () => {
    git('init', '-q'); git('config', 'user.email', 't@t'); git('config', 'user.name', 't');
    init('d'); wr('d', 'spec.md', 'v1');
    git('add', '.'); git('commit', '-q', '-m', 'spec', '--date=2020-01-01T00:00:00Z');
    const f1 = facts('d');
    expect(f1['specUpdatedAt']).toBe(git('log', '-1', '--format=%cI', '--', 'factory-evidence/d/spec.md'));
    const approval = JSON.stringify([{ gate: 'spec', actor: 'alice', at: new Date(Date.parse(f1['specUpdatedAt'] as string) + 60_000).toISOString() }]);
    const ns = (f: unknown, ap: string) => run(['next-stage', '--tier', 'low', '--facts', JSON.stringify(f), '--approvals', ap]);
    expect(ns(f1, approval).out.trim()).not.toBe('await-spec-approval');
    // edit and recommit later than the approval
    const later = new Date(Date.now() + 3600_000).toISOString();
    wr('d', 'spec.md', 'v2');
    spawnSync('git', ['add', '.'], { cwd: dir });
    const c = spawnSync('git', ['commit', '-q', '-m', 'spec2'], { cwd: dir, env: { ...process.env, GIT_COMMITTER_DATE: later, GIT_AUTHOR_DATE: later } });
    expect(c.status).toBe(0);
    const f2 = facts('d');
    expect(f2['specUpdatedAt']).toBe(git('log', '-1', '--format=%cI', '--', 'factory-evidence/d/spec.md'));
    expect(Date.parse(f2['specUpdatedAt'] as string)).toBeGreaterThan(Date.parse(JSON.parse(approval)[0].at));
    expect(ns(f2, approval).out.trim()).toBe('await-spec-approval');
  });
  it('uses mtime for an uncommitted file inside a git repo', () => {
    git('init', '-q'); git('config', 'user.email', 't@t'); git('config', 'user.name', 't');
    init('e'); wr('e', 'plan.md');
    expect(facts('e')['planUpdatedAt']).toBe(new Date(statSync(ev('e', 'plan.md')).mtimeMs).toISOString());
  });
  it('verified only when evidence is complete', () => {
    init('v');
    wr('v', 'spec.md'); wr('v', 'plan.md'); wr('v', 'test-output.txt'); wr('v', 'review.md');
    wr('v', 'cost.json', '{"costUsd":1}');
    expect(facts('v')['verified']).toBe(false);
    expect(run(['checkpoint', 'record', '--change', 'v', '--id', 'pre-design', '--source', 'reviewer-subagent', '--summary', 's']).code).toBe(0);
    expect(run(['checkpoint', 'record', '--change', 'v', '--id', 'pre-done', '--source', 'reviewer-subagent', '--summary', 's']).code).toBe(0);
    expect(facts('v')['verified']).toBe(true);
  });
  it('deployed from deploy.json success', () => {
    init('p');
    writeFileSync(ev('p', 'deploy.json'), '{"success":false}');
    expect(facts('p')['deployed']).toBe(false);
    writeFileSync(ev('p', 'deploy.json'), '{"success":true}');
    expect(facts('p')['deployed']).toBe(true);
    writeFileSync(ev('p', 'deploy.json'), 'garbage');
    expect(facts('p')['deployed']).toBe(false);
  });
  it('exit 1 meta.json (unreadable) without meta; 2 without --change', () => {
    const r = run(['facts', '--change', 'nope']);
    expect(r.code).toBe(1);
    expect(r.err).toContain('meta.json (unreadable)');
    expect(run(['facts']).code).toBe(2);
  });
});

describe('cost record', () => {
  const rec = (id: string, from: string) => run(['cost', 'record', '--change', id, '--from', from]);
  const cost = (id: string) => JSON.parse(readFileSync(ev(id, 'cost.json'), 'utf8')) as { costUsd: number };
  it('accepts claude-run.json and sums two runs', () => {
    init('c1');
    const one = rec('c1', OK_RUN);
    expect(one.code, one.err).toBe(0);
    const first = cost('c1').costUsd;
    expect(first).toBeGreaterThan(0);
    expect(rec('c1', OK_RUN).code).toBe(0);
    expect(cost('c1').costUsd).toBeCloseTo(first * 2, 10);
  });
  it('rejects an is_error result and writes nothing', () => {
    init('c2');
    const r = rec('c2', ERR_RUN);
    expect(r.code).toBe(1);
    expect(r.err.length).toBeGreaterThan(0);
    expect(existsSync(ev('c2', 'cost.json'))).toBe(false);
  });
  it('rejects costUsd null', () => {
    init('c3');
    writeFileSync(join(dir, 'nocost.json'), JSON.stringify({ type: 'result', is_error: false, result: 'x' }));
    const r = rec('c3', 'nocost.json');
    expect(r.code).toBe(1);
    expect(existsSync(ev('c3', 'cost.json'))).toBe(false);
  });
  it('rejects --from outside roots', () => {
    init('c4');
    expect(rec('c4', '/etc/passwd').code).toBe(1);
    expect(existsSync(ev('c4', 'cost.json'))).toBe(false);
  });
  it('refuses an uninitialised change', () => {
    const r = rec('zzz', OK_RUN);
    expect(r.code).toBe(1);
    expect(r.err).toContain('change not initialised');
  });
  it('copilot harness: exit 1 with not-implemented, no stack trace', () => {
    init('c5');
    writeFileSync(join(dir, 'factory.yaml'), readFileSync(FIXTURE, 'utf8').replace('harness: claude-code', 'harness: copilot'));
    const r = rec('c5', OK_RUN);
    expect(r.code).toBe(1);
    expect(r.err).toContain('adapter not implemented');
    expect(r.err).not.toMatch(/\n\s+at /);
  });
  it('requires --from', () => {
    init('c6');
    expect(run(['cost', 'record', '--change', 'c6']).code).toBe(2);
  });
});
