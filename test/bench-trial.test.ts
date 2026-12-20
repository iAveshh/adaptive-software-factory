// Row T1 (offline): the bench's trial runner on the pipeline helper, with the stub agent.
import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runTrial, splitTicket } from './bench/trial.js';
import { CLAUDE, factoryYaml, root, usePipelineBundle } from './helpers/workflow-exec-pipeline.js';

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
  seedDir: tinySeed(), yaml: factoryYaml().replace('command: node deploy.js', 'command: node deploy2.js'), ticket: '# Add a feature\n\nPlease add it.', agentBin: stubAgent(), maxJobs: 12, approve: 'all',
});

describe('runTrial (row T1)', { timeout: 600_000 }, () => {
  it('runs every job with the stub agent and ends done at stage done', () => {
    const r = runTrial({ ...base(), env: { AGENT_FILE: 'src/feature.js' } });
    expect(r.ended).toBe('done');
    expect(r.stage).toBe('done');
    expect(r.jobs).toBeLessThanOrEqual(12);
    expect(r.resultFiles.length).toBeGreaterThan(0);
    expect(JSON.parse(readFileSync(r.resultFiles[0]!, 'utf8')).type).toBe('result');
    expect(readFileSync(join(r.tipDir, 'src/feature.js'), 'utf8')).toContain('module.exports');
    expect(r.refusedGh).toEqual([]);
    // The seed folder and the yaml given are the ones used, not the built-in ones.
    expect(JSON.parse(readFileSync(join(r.tipDir, 'factory-evidence/issue-1/deploy.json'), 'utf8'))).toMatchObject({ command: 'node deploy2.js', success: true });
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
  it('maxJobs 2 ends max-jobs', () => {
    const r = runTrial({ ...base(), maxJobs: 2 });
    expect(r.ended).toBe('max-jobs');
    expect(r.jobs).toBe(2);
  });
  it('an agent that refuses to start with the ceiling line ends ceiling, not failed-run', () => {
    const f = join(mkdtempSync(join(root, 'agent-')), 'claude');
    writeFileSync(f, '#!/bin/sh\necho "bench: ceiling reached" >&2\nexit 2\n');
    const r = runTrial({ ...base(), agentBin: f });
    expect(r.ended).toBe('ceiling');
  });
  it('an agent that fails otherwise ends failed-run; a gh call the stub does not know is listed', () => {
    const f = join(mkdtempSync(join(root, 'agent-')), 'claude');
    writeFileSync(f, '#!/bin/sh\n"$GH_STUB" repo view >/dev/null 2>&1 || true\nexit 1\n');
    const r = runTrial({ ...base(), agentBin: f });
    expect(r.ended).toBe('failed-run');
    expect(r.refusedGh).toContain('repo view');
  });
});

describe('splitTicket', () => {
  it('drops front matter and takes the first line as the title', () => {
    expect(splitTicket('---\nid: 1\n---\n# Due dates\n\nBody line.\n')).toEqual({ title: 'Due dates', body: 'Body line.' });
    expect(splitTicket('')).toEqual({ title: 'ticket', body: '' });
  });
});
