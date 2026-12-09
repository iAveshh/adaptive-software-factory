import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { factoryConfigSchema } from '../src/config/schema.js';
import { getAdapter } from '../src/harness/index.js';
import { renderWorkflow } from '../src/ci/workflow.js';

type Obj = Record<string, any>;
const config = factoryConfigSchema.parse({
  client: 'c', harness: 'claude-code',
  stack: { language: 'ts', testCommand: 'npm test' },
  codeHost: { kind: 'github', defaultBranch: 'main' },
  deploy: { adapter: 'command', command: 'echo', environment: 'staging' },
});
const wf = parse(renderWorkflow(config, getAdapter('claude-code'))) as Obj;
const stepRun = (job: string, id: string): string => (wf['jobs'][job].steps as Obj[]).find((s) => s['id'] === id)!['run'];

let root: string;
let bundle: string;
const FIXTURE = join(process.cwd(), 'test/fixtures/claude-run.json');
const FACTORY_YAML = join(process.cwd(), 'test/fixtures/factory.valid.yaml');

/** Fake trusted CLI: logs calls, cycles next-stage over $STAGES. Used where the real CLI would need GitHub. */
const FAKE_CLI = `
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
const a = process.argv.slice(2);
appendFileSync(process.env.LOG, 'cli ' + a.join(' ') + '\\n');
const flag = (n) => a[a.indexOf(n) + 1];
if (a[0] === 'classify') console.log('medium');
else if (a[0] === 'validate-config') console.log('ok');
else if (a[0] === 'evidence') { mkdirSync('factory-evidence/' + flag('--change'), { recursive: true }); writeFileSync('factory-evidence/' + flag('--change') + '/meta.json', '{"tier":"medium"}'); }
else if (a[0] === 'facts') console.log('{}');
else if (a[0] === 'next-stage') {
  const stages = process.env.STAGES.split(',');
  const f = process.env.RUNNER_TEMP + '/count';
  const n = existsSync(f) ? Number(readFileSync(f, 'utf8')) : 0;
  writeFileSync(f, String(n + 1));
  console.log(stages[Math.min(n, stages.length - 1)]);
} else if (a[0] === 'cost') { if (process.env.COST_FAIL) process.exit(1); }
`;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'wf-exec-'));
  bundle = join(root, 'bundle.mjs');
  const r = spawnSync(process.execPath, ['scripts/bundle.mjs', bundle], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`bundle failed: ${r.stderr}`);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const sh = (cwd: string, cmd: string, env: NodeJS.ProcessEnv = process.env): string => {
  const r = spawnSync('bash', ['-ec', cmd], { cwd, env, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`${cmd}\n${r.stderr}`);
  return r.stdout.trim();
};

interface Scn { dir: string; work: string; origin: string; rt: string; log: string; env: NodeJS.ProcessEnv; run: (id: string, extra?: NodeJS.ProcessEnv) => number; out: () => string }

function scenario(name: string, cliContent: 'real' | 'fake', claude: string, extraEnv: NodeJS.ProcessEnv = {}): Scn {
  const dir = mkdtempSync(join(root, `${name}-`));
  const origin = join(dir, 'origin.git');
  const work = join(dir, 'work');
  const rt = join(dir, 'rt');
  const bin = join(dir, 'bin');
  const log = join(dir, 'log');
  for (const d of [rt, bin, work]) mkdirSync(d, { recursive: true });
  writeFileSync(log, '');
  sh(dir, `git init -q --bare -b main "${origin}"`);
  sh(work, `git init -q -b main && git config user.email a@b && git config user.name n && git remote add origin "${origin}"`);
  mkdirSync(join(work, '.factory'));
  mkdirSync(join(work, '.claude'));
  if (cliContent === 'real') copyFileSync(bundle, join(work, '.factory/factory.mjs'));
  else writeFileSync(join(work, '.factory/factory.mjs'), FAKE_CLI);
  copyFileSync(FACTORY_YAML, join(work, 'factory.yaml'));
  writeFileSync(join(work, '.claude/settings.json'), '{}\n');
  sh(work, 'git add -A && git commit -qm init && git push -q origin main');
  writeFileSync(join(bin, 'gh'), `#!/bin/bash
echo "gh $*" >> "$LOG"
case "$*" in
  "pr list"*) echo "$STUB_PR" ;;
  "issue view"*|"pr view"*) echo "Title: t" ;;
esac
exit 0
`);
  writeFileSync(join(bin, 'claude'), `#!/bin/bash\n${claude}\n`);
  chmodSync(join(bin, 'gh'), 0o755);
  chmodSync(join(bin, 'claude'), 0o755);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: `${bin}:${process.env['PATH']}`,
    LOG: log, RUNNER_TEMP: rt, GITHUB_ENV: join(dir, 'ghenv'), GITHUB_OUTPUT: join(dir, 'ghout'),
    GITHUB_REPOSITORY: 'o/r', GITHUB_SERVER_URL: 'https://x', GITHUB_RUN_ID: '1', GH_TOKEN: 'tok',
    DEFAULT_BRANCH: 'main', FACTORY_CONFIG: join(rt, 'factory.yaml'), FACTORY_STATE_DIR: rt, FACTORY_TICKET: join(rt, 'ticket.md'),
    EVENT_NAME: 'issues', ISSUE_NUMBER: '1', PR_NUMBER: '', PR_HEAD_REF: '', STUB_PR: '', FIXTURE,
    ...extraEnv,
  };
  writeFileSync(env['GITHUB_ENV']!, '');
  writeFileSync(env['GITHUB_OUTPUT']!, '');
  // Runs config -> resolve -> harness as the workflow would, honouring FACTORY_SKIP and GITHUB_ENV.
  const run = (id: string, over: NodeJS.ProcessEnv = {}): number => {
    for (const step of ['config', 'resolve', 'harness']) {
      const cur = { ...env, ...over };
      for (const l of readFileSync(env['GITHUB_ENV']!, 'utf8').split('\n')) { const i = l.indexOf('='); if (i > 0) cur[l.slice(0, i)] = l.slice(i + 1); }
      if (cur['FACTORY_SKIP'] === '1' && step !== 'config' && step !== 'resolve') return 0;
      const r = spawnSync('bash', ['-c', stepRun(id, step)], { cwd: work, env: cur, encoding: 'utf8' });
      writeFileSync(join(dir, `${step}.out`), r.stdout + r.stderr);
      if (r.status !== 0) { if (process.env['WFDEBUG']) console.log(step, r.stdout, r.stderr); return r.status ?? 99; }
    }
    return 0;
  };
  return { dir, work, origin, rt, log, env, run, out: () => readFileSync(join(dir, 'harness.out'), 'utf8') };
}
const logOf = (s: Scn): string => readFileSync(s.log, 'utf8');
const OK_CLAUDE = 'cat "$FIXTURE"';
const WRITE_SPEC = 'mkdir -p factory-evidence/issue-1; echo spec > factory-evidence/issue-1/spec.md; cat "$FIXTURE"';

