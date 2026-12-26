// Row T1 (offline): the bench's trial runner on the pipeline helper, with the stub agent.
import { describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readRunResult } from './bench/budget.js';
import { runTrial, splitTicket } from './bench/trial.js';
import { CLAUDE, zforgeYaml, root, usePipelineBundle } from './helpers/workflow-exec-pipeline.js';

usePipelineBundle();

/** A seed folder of the built-in kind is the helper's own; a tiny real seed (a folder tree) is made here. */
function tinySeed(): string {
  const d = mkdtempSync(join(tmpdir(), 'bench-seed-'));
  writeFileSync(join(d, 'package.json'), JSON.stringify({ name: 'client', version: '1.0.0', private: true, scripts: { test: 'node test.js' } }));
  writeFileSync(join(d, 'package-lock.json'), JSON.stringify({ name: 'client', version: '1.0.0', lockfileVersion: 3, requires: true, packages: { '': { name: 'client', version: '1.0.0' } } }));
  writeFileSync(join(d, 'test.js'), "console.log('all tests pass');\n");
  writeFileSync(join(d, 'deploy2.js'), "console.log('deployed');\n");
  return d;
}
/** The stub agent as a file (what the helper writes when no agent is given). */
function stubAgent(): string {
  const f = join(mkdtempSync(join(root, 'agent-')), 'claude');
  writeFileSync(f, CLAUDE);
  return f;
}
const base = (): Parameters<typeof runTrial>[0] => ({
  seedDir: tinySeed(), yaml: zforgeYaml().replace('command: node deploy.js', 'command: node deploy2.js'), ticket: '# Add a feature\n\nPlease add it.', agentBin: stubAgent(), maxJobs: 12, approve: 'all',
});

describe('runTrial (row T1)', { timeout: 600_000 }, () => {
  it('runs every job with the stub agent and ends done at stage done', () => {
    const r = runTrial({ ...base(), env: { AGENT_FILE: 'src/feature.js' } });
    expect(r.ended).toBe('done');
    expect(r.stage).toBe('done');
    expect(r.jobs).toBeLessThanOrEqual(12);
    expect(r.resultFiles.length).toBeGreaterThan(0);
    expect(readRunResult(readFileSync(r.resultFiles[0]!, 'utf8')).seen).toBe(true);
    expect(readFileSync(join(r.tipDir, 'src/feature.js'), 'utf8')).toContain('module.exports');
    expect(r.refusedGh).toEqual([]);
    // The seed folder and the yaml given are the ones used, not the built-in ones.
    expect(JSON.parse(readFileSync(join(r.tipDir, 'zforge-evidence/issue-1/deploy.json'), 'utf8'))).toMatchObject({ command: 'node deploy2.js', success: true });
  });
  it('the trial repo carries the zforge skills and agents where Claude Code looks for them', () => {
    const r = runTrial({ ...base(), approve: 'none' });
    for (const f of ['.claude/skills/zforge-intake/SKILL.md', '.claude/skills/zforge-build/SKILL.md', '.claude/agents/reviewer.md']) {
      expect(existsSync(join(r.tipDir, f)), f).toBe(true);
    }
    expect(readFileSync(join(r.tipDir, '.claude/skills/zforge-intake/SKILL.md'), 'utf8')).toContain('zforge-intake');
  });
  it('approve none ends at the first wait, await-spec-approval', () => {
    const r = runTrial({ ...base(), approve: 'none' });
    expect(r.ended).toBe('wait');
    expect(r.stage).toBe('await-spec-approval');
    expect(r.jobs).toBe(1);
  });
  it('approve spec-plan ends at the wait for the deploy approval', () => {
    const r = runTrial({ ...base(), approve: 'spec-plan' });
    expect(r.ended).toBe('wait');
    expect(r.stage).toBe('await-deploy-approval');
  });
  it('a high-tier change: approve all answers the review gate (a reviewer not known to the stub gets write access) and ends done', () => {
    const r = runTrial({ ...base(), yaml: base().yaml.replace('reviewers: [rev1]', 'reviewers: [replace-with-reviewer-login]'), env: { AGENT_FILE: 'src/auth/login.js' } });
    expect(r.stage).toBe('done');
    expect(r.ended).toBe('done');
    expect(r.refusedGh).toEqual([]);
  });
  it('a high-tier change: approve spec-plan still stops at await-review', () => {
    const r = runTrial({ ...base(), approve: 'spec-plan', env: { AGENT_FILE: 'src/auth/login.js' } });
    expect(r.ended).toBe('wait');
    expect(r.stage).toBe('await-review');
  });
  it('maxJobs 2 ends max-jobs', () => {
    const r = runTrial({ ...base(), maxJobs: 2 });
    expect(r.ended).toBe('max-jobs');
    expect(r.jobs).toBe(2);
  });
  it('an agent that writes the ceiling marker (as the wrapper does) ends ceiling, not failed-run', () => {
    const f = join(mkdtempSync(join(root, 'agent-')), 'claude');
    writeFileSync(f, '#!/bin/sh\necho "bench: ceiling reached" >&2\necho ceiling > "$BENCH_CEILING_MARK"\nexit 2\n');
    const r = runTrial({ ...base(), agentBin: f });
    expect(r.ended).toBe('ceiling');
  });
  it('the words "bench: ceiling reached" in the output are not enough: no marker, no ceiling', () => {
    const f = join(mkdtempSync(join(root, 'agent-')), 'claude');
    writeFileSync(f, '#!/bin/sh\necho "bench: ceiling reached" >&2\nexit 2\n');
    const r = runTrial({ ...base(), agentBin: f });
    expect(r.ended).toBe('failed-run');
  });
  it('an agent that fails otherwise ends failed-run; a gh call the stub does not know is listed', () => {
    const f = join(mkdtempSync(join(root, 'agent-')), 'claude');
    writeFileSync(f, '#!/bin/sh\n"$GH_STUB" repo view >/dev/null 2>&1 || true\nexit 1\n');
    const r = runTrial({ ...base(), agentBin: f });
    expect(r.ended).toBe('failed-run');
    expect(r.refusedGh).toContain('repo view');
  });
});

