import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GOOD_PR, GOOD_SPEC, jiraSpec } from './helpers/docs.js';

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
const gitInit = () => { git('init', '-q'); git('config', 'user.email', 't@t'); git('config', 'user.name', 't'); };
const init = (id: string, tier = 'low') => expect(run(['evidence', 'init', '--change', id, '--tier', tier]).code).toBe(0);
const wr = (id: string, name: string, input = 'content') => expect(run(['evidence', 'write', '--change', id, '--name', name], input).code).toBe(0);
const facts = (id: string) => {
  const r = run(['facts', '--change', id]);
  expect(r.code, r.err).toBe(0);
  expect(r.out.trim().split('\n').length).toBe(1);
  return JSON.parse(r.out) as Record<string, unknown>;
};

describe('documentation standard', () => {
  const meta = (id: string) => JSON.parse(readFileSync(ev(id, 'meta.json'), 'utf8')) as Record<string, unknown>;
  it('evidence init marks new changes docStandard 1', () => {
    init('m');
    expect(meta('m')['docStandard']).toBe(1);
  });
  it('evidence write refuses a malformed spec.md and names the problems', () => {
    init('w');
    const r = run(['evidence', 'write', '--change', 'w', '--name', 'spec.md'], '# Spec\n\n## Problem\nx\n');
    expect(r.code).toBe(1);
    expect(r.err).toContain('missing section: Design');
    expect(existsSync(ev('w', 'spec.md'))).toBe(false);
    const p = run(['evidence', 'write', '--change', 'w', '--name', 'pr.md'], '# PR\n');
    expect(p.code).toBe(1);
    expect(p.err).toContain('missing section: Why');
    wr('w', 'spec.md', GOOD_SPEC);
    wr('w', 'pr.md', GOOD_PR);
  });
  it('evidence write takes any spec for an unmarked (older) change', () => {
    init('u');
    writeFileSync(ev('u', 'meta.json'), JSON.stringify({ ...meta('u'), docStandard: undefined }));
    wr('u', 'spec.md', '# Spec');
  });
  it('a malformed spec does not count as drafted when marked; an unmarked old spec still does', () => {
    gitInit(); init('s');
    writeFileSync(ev('s', 'spec.md'), '# Spec\n');
    expect(facts('s')['specDrafted']).toBe(false);
    writeFileSync(ev('s', 'meta.json'), JSON.stringify({ ...meta('s'), docStandard: undefined }));
    expect(facts('s')['specDrafted']).toBe(true);
    init('s2'); wr('s2', 'spec.md', GOOD_SPEC);
    expect(facts('s2')['specDrafted']).toBe(true);
  });
  it('Jira configured, spec title without an id: not drafted, problem named', () => {
    gitInit();
    writeFileSync(join(dir, 'factory.yaml'), readFileSync(join(dir, 'factory.yaml'), 'utf8') + 'jira:\n  projectKey: ABC\n');
    init('j');
    const r = run(['evidence', 'write', '--change', 'j', '--name', 'spec.md'], GOOD_SPEC);
    expect(r.code).toBe(1);
    expect(r.err).toContain('spec title needs a Jira id like ABC-123');
    writeFileSync(ev('j', 'spec.md'), GOOD_SPEC);
    expect(facts('j')['specDrafted']).toBe(false);
    wr('j', 'spec.md', jiraSpec('ABC-12'));
    expect(facts('j')['specDrafted']).toBe(true);
  });
  it('raise-tier keeps docStandard', () => {
    init('r');
    expect(run(['evidence', 'raise-tier', '--change', 'r', '--tier', 'high']).code).toBe(0);
    expect(meta('r')).toMatchObject({ tier: 'high', docStandard: 1 });
    init('r0');
    writeFileSync(ev('r0', 'meta.json'), JSON.stringify({ ...meta('r0'), docStandard: undefined }));
    expect(run(['evidence', 'raise-tier', '--change', 'r0', '--tier', 'high']).code).toBe(0);
    expect('docStandard' in meta('r0')).toBe(false);
  });
});