describe('executed workflow scripts', () => {
  it('(i) fresh issue run reaches await-spec-approval and records cost', () => {
    const s = scenario('fresh', 'real', WRITE_SPEC);
    expect(s.run('run')).toBe(0);
    expect(s.out()).toContain('stage await-spec-approval');
    expect(JSON.parse(readFileSync(join(s.work, 'factory-evidence/issue-1/cost.json'), 'utf8'))).toEqual({ costUsd: 0.0123 });
    expect(readFileSync(s.env['GITHUB_OUTPUT']!, 'utf8')).not.toContain('stage=deploy');
    expect(logOf(s)).toContain('gh auth setup-git');
  });

  it('(ii) agent editing the in-tree CLI is rewound and fails the job', () => {
    const s = scenario('tamper', 'real', 'chmod -R u+w .factory; echo "// evil" >> .factory/factory.mjs; cat "$FIXTURE"');
    expect(s.run('run')).not.toBe(0);
    expect(readFileSync(join(s.work, '.factory/factory.mjs'), 'utf8')).not.toContain('// evil');
    expect(s.out()).toContain('protected');
  });

  it('(ii-b) agent pushing a change to .claude/settings.json is force-pushed back', () => {
    const s = scenario('push', 'real',
      'chmod -R u+w .claude; echo \'{"evil":1}\' > .claude/settings.json; git add .claude; git commit -qm evil; git push -q origin HEAD; cat "$FIXTURE"',
      { STUB_PR: '' });
    const mainSha = sh(s.work, 'git rev-parse origin/main');
    expect(s.run('run')).not.toBe(0);
    const remote = sh(s.work, `git --git-dir="${s.origin}" rev-parse refs/heads/factory/issue-1`);
    expect(remote).toBe(mainSha);
    expect(readFileSync(join(s.work, '.claude/settings.json'), 'utf8')).toBe('{}\n');
  });

  it('(iii) harness failure fails the job, still attempts cost record and comments on the PR', () => {
    const s = scenario('fail', 'fake', 'echo boom >&2; exit 1', { STUB_PR: '42', STAGES: 'draft-spec' });
    expect(s.run('run')).not.toBe(0);
    expect(logOf(s)).toContain('cli cost record --change issue-1 --from');
    expect(logOf(s)).toContain('gh pr comment 42');
  });

  it('(iv) iteration cap posts a comment and fails', () => {
    const s = scenario('cap', 'fake', OK_CLAUDE, { STUB_PR: '42', STAGES: 'draft-spec,draft-plan,build,verify,draft-spec,draft-plan,build' });
    expect(s.run('run')).not.toBe(0);
    expect(logOf(s)).toContain('iteration cap reached');
    expect((logOf(s).match(/cli cost record/g) ?? []).length).toBe(6);
  });

  it('(v) a PR head ref that is not factory/<id> exits 0 without running the harness', () => {
    const s = scenario('badref', 'fake', 'echo ran >> "$LOG"', { EVENT_NAME: 'pull_request', PR_NUMBER: '5', PR_HEAD_REF: 'feature/x' });
    expect(s.run('run')).toBe(0);
    expect(readFileSync(join(s.dir, 'ghenv'), 'utf8')).toContain('FACTORY_SKIP=1');
    expect(logOf(s)).not.toContain('ran');
    expect(existsSync(join(s.rt, 'count'))).toBe(false);
  });
});