describe('what the agent can see (finding: the hold-out must not be reachable)', { timeout: 600_000 }, () => {
  it('its environment has no BENCH_SET, none of the operator\'s names, and a HOME that is not the operator\'s', () => {
    const d = mkdtempSync(join(root, 'dump-'));
    const dump = join(d, 'env.txt');
    const f = join(d, 'claude');
    writeFileSync(f, `#!/bin/sh\nenv > "${dump}"\nexit 1\n`, { mode: 0o755 });
    const saved = { set: process.env['BENCH_SET'], other: process.env['OPERATOR_ONLY_NAME'] };
    process.env['BENCH_SET'] = '/operator/zforge-bench';
    process.env['OPERATOR_ONLY_NAME'] = 'x';
    try {
      runTrial({ ...base(), agentBin: f, env: { BENCH_SHARE_USD: '0.07' } });
    } finally {
      if (saved.set === undefined) delete process.env['BENCH_SET']; else process.env['BENCH_SET'] = saved.set;
      if (saved.other === undefined) delete process.env['OPERATOR_ONLY_NAME']; else process.env['OPERATOR_ONLY_NAME'] = saved.other;
    }
    const seen = Object.fromEntries(readFileSync(dump, 'utf8').split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
    expect(seen['BENCH_SET']).toBeUndefined();
    expect(seen['OPERATOR_ONLY_NAME']).toBeUndefined();
    expect(readFileSync(dump, 'utf8')).not.toContain('/operator/zforge-bench');
    expect(seen['HOME']).toBeTruthy();
    expect(seen['HOME']).not.toBe(process.env['HOME']);
    expect(seen['PATH']).toBeTruthy();
    // What the wrapper needs still arrives.
    expect(seen['BENCH_SHARE_USD']).toBe('0.07');
  });
});

describe('a licence trial (real run 50877917175: "Invalid API key" because the helper\'s fake key stayed in the agent\'s environment)', { timeout: 600_000 }, () => {
  it('has the OAuth token and no ANTHROPIC_API_KEY at all', () => {
    const d = mkdtempSync(join(root, 'dump-'));
    const dump = join(d, 'env.txt');
    const f = join(d, 'claude');
    writeFileSync(f, `#!/bin/sh\nenv > "${dump}"\nexit 1\n`, { mode: 0o755 });
    runTrial({ ...base(), yaml: base().yaml.replace('harness: claude-code', 'agents:\n  - harness: claude-code\n    auth: claude-licence'), agentBin: f, env: { CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat01-canary' } });
    const names = readFileSync(dump, 'utf8').split('\n').filter((l) => l.includes('=')).map((l) => l.slice(0, l.indexOf('=')));
    expect(names).toContain('CLAUDE_CODE_OAUTH_TOKEN');
    expect(readFileSync(dump, 'utf8').split('\n').filter((l) => l.startsWith('ANTHROPIC_API_KEY=') && l.length > 'ANTHROPIC_API_KEY='.length)).toEqual([]);
  });
  it('a seed that names anthropic-key auth (the bench seed does) is switched to licence auth, so the agent starts and sees the OAuth token', () => {
    const d = mkdtempSync(join(root, 'dump-'));
    const dump = join(d, 'env.txt');
    const f = join(d, 'claude');
    writeFileSync(f, `#!/bin/sh\nenv > "${dump}"\nexit 1\n`, { mode: 0o755 });
    const seedLike = base().yaml.replace('harness: claude-code', 'agents:\n  - harness: claude-code\n    auth: anthropic-key');
    expect(seedLike).toContain('auth: anthropic-key');
    runTrial({ ...base(), yaml: seedLike, agentBin: f, env: { CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat01-canary' } });
    expect(existsSync(dump)).toBe(true);
    expect(readFileSync(dump, 'utf8')).toContain('CLAUDE_CODE_OAUTH_TOKEN=sk-ant-oat01-canary');
  });
  it('an API-key trial keeps its key', () => {
    const d = mkdtempSync(join(root, 'dump-'));
    const dump = join(d, 'env.txt');
    const f = join(d, 'claude');
    writeFileSync(f, `#!/bin/sh\nenv > "${dump}"\nexit 1\n`, { mode: 0o755 });
    runTrial({ ...base(), agentBin: f, env: { ANTHROPIC_API_KEY: 'sk-ant-api03-real-canary' } });
    expect(readFileSync(dump, 'utf8')).toContain('ANTHROPIC_API_KEY=sk-ant-api03-real-canary');
  });
});

describe('splitTicket', () => {
  it('drops front matter and takes the first line as the title', () => {
    expect(splitTicket('---\nid: 1\n---\n# Due dates\n\nBody line.\n')).toEqual({ title: 'Due dates', body: 'Body line.' });
    expect(splitTicket('')).toEqual({ title: 'ticket', body: '' });
  });
});
