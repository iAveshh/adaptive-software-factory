// An advisor or reviewer answer counts only when zforge saw it in the run, and a STOP holds (W3, W4).
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { command, onMain } from './helpers/merge-line.js';
import { COMMENT, EV, ISSUE, LABELED, comments, pipeline, toVerified, trailer, usePipelineBundle, zforgeYaml, type Obj, type Pipe } from './helpers/workflow-exec-pipeline.js';

usePipelineBundle();

const records = (p: Pipe): Obj[] => JSON.parse(p.remoteFile(`${EV}/checkpoints.json`)) as Obj[];
const about = (p: Pipe, text: string): string[] => comments(p).filter((c) => c.includes(text));
const agentRuns = (p: Pipe): number => readFileSync(p.log, 'utf8').split('\n').filter((l) => l.startsWith('claude stage=')).length;
const READY = 'the deploy job runs next';
const say = (p: Pipe, body: string, login: string, type = 'User'): void => p.setGh((s) => {
  s.commentLog = s.commentLog ?? [];
  const at = new Date(Date.now() + 5000).toISOString();
  s.commentLog.push({ id: 900 + s.commentLog.length, body, user: { login, type }, created_at: at, updated_at: at });
});

describe('a checkpoint record without an answer (W3)', { timeout: 600_000 }, () => {
  it('at verify: the work is kept, one comment says so, and /zforge verifies and asks again', () => {
    const p = pipeline('ck-false');
    const j = toVerified(p, { AGENT_NO_ANSWER: 'verify' });
    expect(j.rc, j.out).toBe(0);
    expect(j.stage, j.out).toBe('');
    expect(records(p).find((r) => r['id'] === 'pre-done')?.['unconfirmed']).toBe('zforge saw no answer');
    expect(trailer(p)).toBe('none');
    expect(p.remoteFile(`${EV}/review.md`)).toContain('every criterion met');
    expect(about(p, 'zforge saw no answer')).toHaveLength(1);
    expect(about(p, READY)).toHaveLength(0);
    const again = p.job('run', COMMENT);
    expect(again.rc, again.out).toBe(0);
    expect(again.stage, again.out).toBe('deploy');
    expect(trailer(p)).toMatch(/^[0-9a-f]{64}$/);
    expect(about(p, 'zforge saw no answer')).toHaveLength(1);
  });
});

describe('a reviewer STOP holds (W4)', { timeout: 600_000 }, () => {
  it('at verify: no deploy and no "ready" comment, the reason is posted once, and a person with write access overrules it', () => {
    const p = pipeline('ck-stop');
    const j = toVerified(p, { AGENT_STOP: 'verify' });
    expect(j.rc, j.out).toBe(0);
    expect(j.stage, j.out).toBe('');
    expect(records(p).filter((r) => r['verdict'] === 'stop')).toHaveLength(1);
    expect(trailer(p)).toMatch(/^[0-9a-f]{64}$/);
    expect(about(p, 'The migration drops the accounts table.')).toHaveLength(1);
    expect(about(p, READY)).toHaveLength(0);
    const ran = agentRuns(p);
    say(p, '/dismiss stop I checked it', 'tri');
    say(p, '/dismiss stop looks fine to me', 'github-actions[bot]', 'Bot');
    const still = p.job('run', COMMENT);
    expect(still.rc, still.out).toBe(0);
    expect(still.stage, still.out).toBe('');
    expect(agentRuns(p), still.out + readFileSync(p.log, 'utf8').split('\n').filter((l) => l.startsWith('claude stage=')).join(' | ')).toBe(ran);
    expect(about(p, 'The migration drops the accounts table.')).toHaveLength(1);
    say(p, '/dismiss stop the table is empty in every environment', 'alice');
    const go = p.job('run', COMMENT);
    expect(go.rc, go.out).toBe(0);
    expect(go.stage, go.out).toBe('deploy');
    expect(records(p).find((r) => r['verdict'] === 'stop')?.['overruled']?.['login']).toBe('alice');
  });

  it('new code ends it', () => {
    const p = pipeline('ck-newcode');
    expect(toVerified(p, { AGENT_STOP: 'verify' }).stage).toBe('');
    p.human('echo "module.exports = 7;" > src/feature.js');
    const j = p.job('run', COMMENT);
    expect(j.rc, j.out).toBe(0);
    expect(j.stage, j.out).toBe('deploy');
  });

  it('the merge line does not merge a stopped change', () => {
    const p = pipeline('ck-line', { yaml: `${zforgeYaml()}gates:\n  medium: [spec, plan]\n` });
    const j = toVerified(p, { AGENT_STOP: 'verify' });
    expect(j.rc, j.out).toBe(0);
    const merge = command(p, 1, '/zforge merge');
    expect(merge.run.rc, merge.run.out).toBe(0);
    expect(merge.line).not.toContain('issue-1: merged');
    expect(onMain(p, 'src/feature.js')).toBe(false);
    expect(about(p, 'The migration drops the accounts table.')).toHaveLength(1);
  });

  it('in the deploy job: nothing is deployed', () => {
    const p = pipeline('ck-deploystop');
    expect(toVerified(p).stage).toBe('deploy');
    const d = p.job('deploy', LABELED, { AGENT_STOP: 'deploy' });
    expect(d.rc, d.out).not.toBe(0);
    expect(existsSync(join(p.dir, 'deployed.json'))).toBe(false);
    expect(about(p, 'The migration drops the accounts table.')).toHaveLength(1);
  });

  it('a false record in the deploy job deploys nothing', () => {
    const p = pipeline('ck-deployfalse');
    expect(toVerified(p).stage).toBe('deploy');
    const d = p.job('deploy', LABELED, { AGENT_NO_ANSWER: 'deploy' });
    expect(d.rc, d.out).not.toBe(0);
    expect(existsSync(join(p.dir, 'deployed.json'))).toBe(false);
    expect(about(p, 'zforge saw no answer')).toHaveLength(1);
  });

  it('at draft-spec: the spec is kept and the next run asks', () => {
    const p = pipeline('ck-spec');
    const j = p.job('run', ISSUE, { AGENT_NO_ANSWER: 'draft-spec' });
    expect(j.rc, j.out).toBe(0);
    expect(j.out).toContain('stage await-spec-approval');
    expect(records(p).find((r) => r['id'] === 'pre-design')?.['unconfirmed']).toBe('zforge saw no answer');
    expect(about(p, 'zforge saw no answer')).toHaveLength(1);
  });
});