describe('facts', () => {
  it('fresh folder: all false, no timestamps', () => {
    init('a');
    expect(facts('a')).toEqual({ specDrafted: false, planDrafted: false, built: false, verified: false, deployed: false });
  });
  it('reflects spec/plan/test-output written through the CLI', () => {
    gitInit(); init('b');
    wr('b', 'spec.md', GOOD_SPEC); wr('b', 'plan.md'); wr('b', 'test-output.txt');
    const f = facts('b');
    expect(f).toMatchObject({ specDrafted: true, planDrafted: true, built: true, verified: false, deployed: false });
    expect(f['specUpdatedAt']).toBe(new Date(statSync(ev('b', 'spec.md')).mtimeMs).toISOString());
    expect(typeof f['planUpdatedAt']).toBe('string');
  });
  it('blank spec is not drafted', () => {
    gitInit(); init('c');
    writeFileSync(ev('c', 'spec.md'), '  \n'); // evidence write refuses it under the documentation standard
    expect(facts('c')['specDrafted']).toBe(false);
  });
  it('uses the committer date for committed files and flips approvals stale when changed after', () => {
    git('init', '-q'); git('config', 'user.email', 't@t'); git('config', 'user.name', 't');
    init('d'); wr('d', 'spec.md', GOOD_SPEC + 'v1\n');
    git('add', '.'); git('commit', '-q', '-m', 'spec', '--date=2020-01-01T00:00:00Z');
    const f1 = facts('d');
    expect(f1['specUpdatedAt']).toBe(git('log', '-1', '--format=%cI', '--', 'factory-evidence/d/spec.md'));
    const approval = JSON.stringify([{ gate: 'spec', actor: 'alice', at: new Date(Date.parse(f1['specUpdatedAt'] as string) + 60_000).toISOString() }]);
    const ns = (f: unknown, ap: string) => run(['next-stage', '--tier', 'low', '--facts', JSON.stringify(f), '--approvals', ap]);
    expect(ns(f1, approval).out.trim()).not.toBe('await-spec-approval');
    // edit and recommit later than the approval
    const later = new Date(Date.now() + 3600_000).toISOString();
    wr('d', 'spec.md', GOOD_SPEC + 'v2\n');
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
  it('tracked file edited after commit without committing: max(commit, mtime) makes approval stale', () => {
    gitInit();
    init('t'); wr('t', 'spec.md', GOOD_SPEC + 'v1\n');
    git('add', '.'); git('commit', '-q', '-m', 's', '--date=2020-01-01T00:00:00Z');
    const f1 = facts('t');
    const approvalAt = new Date(Date.parse(f1['specUpdatedAt'] as string) + 1000).toISOString();
    const approval = JSON.stringify([{ gate: 'spec', actor: 'alice', at: approvalAt }]);
    const ns = (f: unknown) => run(['next-stage', '--tier', 'low', '--facts', JSON.stringify(f), '--approvals', approval]).out.trim();
    expect(ns(f1)).not.toBe('await-spec-approval');
    const t = new Date(Date.now() + 3600_000);
    wr('t', 'spec.md', GOOD_SPEC + 'v2\n');
    utimesSync(ev('t', 'spec.md'), t, t);
    const f2 = facts('t');
    expect(Date.parse(f2['specUpdatedAt'] as string)).toBeGreaterThan(Date.parse(approvalAt));
    expect(ns(f2)).toBe('await-spec-approval');
  });
  it('fails closed outside a git work tree when spec/plan exists', () => {
    init('n'); wr('n', 'spec.md', GOOD_SPEC);
    const r = run(['facts', '--change', 'n']);
    expect(r.code).toBe(1);
    expect(r.err).toContain('cannot determine spec/plan timestamp: not a git work tree');
  });
  it('no spec/plan: works outside a git work tree with fields omitted', () => {
    init('o');
    expect(facts('o')['specUpdatedAt']).toBeUndefined();
  });
  it('verified only when evidence is complete', () => {
    gitInit(); init('v');
    wr('v', 'spec.md', GOOD_SPEC); wr('v', 'pr.md', GOOD_PR); wr('v', 'plan.md'); wr('v', 'test-output.txt'); wr('v', 'review.md');
    wr('v', 'cost.json', '{"costUsd":1}');
    writeFileSync(ev('v', 'test-result.json'), '{"exitCode":0}');
    expect(facts('v')['verified']).toBe(false);
    expect(run(['checkpoint', 'record', '--change', 'v', '--id', 'pre-design', '--source', 'reviewer-subagent', '--summary', 's']).code).toBe(0);
    expect(run(['checkpoint', 'record', '--change', 'v', '--id', 'pre-done', '--source', 'reviewer-subagent', '--summary', 's']).code).toBe(0);
    // W3 (M-5): without the workflow's trusted code check, verified is false (fail closed).
    expect(facts('v')['verified']).toBe(false);
    // The trusted code check: the newest Factory-Verified-Code trailer equals the tip's CODE SIG.
    const withCode = (val: string) => run(['facts', '--change', 'v', '--code-verified', val]);
    expect(JSON.parse(withCode('yes').out)['verified']).toBe(true);
    expect(JSON.parse(withCode('no').out)['verified']).toBe(false);
    expect(withCode('maybe').code).toBe(2);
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

describe('deploy approval facts', () => {
  const factsAt = (args: string[], env: Record<string, string> = {}) => {
    const r = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), CLI, 'facts', '--change', 'd1', ...args], {
      cwd: dir, encoding: 'utf8', env: { ...process.env, ...env },
    });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };
  const at = (args: string[], env?: Record<string, string>) => {
    const r = factsAt(args, env);
    expect(r.code, r.err).toBe(0);
    return (JSON.parse(r.out) as Record<string, unknown>)['deployUpdatedAt'];
  };
  // A gh that answers: no reviews, and one workflow revocation comment at `revokedAt`.
  const stubGh = (revokedAt: string) => {
    const comments = JSON.stringify([[{ body: '<!-- factory:revoke-approvals -->', user: { login: 'github-actions[bot]' }, created_at: revokedAt }]]);
    writeFileSync(join(dir, 'gh'), `#!/bin/sh\ncase "$2" in */comments) echo '${comments}' ;; *) echo '[[]]' ;; esac\n`, { mode: 0o755 });
    return { PATH: `${dir}:${process.env['PATH']}` };
  };
  const PR = ['--pr', '9', '--repo', 'o/r'];

  it('deployUpdatedAt comes from --code-verified-at and is absent without it', () => {
    init('d1');
    expect(at([])).toBeUndefined();
    expect(at(['--code-verified-at', '2026-01-02T01:00:00+01:00'])).toBe('2026-01-02T00:00:00.000Z');
  });
  it('is raised to a newer revocation comment, never lowered by an older one', () => {
    init('d1');
    const since = ['--code-verified-at', '2026-01-02T00:00:00Z', ...PR];
    expect(at(since, stubGh('2026-01-03T00:00:00Z'))).toBe('2026-01-03T00:00:00.000Z');
    expect(at(since, stubGh('2026-01-01T00:00:00Z'))).toBe('2026-01-02T00:00:00.000Z');
  });
  it('stays absent with a revocation but no --code-verified-at', () => {
    init('d1');
    expect(at(PR, stubGh('2026-01-03T00:00:00Z'))).toBeUndefined();
  });
  it('an invalid or empty --code-verified-at is a usage error', () => {
    init('d1');
    for (const bad of ['yesterday', '']) {
      const r = factsAt(['--code-verified-at', bad]);
      expect(r.code, bad).toBe(2);
      expect(r.err).toContain('--code-verified-at must be an ISO timestamp');
    }
  });
});

describe('next-stage deploy approval mode', () => {
  const F = { specDrafted: true, planDrafted: true, built: true, verified: true, deployed: false, deployUpdatedAt: '2026-01-02T00:00:00Z' };
  const gates = [{ gate: 'spec', actor: 'alice' }, { gate: 'plan', actor: 'alice' }];
  const ns = (approvals: unknown[], facts: unknown = F) =>
    run(['next-stage', '--tier', 'medium', '--facts', JSON.stringify(facts), '--approvals', JSON.stringify(approvals)]);
  const labelMode = () =>
    writeFileSync(join(dir, 'factory.yaml'), readFileSync(FIXTURE, 'utf8').replace('  environment: staging', '  environment: staging\n  approval: label'));

  it('reads the mode from config', () => {
    expect(ns(gates).out.trim()).toBe('deploy');
    labelMode();
    expect(ns(gates).out.trim()).toBe('await-deploy-approval');
    expect(ns([...gates, { gate: 'deploy', actor: 'alice', at: '2026-01-02T00:00:01Z' }]).out.trim()).toBe('deploy');
  });
  it('rejects a deployUpdatedAt that is not a timestamp', () => {
    const r = ns(gates, { ...F, deployUpdatedAt: 'soon' });
    expect(r.code).toBe(2);
    expect(r.err).toContain('--facts.deployUpdatedAt');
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
  // GitHub's RUNNER_TEMP is neither the working directory nor the system temp directory.
  it('accepts the run result from RUNNER_TEMP; evidence write still refuses it', () => {
    init('c1r');
    const runnerTemp = mkdtempSync(join(tmpdir(), 'runner-'));
    const elsewhere = mkdtempSync(join(tmpdir(), 'system-tmp-'));
    const from = join(runnerTemp, 'run.json');
    copyFileSync(resolve(dir, OK_RUN), from);
    vi.stubEnv('TMPDIR', elsewhere);
    try {
      expect(rec('c1r', from).code).toBe(1);
      vi.stubEnv('RUNNER_TEMP', runnerTemp);
      const r = rec('c1r', from);
      expect(r.code, r.err).toBe(0);
      const w = run(['evidence', 'write', '--change', 'c1r', '--name', 'spec.md', '--from', from]);
      expect(w.code).toBe(1);
    } finally {
      vi.unstubAllEnvs();
    }
  });
  // Without this a run that stops early leaves nothing to explain why.
  it('reports what the agent said and was denied, scrubbed and safe for an Actions log', () => {
    init('c1d');
    writeFileSync(join(dir, 'denied.json'), JSON.stringify({
      type: 'result', subtype: 'success', is_error: false, num_turns: 4, total_cost_usd: 0.01,
      result: 'I stopped.\n::set-env name=X::y\r::error::forged\nkey sk-or-plain-value-123456',
      permission_denials: [{ tool_name: 'Bash', tool_input: { command: 'node .factory/factory.mjs facts' } }],
    }));
    vi.stubEnv('ANTHROPIC_AUTH_TOKEN', 'sk-or-plain-value-123456');
    try {
      const r = rec('c1d', 'denied.json');
      expect(r.code, r.err).toBe(0);
      expect(r.err).toContain('agent> turns 4, success');
      expect(r.err).toContain('agent> denied Bash {"command":"node .factory/factory.mjs facts"}');
      expect(r.err).toContain('agent> I stopped.');
      expect(r.err).not.toContain('sk-or-plain-value-123456');
      for (const line of r.err.split(/[\r\n]+/).filter(Boolean)) expect(line.startsWith('agent> '), line).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
  });
  // A failed run was still billed (seen on a real run that ran out of credit).
  const failedRun = (extra: Record<string, unknown>) =>
    writeFileSync(join(dir, 'failed.json'), JSON.stringify({ type: 'result', is_error: true, result: 'API Error: 402', ...extra }));
  it('adds the cost of an is_error result and still refuses it', () => {
    init('c2');
    failedRun({ total_cost_usd: 0.25 });
    const r = rec('c2', 'failed.json');
    expect(r.code).toBe(1);
    expect(r.err).toContain('run result is an error; its cost was recorded');
    expect(r.out).toContain('"ok":false');
    expect(cost('c2')).toEqual({ costUsd: 0.25 });
    expect(rec('c2', OK_RUN).code).toBe(0);
    expect(rec('c2', 'failed.json').code).toBe(1);
    expect(cost('c2')).toEqual({ costUsd: 0.5123 });
  });
  it('records a zero cost from a real error result', () => {
    init('c2z');
    expect(rec('c2z', ERR_RUN).code).toBe(1);
    expect(cost('c2z')).toEqual({ costUsd: 0 });
  });
  it.each([
    ['no cost', {}],
    ['a non-numeric cost', { total_cost_usd: '1' }],
    ['a negative cost', { total_cost_usd: -1 }],
  ])('writes nothing for an is_error result with %s', (_n, extra) => {
    init('c2n');
    failedRun(extra);
    const r = rec('c2n', 'failed.json');
    expect(r.code).toBe(1);
    expect(r.err).toContain('cost not recorded');
    expect(existsSync(ev('c2n', 'cost.json'))).toBe(false);
  });
  it('leaves a corrupt cost.json alone on an is_error result', () => {
    init('c2c');
    writeFileSync(ev('c2c', 'cost.json'), 'garbage');
    failedRun({ total_cost_usd: 0.25 });
    const r = rec('c2c', 'failed.json');
    expect(r.code).toBe(1);
    expect(r.err).toContain('cost.json is corrupt');
    expect(readFileSync(ev('c2c', 'cost.json'), 'utf8')).toBe('garbage');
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
  describe('copilot (no cost reporting)', () => {
    const COPILOT_RUN = 'copilot-run.jsonl';
    const useCopilot = () => {
      writeFileSync(join(dir, 'factory.yaml'), readFileSync(FIXTURE, 'utf8').replace('harness: claude-code', 'harness: copilot\nharnessVersion: 1.2.3'));
      writeFileSync(join(dir, COPILOT_RUN), '{"type":"assistant.message","content":"ok"}\n');
    };
    const raw = (id: string) => readFileSync(ev(id, 'cost.json'), 'utf8');
    it('records costUsd 0 and reported false, and keeps reported false across runs', () => {
      useCopilot(); init('p1');
      const r = rec('p1', COPILOT_RUN);
      expect(r.code, r.err).toBe(0);
      expect(JSON.parse(raw('p1'))).toEqual({ costUsd: 0, reported: false });
      expect(rec('p1', COPILOT_RUN).code).toBe(0);
      expect(JSON.parse(raw('p1'))).toEqual({ costUsd: 0, reported: false });
    });
    it('an error run still fails with exit 1 and writes nothing', () => {
      useCopilot(); init('p2');
      writeFileSync(join(dir, 'bad.jsonl'), '{"type":"error","message":"x"}\n');
      expect(rec('p2', 'bad.jsonl').code).toBe(1);
      writeFileSync(join(dir, 'empty.jsonl'), '');
      expect(rec('p2', 'empty.jsonl').code).toBe(1);
      expect(existsSync(ev('p2', 'cost.json'))).toBe(false);
    });
    it('a prior reported cost keeps reporting; a corrupt reported flag fails closed', () => {
      useCopilot(); init('p3');
      writeFileSync(ev('p3', 'cost.json'), '{"costUsd":2}');
      expect(rec('p3', COPILOT_RUN).code).toBe(0);
      expect(JSON.parse(raw('p3'))).toEqual({ costUsd: 2 });
      writeFileSync(ev('p3', 'cost.json'), '{"costUsd":0,"reported":"no"}');
      const r = rec('p3', COPILOT_RUN);
      expect(r.code).toBe(1);
      expect(r.err).toContain('cost.json is corrupt');
    });
    it('a later reporting run after an unreported one drops the flag', () => {
      init('p4');
      writeFileSync(ev('p4', 'cost.json'), '{"costUsd":0,"reported":false}');
      expect(rec('p4', OK_RUN).code).toBe(0);
      expect(JSON.parse(raw('p4'))).toEqual({ costUsd: 0.0123 });
    });
    it('a copilot config without harnessVersion is a config error (exit 1)', () => {
      init('p5');
      writeFileSync(join(dir, 'factory.yaml'), readFileSync(FIXTURE, 'utf8').replace('harness: claude-code', 'harness: copilot'));
      const r = rec('p5', OK_RUN);
      expect(r.code).toBe(1);
    });
  });
  it('fails closed on a corrupt existing cost.json, file untouched', () => {
    for (const [i, bad] of ['{nope', '{"costUsd":-1}', '{"costUsd":"1"}', '[1]'].entries()) {
      const id = `k${i}`;
      init(id);
      writeFileSync(ev(id, 'cost.json'), bad);
      const r = rec(id, OK_RUN);
      expect(r.code, bad).toBe(1);
      expect(r.err).toContain('cost.json is corrupt');
      expect(readFileSync(ev(id, 'cost.json'), 'utf8')).toBe(bad);
    }
  });
  it('rounds the sum to 6 decimals', () => {
    init('r');
    const mk = (n: string, c: number) => writeFileSync(join(dir, n), JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'x', total_cost_usd: c }));
    mk('a.json', 0.1); mk('b.json', 0.2);
    expect(rec('r', 'a.json').code).toBe(0);
    expect(rec('r', 'b.json').code).toBe(0);
    expect(cost('r').costUsd).toBe(0.3);
  });
  it('requires --from', () => {
    init('c6');
    expect(run(['cost', 'record', '--change', 'c6']).code).toBe(2);
  });
});
