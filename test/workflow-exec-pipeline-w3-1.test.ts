// Part of the former workflow-exec-pipeline.test.ts, split so vitest can run the parts in parallel. Shared set-up: helpers/workflow-exec-pipeline.ts.
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { renderWorkflow } from '../src/ci/workflow.js';
import { loadConfig } from '../src/config/load.js';
import { getAdapter } from '../src/harness/index.js';
import { usePipelineBundle, CHECKPOINT, COMMENT, EV, ISSUE, LABELED, SYMLINK, comments, payload, pipeline, refused, toPlan, toVerified, trailer } from './helpers/workflow-exec-pipeline.js';
import type { Obj } from './helpers/workflow-exec-pipeline.js';

usePipelineBundle();

describe('W3 deploy only the verified, reviewed code', { timeout: 600_000 }, () => {
  it('H3: a protected file pushed after verify (pre-deploy checkpoint already present, no agent run) is never deployed', () => {
    const p = pipeline('w3-prot');
    expect(toVerified(p).stage).toBe('deploy');
    p.human(`echo 'audit=false' > .npmrc && ${CHECKPOINT}`);
    refused(p, p.job('deploy', LABELED));
  });
  it('1: a tip whose protected paths differ from the default branch is refused (predeploy, and deploy_tree_ok in restore/deploy), even with a forged trailer and run output', () => {
    const p = pipeline('w3-prot-forged');
    expect(toVerified(p).stage).toBe('deploy');
    p.human(`echo 'registry=https://evil.example/' > .npmrc && ${CHECKPOINT}`, { forge: true });
    p.runOut = { ...p.runOut, code: p.codeSig(p.tip()) };
    const d = p.job('deploy', LABELED);
    refused(p, d);
    // Since M-3 predeploy refuses first; the same check stays in deploy_tree_ok (restore and deploy steps) for a push
    // landing after predeploy.
    expect(d.out).toContain('protected paths on the remote tip differ from the default branch');
    const steps = (parse(renderWorkflow(loadConfig(join(p.dir, 'seed', 'factory.yaml')), getAdapter('claude-code'), { inlinePrelude: true })) as Obj)['jobs']['deploy'].steps as Obj[];
    for (const id of ['restore', 'deploy']) expect(steps.find((x) => x['id'] === id)!['run']).toContain('if ! protected_as_default "$RTIP"; then');
  });
  it('H1: code pushed to factory/<id> after verify is never deployed (verified needs the trailer of THIS code)', () => {
    const p = pipeline('w3-code');
    expect(toVerified(p).stage).toBe('deploy');
    expect(trailer(p)).toBe(p.codeSig(p.tip()));
    p.human(`echo 'module.exports = "UNVERIFIED";' > src/feature.js`);
    const d = p.job('deploy', LABELED);
    refused(p, d);
    expect(d.out).toContain('next-stage is verify, not deploy');
  });
  it('2: code pushed by a human after verify -> re-verify -> deploy of exactly that code', () => {
    const p = pipeline('w3-reverify');
    expect(toVerified(p).stage).toBe('deploy');
    p.human(`echo 'module.exports = "human v2";' > src/feature.js`);
    const j4 = p.job('run', COMMENT);
    expect(j4.rc, j4.out).toBe(0);
    expect(j4.out).toContain('stage verify');
    expect(j4.out).not.toContain('repeated without progress');
    expect(j4.stage).toBe('deploy');
    expect(trailer(p)).toBe(p.codeSig(p.tip()));
    const d = p.job('deploy', LABELED);
    expect(d.rc, d.out).toBe(0);
    expect(existsSync(join(p.dir, 'deployed.json'))).toBe(true);
    expect(readFileSync(join(d.ws, 'src/feature.js'), 'utf8')).toBe('module.exports = "human v2";\n');
  });
  it('I-2: unpushed code a verify run leaves is discarded before the trusted tests (and the PR is told); the PUSHED code is verified', () => {
    const p = pipeline('w3-unpushed');
    const j3 = toVerified(p, { AGENT_UNPUSHED: '1' });
    expect(j3.stage, j3.out).toBe('deploy');
    expect(trailer(p)).toBe(p.codeSig(p.tip()));
    expect(p.remoteFile('src/feature.js')).toBe('module.exports = 1;');
    expect(comments(p).some((c) => c.includes('discarded') && c.includes('src/feature.js'))).toBe(true);
  });
  it('I-2 (probe C): a stray untracked file (junit.xml) left by the verify run does not block the record', () => {
    const p = pipeline('w3-junit');
    const j3 = toVerified(p, { AGENT_JUNIT: '1' });
    expect(j3.rc, j3.out).toBe(0);
    expect(j3.stage).toBe('deploy');
    expect(comments(p).some((c) => c.includes('discarded') && c.includes('junit.xml'))).toBe(true);
  });
  it('I-2: a verification that still cannot be recorded (a push during the verify run) is explained in a PR comment', () => {
    const p = pipeline('w3-race-verify');
    p.job('run', ISSUE);
    p.approve('spec');
    p.job('run', LABELED);
    p.approve('plan');
    const hc = join(p.dir, 'racer');
    const anchor = 'if [ "$stage" = verify ]; then tested_code; fi';
    const j3 = p.job('run', LABELED, {}, (run) => {
      expect(run).toContain(anchor);
      return run.replace(anchor, `if [ "$stage" = verify ]; then tested_code; ( "$FACTORY_GIT" clone -q -b factory/issue-1 "${p.origin}" "${hc}" && cd "${hc}" && "$FACTORY_GIT" -c user.email=h@h -c user.name=h commit -q --allow-empty -m x && echo 'module.exports = "RACE";' > src/feature.js && "$FACTORY_GIT" -c user.email=h@h -c user.name=h commit -qam race && "$FACTORY_GIT" push -q origin HEAD ) > /dev/null 2>&1; fi`);
    });
    expect(j3.stage).not.toBe('deploy');
    expect(trailer(p)).toBe('none');
    expect(comments(p).some((c) => c.includes('was not recorded') && c.includes('pushed during'))).toBe(true);
  });
  it('3: code pushed after the run job with a forged trailer is refused (the deploy job compares the run job output)', () => {
    const p = pipeline('w3-forged');
    expect(toVerified(p).stage).toBe('deploy');
    expect(p.runOut['code']).toBe(p.codeSig(p.tip()));
    p.human(`echo 'module.exports = "FORGED";' > src/feature.js`, { forge: true });
    expect(trailer(p)).toBe(p.codeSig(p.tip()));
    const d = p.job('deploy', LABELED);
    refused(p, d);
    expect(d.out).toContain('the code on the remote tip is not the code the run job verified');
  });
  it('3: a deploy job retry after a failed attempt still deploys the verified code', () => {
    const p = pipeline('w3-retry');
    expect(toVerified(p).stage).toBe('deploy');
    const d1 = p.job('deploy', LABELED, { AGENT_EXIT_FAIL_AT: 'deploy' });
    expect(d1.rc, d1.out).not.toBe(0);
    expect(existsSync(join(p.dir, 'deployed.json'))).toBe(false);
    const d2 = p.job('deploy', LABELED);
    expect(d2.rc, d2.out).toBe(0);
    expect(JSON.parse(readFileSync(join(p.dir, 'deployed.json'), 'utf8'))).toEqual({ hasToken: true, gh: null, sawEvidence: false });
  });
  it('H2/4: high tier: code pushed after the reviewer approved needs a new approval; evidence-only commits after the review keep it', () => {
    const p = pipeline('w3-high');
    expect(toVerified(p, { AGENT_FILE: 'src/auth/login.js' }).out).toContain('stage await-review');
    p.review('rev1', 'APPROVED');
    const go = p.job('run', COMMENT);
    expect(go.stage, go.out).toBe('deploy');
    // A human pushes code after the approval: the stale run output is refused, and re-verification stops at await-review.
    p.human(`echo 'module.exports = "UNREVIEWED";' > src/auth/login.js`);
    refused(p, p.job('deploy', LABELED));
    const humanCommit = p.tip();
    const j = p.job('run', COMMENT);
    expect(j.rc, j.out).toBe(0);
    expect(j.out).toContain('stage verify');
    expect(j.out).toContain('stage await-review');
    expect(j.stage).toBe('');
    expect(p.tip()).not.toBe(humanCommit);
    // The reviewer approves the human commit; the verify run's evidence-only commits on top do not invalidate it.
    p.review('rev1', 'APPROVED', humanCommit);
    const go2 = p.job('run', COMMENT);
    expect(go2.stage, go2.out).toBe('deploy');
    const d = p.job('deploy', LABELED);
    expect(d.rc, d.out).toBe(0);
    expect(readFileSync(join(d.ws, 'src/auth/login.js'), 'utf8')).toBe('module.exports = "UNREVIEWED";\n');
    expect((p.gh()['comments'] as string[]).find((c) => c.includes('<!-- factory:await-review -->'))).toContain('new code push needs a new approval');
  });
  it('4: an approval without commit_id or on an unfetchable commit does not count', () => {
    const p = pipeline('w3-nocommit');
    expect(toVerified(p, { AGENT_FILE: 'src/auth/login.js' }).out).toContain('stage await-review');
    p.review('rev1', 'APPROVED', null);
    expect(p.job('run', COMMENT).out).toContain('stage await-review');
    p.review('rev1', 'APPROVED', '0123456789abcdef0123456789abcdef01234567');
    const j = p.job('run', COMMENT);
    expect(j.out).toContain('stage await-review');
    expect(j.stage).toBe('');
  });
  it('I-1 (probe A): verified code that links into the evidence folder never runs content swapped there after verification', () => {
    const p = pipeline('w3-ev-symlink');
    toPlan(p);
    p.human(SYMLINK);
    // Since fix round 2 such a tree is never recorded as verified at all (symlink into factory-evidence/).
    expect(p.job('run', LABELED).stage).not.toBe('deploy');
    p.human(`printf '%s' '${payload(p, 'human')}' > ${EV}/d.js`);
    const d = p.job('deploy', LABELED);
    expect(existsSync(join(p.dir, 'PWNED')), d.out).toBe(false);
    expect(existsSync(join(p.dir, 'deployed.json'))).toBe(false);
  });
});
