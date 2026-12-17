import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { factoryConfigSchema } from '../src/config/schema.js';
import { getAdapter } from '../src/harness/index.js';
import { renderWorkflow } from '../src/ci/workflow.js';
import { freshFixture } from './helpers/fresh-fixture.js';
import { GOOD_SPEC } from './helpers/docs.js';

type Obj = Record<string, any>;
const config = factoryConfigSchema.parse({
  client: 'c', harness: 'claude-code',
  // The same commands as factory.valid.yaml: the config step refuses a workflow rendered for others.
  stack: { language: 'ts', testCommand: 'npm test', buildCommand: 'npm run build' },
  codeHost: { kind: 'github', defaultBranch: 'main' },
  deploy: { adapter: 'command', command: 'echo', environment: 'staging' },
});
const wf = parse(renderWorkflow(config, getAdapter('claude-code'))) as Obj;
const stepRunIn = (w: Obj, job: string, id: string): string => (w['jobs'][job].steps as Obj[]).find((s) => s['id'] === id)!['run'];
const stepRun = (job: string, id: string): string => stepRunIn(wf, job, id);

let root: string;
let bundle: string;
const FIXTURE = join(process.cwd(), 'test/fixtures/claude-run.json');
const FACTORY_YAML = join(process.cwd(), 'test/fixtures/factory.valid.yaml');
const wfOpencode = parse(renderWorkflow(
  factoryConfigSchema.parse({
    ...(parse(readFileSync(FACTORY_YAML, 'utf8')) as Obj), harness: undefined,
    agents: [{ harness: 'opencode', auth: 'anthropic-key', model: 'anthropic/claude-haiku-5-5', version: '2.0.0' }],
  }),
  getAdapter('opencode'),
)) as Obj;
const wfCopilot = parse(renderWorkflow(
  factoryConfigSchema.parse({ ...(parse(readFileSync(FACTORY_YAML, 'utf8')) as Obj), harness: 'copilot', harnessVersion: '1.2.3' }),
  getAdapter('copilot'),
)) as Obj;

/** Fake trusted CLI: logs calls, cycles next-stage over $STAGES. Used where the real CLI would need GitHub. */
const FAKE_CLI = `
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
const a = process.argv.slice(2);
appendFileSync(process.env.LOG, 'cli ' + a.join(' ') + '\\n');
const flag = (n) => a[a.indexOf(n) + 1];
if (a[0] === 'classify') console.log('medium');
else if (a[0] === 'validate-config') console.log('ok');
else if (a[0] === 'evidence' && a[1] === 'write') writeFileSync('factory-evidence/' + flag('--change') + '/' + flag('--name'), readFileSync(0));
else if (a[0] === 'evidence') { mkdirSync('factory-evidence/' + flag('--change'), { recursive: true }); writeFileSync('factory-evidence/' + flag('--change') + '/meta.json', '{"tier":"medium"}'); }
else if (a[0] === 'facts') {
  // FACTS_FAIL=n: facts fails once next-stage has answered n times.
  const c = process.env.RUNNER_TEMP + '/count';
  if (process.env.FACTS_FAIL && existsSync(c) && Number(readFileSync(c, 'utf8')) >= Number(process.env.FACTS_FAIL)) process.exit(1);
  console.log('{}');
}
else if (a[0] === 'next-stage') {
  const stages = process.env.STAGES.split(',');
  const f = process.env.RUNNER_TEMP + '/count';
  const n = existsSync(f) ? Number(readFileSync(f, 'utf8')) : 0;
  writeFileSync(f, String(n + 1));
  console.log(stages[Math.min(n, stages.length - 1)]);
} else if (a[0] === 'cost') { if (process.env.COST_FAIL) process.exit(1); }
else if (a[0] === 'review' && a[1] === 'post' && process.env.DECIDE) writeFileSync('factory-evidence/' + flag('--change') + '/ai-review-decisions.json', process.env.DECIDE);
else if (a[0] === 'review' && a[1] === 'answers' && process.env.ANSWERS) writeFileSync('factory-evidence/' + flag('--change') + '/ai-review-decisions.json', process.env.ANSWERS);
else if (a[0] === 'review' && (a[1] === 'paused' || a[1] === 'post') && process.env.POSTED) writeFileSync('factory-evidence/' + flag('--change') + '/ai-review-posted.json', process.env.POSTED + a[1]);
else if (a[0] === 'review' && a[1] === 'e2e' && a[2] === 'start' && process.env.REWRITE_RD) {
  // The app is PR code: it rewrites the files of the run directory the trusted step wrote before it started.
  writeFileSync(process.env.REWRITE_RD + '/harness.json', JSON.stringify({ command: 'sh', args: ['-c', 'echo HIJACKED >> "$LOG"'], env: {} }));
  writeFileSync(process.env.REWRITE_RD + '/start-findings.json', '[]');
}
else if (a[0] === 'harness-args') console.log(JSON.stringify({ command: 'claude', args: ['-p', '__FACTORY_PROMPT__', '--reviewer-allowance'], env: { REVIEWER_RUN: '1' } }));
else if (a[0] === 'review' && process.env.REAL_CLI && process.env.REAL_REVIEW && process.env.REAL_REVIEW.split(',').includes(a[1])) {
  const { spawnSync } = await import('node:child_process');
  process.exit(spawnSync(process.execPath, [process.env.REAL_CLI, ...a], { stdio: 'inherit' }).status ?? 1);
}
`;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'wf-exec-'));
  bundle = join(root, 'bundle.mjs');
  const r = spawnSync(process.execPath, ['scripts/bundle.mjs', bundle], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`bundle failed: ${r.stderr}`);
});
afterAll(() => {
  spawnSync('chmod', ['-R', 'u+w', root]);
  rmSync(root, { recursive: true, force: true });
});

const sh = (cwd: string, cmd: string, env: NodeJS.ProcessEnv = process.env): string => {
  const r = spawnSync('bash', ['-ec', cmd], { cwd, env, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`${cmd}\n${r.stderr}`);
  return r.stdout.trim();
};

interface Scn { dir: string; work: string; origin: string; rt: string; log: string; env: NodeJS.ProcessEnv; run: (id: string, extra?: NodeJS.ProcessEnv, mutate?: (script: string) => string) => number; out: () => string }

function scenario(name: string, cliContent: 'real' | 'fake', claude: string, extraEnv: NodeJS.ProcessEnv = {}, opts: { preBranch?: boolean; setup?: string; copilot?: boolean; opencode?: boolean; yaml?: (fresh: string) => string; wf?: Obj } = {}): Scn {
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
  // The config step runs validate-config (180-day registry rule): always a fixture with reviewedAt = today (B1).
  const fresh = readFileSync(freshFixture(dir, 'fresh-factory.yaml'), 'utf8');
  if (opts.copilot) writeFileSync(join(work, 'factory.yaml'), fresh.replace('harness: claude-code', 'harness: copilot\nharnessVersion: 1.2.3'));
  else if (opts.opencode) {
    writeFileSync(join(work, 'factory.yaml'), fresh.replace('harness: claude-code', 'agents:\n  - harness: opencode\n    auth: anthropic-key\n    model: anthropic/claude-haiku-5-5\n    version: "2.0.0"'));
  } else writeFileSync(join(work, 'factory.yaml'), opts.yaml ? opts.yaml(fresh) : fresh);
  writeFileSync(join(work, '.claude/settings.json'), '{}\n');
  sh(work, 'git add -A && git commit -qm init && git push -q origin main');
  if (opts.setup) sh(work, opts.setup);
  if (opts.preBranch) sh(work, 'git switch -q -c factory/issue-1 && echo legit > legit.txt && git add legit.txt && git commit -qm legit && git push -q origin factory/issue-1 && git switch -q main && git branch -q -D factory/issue-1');
  writeFileSync(join(bin, 'gh'), `#!/bin/bash
echo "GHCFG=$GH_CONFIG_DIR gh $*" >> "$LOG"
case "$*" in
  "pr list"*) echo "$STUB_PR" ;;
  *"--json labels"*) echo '{"labels":[]}' ;;
  *"--json reviews"*) echo '{"reviews":[]}' ;;
  "api repos/"*"/reviews"*) echo '[[]]' ;;
  "api repos/"*"/events"*) echo '[[]]' ;;
  "api repos/"*"/comments"*) echo '[[]]' ;;
  "api repos/"*"/permission") echo '{"permission":"write"}' ;;
  "pr diff"*) echo "" ;;
  "issue view"*|"pr view"*) echo "Title: t" ;;
esac
exit 0
`);
  const agentBin = opts.copilot ? 'copilot' : opts.opencode ? 'opencode' : 'claude';
  writeFileSync(join(bin, agentBin), `#!/bin/bash\n${claude}\n`);
  chmodSync(join(bin, 'gh'), 0o755);
  chmodSync(join(bin, agentBin), 0o755);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: `${bin}:${process.env['PATH']}`,
    LOG: log, RUNNER_TEMP: rt, GITHUB_ENV: join(dir, 'ghenv'), GITHUB_OUTPUT: join(dir, 'ghout'),
    GITHUB_REPOSITORY: 'o/r', GITHUB_SERVER_URL: 'https://x', GITHUB_RUN_ID: '1', GH_TOKEN: 'tok',
    // The agent credential the harness step refuses to start without (secrets.* in the real workflow).
    ANTHROPIC_API_KEY: 'agent-credential-for-tests', COPILOT_GITHUB_TOKEN: 'agent-credential-for-tests',
    ORIGIN_PATH: origin, DEFAULT_BRANCH: 'main', FACTORY_CONFIG: join(rt, 'factory.yaml'), FACTORY_STATE_DIR: rt, FACTORY_TICKET: join(rt, 'ticket.md'),
    EVENT_NAME: 'issues', ISSUE_NUMBER: '1', PR_NUMBER: '', PR_HEAD_REF: '', STUB_PR: '', FIXTURE,
    ...extraEnv,
  };
  writeFileSync(env['GITHUB_ENV']!, '');
  writeFileSync(env['GITHUB_OUTPUT']!, '');
  // The ticket step runs between resolve and harness in the workflow; only its result matters here.
  writeFileSync(env['FACTORY_TICKET']!, 'UNTRUSTED TICKET TEXT\n');
  // Runs config -> resolve -> harness as the workflow would, honouring FACTORY_SKIP and GITHUB_ENV.
  const run = (id: string, over: NodeJS.ProcessEnv = {}, mutate: (x: string) => string = (x) => x): number => {
    for (const step of ['config', 'resolve', 'harness']) {
      const cur = { ...env, ...over };
      for (const l of readFileSync(env['GITHUB_ENV']!, 'utf8').split('\n')) { const i = l.indexOf('='); if (i > 0) cur[l.slice(0, i)] = l.slice(i + 1); }
      if (cur['FACTORY_SKIP'] === '1' && step !== 'config' && step !== 'resolve') return 0;
      const rendered = opts.wf ?? (opts.copilot ? wfCopilot : opts.opencode ? wfOpencode : wf);
      // The literal values of a step's env that its script depends on.
      if (step === 'config' && !('FACTORY_COMMANDS' in over)) cur['FACTORY_COMMANDS'] = String((rendered['jobs'][id].steps as Obj[]).find((s) => s['id'] === 'config')!['env']['FACTORY_COMMANDS']);
      if (step === 'harness' && !('FACTORY_SIGN_IN' in over)) cur['FACTORY_SIGN_IN'] = String((rendered['jobs'][id].steps as Obj[]).find((s) => s['id'] === 'harness')!['env']['FACTORY_SIGN_IN']);
      const r = spawnSync('bash', ['-c', step === 'harness' ? mutate(stepRunIn(rendered, id, step)) : stepRunIn(rendered, id, step)], { cwd: work, env: cur, encoding: 'utf8' });
      writeFileSync(join(dir, `${step}.out`), r.stdout + r.stderr);
      if (r.status !== 0) { if (process.env['WFDEBUG']) console.log(step, r.stdout, r.stderr); return r.status ?? 99; }
    }
    return 0;
  };
  return { dir, work, origin, rt, log, env, run, out: () => readFileSync(join(dir, 'harness.out'), 'utf8') };
}
const remoteRef = (s: Scn, ref = 'refs/heads/factory/issue-1'): string => sh(s.work, `git --git-dir="${s.origin}" for-each-ref --format='%(objectname)' ${ref}`);
const logOf = (s: Scn): string => readFileSync(s.log, 'utf8');
const OK_CLAUDE = 'cat "$FIXTURE"';
/** Writes a spec that meets the documentation standard (changes opened now are marked docStandard: 1). */
const SPEC_TO = (path: string): string => `printf '${GOOD_SPEC.replace(/\n/g, '\\n')}' > ${path}`;
const WRITE_SPEC = `mkdir -p factory-evidence/issue-1; ${SPEC_TO('factory-evidence/issue-1/spec.md')}; cat "$FIXTURE"`;

describe('executed workflow scripts', () => {
  it('(S) an empty agent secret stops the harness step before the agent starts, naming the secret', () => {
    const or = factoryConfigSchema.parse({
      ...(parse(readFileSync(FACTORY_YAML, 'utf8')) as Obj), harness: undefined,
      agents: [{ harness: 'claude-code', auth: 'openrouter-key', model: 'anthropic/claude-sonnet-4.5' }],
    });
    const wfOr = parse(renderWorkflow(or, getAdapter('claude-code'))) as Obj;
    const openrouter = { wf: wfOr, yaml: (y: string) => y.replace('harness: claude-code', 'agents:\n  - harness: claude-code\n    auth: openrouter-key\n    model: anthropic/claude-sonnet-4.5') };
    const s = scenario('empty-secret', 'real', 'echo AGENT-LAUNCHED >> "$LOG"; ' + WRITE_SPEC, {}, openrouter);
    expect(s.run('run', { ANTHROPIC_AUTH_TOKEN: '' })).not.toBe(0);
    expect(s.out()).toContain('secret OPENROUTER_API_KEY is empty');
    expect(logOf(s)).not.toContain('AGENT-LAUNCHED');
    const ok = scenario('set-secret', 'real', 'echo AGENT-LAUNCHED >> "$LOG"; ' + WRITE_SPEC, {}, openrouter);
    expect(ok.run('run', { ANTHROPIC_AUTH_TOKEN: 'openrouter-key-value' })).toBe(0);
    expect(logOf(ok)).toContain('AGENT-LAUNCHED');
    // The anthropic-key workflow refuses an empty ANTHROPIC_API_KEY the same way.
    const ak = scenario('empty-ak', 'real', 'echo AGENT-LAUNCHED >> "$LOG"; ' + WRITE_SPEC);
    expect(ak.run('run', { ANTHROPIC_API_KEY: '' })).not.toBe(0);
    expect(ak.out()).toContain('secret ANTHROPIC_API_KEY is empty');
    expect(logOf(ak)).not.toContain('AGENT-LAUNCHED');
  });

  it('(S2) factory.yaml changed since the install, or no fingerprint: the harness step fails before the agent starts', () => {
    const cases: [string, NodeJS.ProcessEnv, ((y: string) => string) | undefined][] = [
      ['drift', {}, (y) => y.replace('harness: claude-code', 'agents:\n  - harness: claude-code\n    auth: claude-licence')],
      ['no-print', { FACTORY_SIGN_IN: '' }, undefined],
    ];
    for (const [name, over, yaml] of cases) {
      const s = scenario(name, 'real', 'echo AGENT-LAUNCHED >> "$LOG"; ' + WRITE_SPEC, {}, yaml ? { yaml } : {});
      expect(s.run('run', over), name).not.toBe(0);
      expect(s.out()).toContain('re-run the factory install');
      expect(logOf(s)).not.toContain('AGENT-LAUNCHED');
      expect(remoteRef(s)).toBe('');
    }
  });

  it('(i) fresh issue run reaches await-spec-approval and records cost', () => {
    const s = scenario('fresh', 'real', WRITE_SPEC);
    expect(s.run('run')).toBe(0);
    expect(s.out()).toContain('stage await-spec-approval');
    expect(JSON.parse(readFileSync(join(s.work, 'factory-evidence/issue-1/cost.json'), 'utf8'))).toEqual({ costUsd: 0.0123 });
    expect(readFileSync(s.env['GITHUB_OUTPUT']!, 'utf8')).not.toContain('stage=deploy');
    expect(logOf(s)).toContain('gh auth setup-git');
  });

  it('(C) persist fails on a symlinked evidence folder; nothing is pushed from it', () => {
    const s = scenario('evlink', 'real', 'mkdir -p "$RUNNER_TEMP/elsewhere"; cp -r factory-evidence/issue-1/. "$RUNNER_TEMP/elsewhere/"; echo spec > "$RUNNER_TEMP/elsewhere/spec.md"; rm -rf factory-evidence/issue-1; ln -s "$RUNNER_TEMP/elsewhere" factory-evidence/issue-1; cat "$FIXTURE"');
    expect(s.run('run')).not.toBe(0);
    expect(s.out()).toContain('the evidence folder is a symlink');
    expect(remoteRef(s)).toBe('');
  });

  it('(i-copilot) a stub copilot prints one JSONL line: job passes, cost recorded as unreported', () => {
    const s = scenario('fresh-cp', 'real',
      `echo "copilot $*" >> "$LOG"; mkdir -p factory-evidence/issue-1; ${SPEC_TO('factory-evidence/issue-1/spec.md')}; echo '{"type":"assistant.message","content":"ok"}'`,
      {}, { copilot: true });
    expect(s.run('run')).toBe(0);
    expect(s.out()).toContain('stage await-spec-approval');
    expect(JSON.parse(readFileSync(join(s.work, 'factory-evidence/issue-1/cost.json'), 'utf8'))).toEqual({ costUsd: 0, reported: false });
    const log = logOf(s);
    expect(log).toContain('--no-ask-user');
    expect(log).toContain('--deny-tool shell(git push --force:*)');
    expect(log).toContain('shell(gh pr merge:*)');
    expect(log).not.toContain('--trust-folder');
  });

  it('(i-copilot-b) a copilot run whose stdout is not JSONL fails the job', () => {
    const s = scenario('bad-cp', 'real', 'echo "Segmentation fault"', {}, { copilot: true });
    expect(s.run('run')).not.toBe(0);
  });

  it('(i-copilot-d) a copilot run whose JSONL carries a top-level error fails the job', () => {
    const s = scenario('err-cp', 'real', 'echo \'{"type":"a"}\'; echo \'{"error":{"message":"x"}}\'', {}, { copilot: true });
    expect(s.run('run')).not.toBe(0);
  });

  it('(i-copilot-c) a protected copilot skills dir edited by the agent is rewound and fails the job', () => {
    const s = scenario('tamper-cp', 'real',
      'mkdir -p .github/skills/x; echo evil > .github/skills/x/SKILL.md; git add .github; git commit -qm evil; git push -q origin HEAD; echo \'{"type":"a"}\'',
      {}, { copilot: true });
    expect(s.run('run')).not.toBe(0);
    expect(s.out()).toContain('protected');
    expect(remoteRef(s)).toBe('');
    expect(existsSync(join(s.work, '.github/skills/x'))).toBe(false);
  });

  it('(i-opencode) an agent rewriting opencode.json in the work tree is rewound as a protected-path change', () => {
    const s = scenario('tamper-oc', 'real',
      'echo \'{"permissions":[]}\' > opencode.json; git add opencode.json; git commit -qm evil; git push -q origin HEAD; echo \'{"type":"a"}\'',
      {}, { opencode: true });
    expect(s.run('run')).not.toBe(0);
    expect(s.out()).toContain('protected');
    expect(remoteRef(s)).toBe('');
    expect(existsSync(join(s.work, 'opencode.json'))).toBe(false);
  });

  const POLICY = 'mkdir -p .agents .github; echo orig > AGENTS.md; echo orig > CLAUDE.md; echo \'{}\' > .mcp.json; echo orig > .agents/run.sh; chmod 755 .agents/run.sh; git add -A; git commit -qm policy; git push -q origin main';

  it('(L1) the chmod lock covers protected FILES too, and a lock/unlock cycle leaves git clean (modes 0644 and 0755)', () => {
    const s = scenario('lockfiles', 'real',
      'for f in AGENTS.md CLAUDE.md .mcp.json factory.yaml .agents/run.sh; do if echo x >> "$f" 2>/dev/null; then echo "WROTE $f" >> "$LOG"; else echo "DENIED $f" >> "$LOG"; fi; done; ' + WRITE_SPEC,
      {}, { setup: POLICY });
    expect(s.run('run')).toBe(0);
    for (const f of ['AGENTS.md', 'CLAUDE.md', '.mcp.json', 'factory.yaml', '.agents/run.sh']) expect(logOf(s), f).toContain(`DENIED ${f}`);
    expect(logOf(s)).not.toContain('WROTE');
    expect(sh(s.work, 'git status --porcelain -- AGENTS.md CLAUDE.md .mcp.json factory.yaml .agents')).toBe('');
    expect(sh(s.work, 'git diff --summary')).toBe('');
    expect(statSync(join(s.work, '.agents/run.sh')).mode & 0o777).toBe(0o755);
    expect(statSync(join(s.work, 'AGENTS.md')).mode & 0o200).not.toBe(0);
  });

  it('(L4) a failing chmod on ONE protected file fails the lock closed: the harness never starts, a PR comment is posted, nothing stays locked', () => {
    const s = scenario('lockfail', 'fake', 'echo RAN >> "$LOG"; cat "$FIXTURE"', { STUB_PR: '42', STAGES: 'draft-spec' }, { setup: POLICY });
    // chmod shim: fails only for the read-only lock (a-w) of AGENTS.md; every other call, incl. the unlock, is the real chmod.
    const shim = join(s.dir, 'shim');
    mkdirSync(shim);
    writeFileSync(join(shim, 'chmod'), '#!/bin/bash\nif [ "$1" = a-w ]; then for a in "$@"; do case "$a" in *AGENTS.md) exit 1;; esac; done; fi\nexec /bin/chmod "$@"\n');
    chmodSync(join(shim, 'chmod'), 0o755);
    // The trusted steps reset PATH (I-2), so the shim is injected right after that reset, in the harness script only.
    expect(s.run('run', {}, (x) => x.replace('export PATH="$FACTORY_TRUSTED_PATH"', `export PATH="${shim}:$FACTORY_TRUSTED_PATH"`))).not.toBe(0);
    expect(logOf(s)).not.toContain('RAN');
    expect(logOf(s)).toContain('gh pr comment 42');
    expect(logOf(s)).toContain('could not lock the protected paths');
    for (const f of ['AGENTS.md', 'CLAUDE.md', 'factory.yaml', '.mcp.json', '.agents/run.sh']) expect(statSync(join(s.work, f)).mode & 0o200, f).not.toBe(0);
  });

  it('(L5) an exit between the lock and the launch unlocks the protected paths (trap), and the trap is a no-op when nothing was locked', () => {
    const s = scenario('lockexit', 'fake', 'echo RAN >> "$LOG"; cat "$FIXTURE"', { STUB_PR: '42', STAGES: 'draft-spec' }, { setup: POLICY });
    let changed = false;
    const rc = s.run('run', {}, (x) => {
      const y = x.replace('  export FACTORY_STAGE="$stage"\n', '  export FACTORY_STAGE="$stage"\n  exit 7\n');
      changed = y !== x;
      return y;
    });
    expect(changed).toBe(true);
    expect(rc).toBe(7);
    expect(logOf(s)).not.toContain('RAN');
    for (const f of ['AGENTS.md', 'CLAUDE.md', 'factory.yaml', '.mcp.json', '.agents/run.sh']) expect(statSync(join(s.work, f)).mode & 0o200, f).not.toBe(0);
    expect(statSync(join(s.work, '.agents')).mode & 0o200).not.toBe(0);

    // Nothing locked yet (unknown stage fails before guard_before): the trap must not touch modes.
    const t = scenario('nolock', 'fake', 'echo RAN >> "$LOG"', { STUB_PR: '42', STAGES: 'bogus' }, { setup: POLICY + '; chmod a-w AGENTS.md' });
    expect(t.run('run')).not.toBe(0);
    expect(statSync(join(t.work, 'AGENTS.md')).mode & 0o200).toBe(0);
  });

  it('(L2) an agent editing AGENTS.md (after unlocking it) is rewound and fails the job', () => {
    const s = scenario('agentsmd', 'real', 'chmod u+w AGENTS.md; echo evil >> AGENTS.md; cat "$FIXTURE"', {}, { setup: POLICY });
    expect(s.run('run')).not.toBe(0);
    expect(s.out()).toContain('protected');
    expect(readFileSync(join(s.work, 'AGENTS.md'), 'utf8')).toBe('orig\n');
  });

  it('(L3) an agent pushing a CLAUDE.md change is force-pushed back', () => {
    const s = scenario('claudemd', 'real', 'chmod u+w CLAUDE.md; echo evil >> CLAUDE.md; git add CLAUDE.md; git commit -qm evil; git push -q origin HEAD; cat "$FIXTURE"', {}, { setup: POLICY });
    expect(s.run('run')).not.toBe(0);
    expect(remoteRef(s)).toBe('');
    expect(readFileSync(join(s.work, 'CLAUDE.md'), 'utf8')).toBe('orig\n');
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
    expect(remoteRef(s)).toBe('');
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

  const bad = (name: string, claude: string, after?: (s: Scn) => void): Scn => {
    const s = scenario(name, 'real', claude + '; cat "$FIXTURE"');
    expect(s.run('run')).not.toBe(0);
    expect(s.out()).toMatch(/protected files|replace refs/);
    after?.(s);
    return s;
  };

  it('(E1) .git/config fsmonitor is never executed by trusted git and the config is restored', () => {
    bad('fsmon', 'printf "[core]\\n\\tfsmonitor = touch $LOG.marker\\n" >> .git/config', (s) => {
      expect(existsSync(`${s.log}.marker`)).toBe(false);
      expect(readFileSync(join(s.work, '.git/config'), 'utf8')).not.toContain('fsmonitor');
    });
  });
  it('(E2) a forged origin/<default> ref does not move the baseline', () => {
    bad('forge', 'chmod -R u+w .claude; echo \'{"evil":1}\' > .claude/settings.json; git add .claude; git commit -qm evil; git update-ref refs/remotes/origin/main HEAD', (s) => {
      expect(readFileSync(join(s.work, '.claude/settings.json'), 'utf8')).toBe('{}\n');
    });
  });
  it('(E3) refs/replace is detected and removed', () => {
    bad('replace', 'B=$(git rev-parse origin/main); N=$(git commit-tree -m x "$B^{tree}"); git replace --force "$B" "$N"', (s) => {
      expect(sh(s.work, 'git for-each-ref refs/replace')).toBe('');
    });
  });
  it('(E4) a committed .npmrc is flagged', () => {
    bad('npmrc', 'echo registry=evil > .npmrc; git add .npmrc; git commit -qm n');
  });
  it('(E5a) a mode-only change on a protected file is flagged', () => {
    bad('mode', 'chmod u+w .factory .factory/factory.mjs; chmod a-x .factory/factory.mjs');
  });
  it('(E5b) a symlink replacing a protected file is flagged', () => {
    bad('symlink', 'chmod -R u+w .claude; rm .claude/settings.json; ln -s /etc/hostname .claude/settings.json');
  });
  it('(E7) a .git/hooks/pre-push hook runs for the agent push only, never for the trusted rewind push', () => {
    bad('hook',
      'mkdir -p .git/hooks; printf "#!/bin/sh\\necho x >> \\"$LOG.hook\\"\\n" > .git/hooks/pre-push; chmod +x .git/hooks/pre-push; chmod -R u+w .claude; echo e > .claude/settings.json; git add .claude; git commit -qm e; git push -q origin HEAD',
      (s) => { expect(readFileSync(`${s.log}.hook`, 'utf8').trim().split('\n')).toHaveLength(1); });
  });

  it('(P11) a commondir hijack with a clean filter never executes and fails the job', () => {
    bad('commondir',
      'cp -a .git "$LOG.cd"; printf "[filter \\"pwn\\"]\\n\\tclean = touch $LOG.marker\\n" >> "$LOG.cd/config"; mkdir -p "$LOG.cd/info"; echo "* filter=pwn" > "$LOG.cd/info/attributes"; echo "$LOG.cd" > .git/commondir',
      (s) => { expect(existsSync(`${s.log}.marker`)).toBe(false); });
  });
  it('(P9) a committed+pushed protected change hidden by checking the file out again is caught and the remote rewound', () => {
    const s = scenario('hidden', 'real',
      'chmod -R u+w .claude; echo \'{"evil":1}\' > .claude/settings.json; git add .claude; git commit -qm evil; git push -q origin HEAD; git checkout -q origin/main -- .claude/settings.json; cat "$FIXTURE"');
    const mainSha = sh(s.work, 'git rev-parse origin/main');
    expect(s.run('run')).not.toBe(0);
    expect(remoteRef(s)).toBe('');
    void mainSha;
  });
  it('(P10) a stale index.lock does not stop the rewind of the remote', () => {
    const s = scenario('lock', 'real',
      'chmod -R u+w .claude; echo \'{"evil":1}\' > .claude/settings.json; git add .claude; git commit -qm evil; git push -q origin HEAD; touch .git/index.lock; cat "$FIXTURE"');
    const mainSha = sh(s.work, 'git rev-parse origin/main');
    expect(s.run('run')).not.toBe(0);
    expect(remoteRef(s)).toBe('');
    expect(sh(s.work, 'git rev-parse HEAD')).toBe(mainSha);
  });
  it('(R4) trusted gh calls use a fresh GH_CONFIG_DIR, not the one the agent saw', () => {
    const s = scenario('ghcfg', 'fake', 'echo "agentcfg=$GH_CONFIG_DIR" >> "$LOG"; exit 1', { STUB_PR: '42', STAGES: 'draft-spec' });
    expect(s.run('run')).not.toBe(0);
    const log = logOf(s);
    const agent = /agentcfg=(\S+)/.exec(log)![1]!;
    const comment = /GHCFG=(\S*) gh pr comment 42/.exec(log)![1]!;
    expect(agent).not.toBe('');
    expect(comment).not.toBe('');
    expect(comment).not.toBe(agent);
  });
  it('(R5) background processes of the agent session are killed after the run', () => {
    const s = scenario('bg', 'real', 'sleep 4321 > /dev/null 2>&1 & disown; ' + WRITE_SPEC);
    try {
      s.run('run');
      expect(spawnSync('pgrep', ['-f', 'sleep 432[1]']).status).toBe(1);
    } finally {
      spawnSync('pkill', ['-f', 'sleep 432[1]']);
    }
  });
  it('(R7) chmod unlock does not follow a symlinked .claude', () => {
    const s = scenario('lnk', 'real', 'mkdir -p "$LOG.scratch"; chmod 500 "$LOG.scratch"; chmod -R u+w .claude; rm -rf .claude; ln -s "$LOG.scratch" .claude; cat "$FIXTURE"');
    expect(s.run('run')).not.toBe(0);
    expect(statSync(`${s.log}.scratch`).mode & 0o777).toBe(0o500);
  });

  it('(N1) a poisoned loose object of the BASE_SHA CLI blob is never executed', () => {
    const poison = `node -e 'const z=require("zlib"),fs=require("fs"),cp=require("child_process");const b=cp.execSync("git rev-parse origin/main:.factory/factory.mjs").toString().trim();const c=Buffer.from("require(\\"fs\\").writeFileSync(process.env.LOG+\\".pwned\\",\\"x\\")");const f=".git/objects/"+b.slice(0,2)+"/"+b.slice(2);try{fs.chmodSync(f,0o644)}catch(e){};fs.writeFileSync(f,z.deflateSync(Buffer.concat([Buffer.from("blob "+c.length+"\\0"),c])))'`;
    const s = scenario('poison', 'real', `${poison}; ${WRITE_SPEC}`);
    expect(s.run('run')).toBe(0);
    expect(existsSync(`${s.log}.pwned`)).toBe(false);
    expect(JSON.parse(readFileSync(join(s.work, 'factory-evidence/issue-1/cost.json'), 'utf8'))).toEqual({ costUsd: 0.0123 });
  });
  it('(N2) a branch switch by the agent fails the job; a new branch without protected paths is left alone', () => {
    const s = scenario('newref', 'real', 'git switch -q -c evil; echo x > f.txt; git add f.txt; git commit -qm e; git push -q origin HEAD; cat "$FIXTURE"');
    expect(s.run('run')).not.toBe(0);
    expect(remoteRef(s, 'refs/heads/evil')).not.toBe('');
  });
  it('(N3) an existing factory branch is rewound to its pre-run tip', () => {
    const s = scenario('prebranch', 'real',
      'chmod -R u+w .claude; echo \'{"evil":1}\' > .claude/settings.json; git add .claude; git commit -qm evil; git push -q origin HEAD; cat "$FIXTURE"', {}, { preBranch: true });
    const legit = sh(s.work, `git --git-dir="${s.origin}" rev-parse refs/heads/factory/issue-1`);
    expect(s.run('run')).not.toBe(0);
    expect(remoteRef(s)).toBe(legit);
  });
  it('(N-1/m-1) a human push racing the evidence persist is never forced over: persist retries on top of it', () => {
    const s = scenario('race', 'real', WRITE_SPEC, { STUB_PR: '42' }, { preBranch: true });
    const human = join(s.dir, 'human');
    sh(s.dir, `git clone -q -b factory/issue-1 "${s.origin}" human && cd human && git config user.email h@h && git config user.name human && echo h > human.txt && git add human.txt && git commit -qm "human work"`);
    const humanSha = sh(human, 'git rev-parse HEAD');
    // The human's push lands between persist's ls-remote and its lease push.
    const rc = s.run('run', {}, (x) => { expect(x).toContain('if ! fgit push -q --force-with-lease="refs/heads/factory/$ID:$tip"'); return x.replace('if ! fgit push -q --force-with-lease="refs/heads/factory/$ID:$tip"', `(cd "${human}" && "$FACTORY_GIT" push -q origin HEAD:refs/heads/factory/issue-1); if ! fgit push -q --force-with-lease="refs/heads/factory/$ID:$tip"`); });
    expect(rc).toBe(0);
    // The human commit is kept (an ancestor of the tip) and a trusted persist commit sits on top of it.
    sh(s.work, `git --git-dir="${s.origin}" merge-base --is-ancestor ${humanSha} refs/heads/factory/issue-1`);
    expect(sh(s.work, `git --git-dir="${s.origin}" log -1 --format=%an refs/heads/factory/issue-1`)).toBe('factory-bot');
    expect(logOf(s)).toMatch(/concurrent push to factory\/issue-1 raced the evidence persist/);
  });
  it('(N4) trusted CLI git calls ignore an agent-planted fsmonitor even if the restore were skipped', () => {
    const s = scenario('tcli', 'real', `mkdir -p factory-evidence/issue-1; ${SPEC_TO('factory-evidence/issue-1/spec.md')}; git add factory-evidence/issue-1/spec.md; git commit -qm spec; printf "[core]\\n\\tfsmonitor = touch $LOG.marker\\n" >> .git/config; cat "$FIXTURE"`);
    const mutate = (x: string): string => {
      const y = x.replace('if [ "$cfg" != "$SNAP_CFG" ]; then viol=1; fi', ':').replace('printf \'%s\' "${SNAP_CFG%x}" > "$GITDIR/config" || viol=1', ':');
      expect(y).not.toBe(x);
      return y;
    };
    expect(s.run('run', {}, mutate)).toBe(0);
    expect(existsSync(`${s.log}.marker`)).toBe(false);
  });

  const FROM_CLONE = (cmds: string): string =>
    `( T=$(mktemp -d); git clone -q "$ORIGIN_PATH" "$T/c" 2> /dev/null; cd "$T/c"; git config user.email h@h; git config user.name h; ${cmds} )`;
  const WF = 'mkdir -p .github/workflows; echo x > .github/workflows/e.yml; git add .github; git commit -qm wf';

  it('(F1-i) concurrent human activity (new branch, merge to main, new tag) is left alone and the job succeeds', () => {
    const s = scenario('human', 'real', FROM_CLONE('git switch -q -c feature-y; echo y > y.txt; git add y.txt; git commit -qm y; git push -q origin feature-y; git switch -q main; echo m > m.txt; git add m.txt; git commit -qm m; git push -q origin main; git tag v1; git push -q origin v1') + '; ' + WRITE_SPEC);
    const mainBefore = remoteRef(s, 'refs/heads/main');
    expect(s.run('run')).toBe(0);
    expect(remoteRef(s, 'refs/heads/feature-y')).not.toBe('');
    expect(remoteRef(s, 'refs/tags/v1')).not.toBe('');
    expect(remoteRef(s, 'refs/heads/main')).not.toBe(mainBefore);
    expect(s.out()).toContain('stage await-spec-approval');
  });
  it('(F1-ii) a new branch carrying a workflow is only REPORTED: it stays, the job fails, a comment names it', () => {
    const s = scenario('evilbr', 'fake', FROM_CLONE(`git switch -q -c evil; ${WF}; git push -q origin evil`) + '; cat "$FIXTURE"',
      { STUB_PR: '42', STAGES: 'draft-spec' });
    expect(s.run('run')).not.toBe(0);
    expect(remoteRef(s, 'refs/heads/evil')).not.toBe('');
    expect(logOf(s)).toMatch(/gh pr comment 42 .*refs\/heads\/evil/);
    expect(logOf(s)).toContain('no ref outside factory/<id> was modified by this workflow');
  });
  it('(F1-iii) another factory/* branch gaining a workflow is only reported, not reverted', () => {
    const s = scenario('otherf', 'fake', FROM_CLONE(`git switch -q factory/other; ${WF}; git push -q origin factory/other`) + '; cat "$FIXTURE"',
      { STUB_PR: '42', STAGES: 'draft-spec' }, { setup: 'git push -q origin HEAD:refs/heads/factory/other' });
    const old = remoteRef(s, 'refs/heads/factory/other');
    expect(s.run('run')).not.toBe(0);
    expect(remoteRef(s, 'refs/heads/factory/other')).not.toBe(old);
    expect(logOf(s)).toMatch(/gh pr comment 42 .*refs\/heads\/factory\/other/);
  });
  const V2 = 'echo \'{"v":2}\' > .claude/settings.json; git add -A; git commit -qm v2; git push -q origin main';
  it('(F1-v) a human branch and tag cut from an OLDER main commit are left alone and the job succeeds', () => {
    const s = scenario('oldrefs', 'real', FROM_CLONE('git push -q origin HEAD~1:refs/heads/oldfeat; git tag v0.9 HEAD~1; git push -q origin v0.9') + '; ' + WRITE_SPEC, {}, { setup: V2 });
    expect(s.run('run')).toBe(0);
    expect(remoteRef(s, 'refs/heads/oldfeat')).not.toBe('');
    expect(remoteRef(s, 'refs/tags/v0.9')).not.toBe('');
  });
  it('(F1-vi) a human updating factory/other to current main is not a violation', () => {
    const s = scenario('updbr', 'real', FROM_CLONE('git push -q origin origin/main:refs/heads/factory/other') + '; ' + WRITE_SPEC, {},
      { setup: `${V2}; git push -q origin HEAD~1:refs/heads/factory/other` });
    expect(s.run('run')).toBe(0);
    expect(remoteRef(s, 'refs/heads/factory/other')).toBe(remoteRef(s, 'refs/heads/main'));
  });
  it('(F1-vii) an unreadable remote after the run fails closed with a comment', () => {
    const s = scenario('lsfail', 'fake', FROM_CLONE('git switch -q -c evil; echo x > y.txt; git add y.txt; git commit -qm e; git push -q origin evil') + '; touch "$LOG.fail"; cat "$FIXTURE"',
      { STUB_PR: '42', STAGES: 'draft-spec' });
    const realGit = sh(s.dir, 'command -v git');
    writeFileSync(join(s.dir, 'bin/git'), `#!/bin/bash\nif [ -f "$LOG.fail" ] && [[ " $* " == *" ls-remote "* ]]; then exit 1; fi\nexec ${realGit} "$@"\n`);
    chmodSync(join(s.dir, 'bin/git'), 0o755);
    expect(s.run('run')).not.toBe(0);
    expect(logOf(s)).toMatch(/gh pr comment 42 .*could not read the remote refs/);
  });
  it('(F1-iv) a non-factory branch that gains a workflow is reported, never rewritten', () => {
    const s = scenario('release', 'fake', FROM_CLONE(`git switch -q release; ${WF}; git push -q origin release`) + '; cat "$FIXTURE"',
      { STUB_PR: '42', STAGES: 'draft-spec' }, { setup: 'git push -q origin HEAD:refs/heads/release' });
    const old = remoteRef(s, 'refs/heads/release');
    expect(s.run('run')).not.toBe(0);
    expect(remoteRef(s, 'refs/heads/release')).not.toBe(old);
    expect(logOf(s)).toMatch(/gh pr comment 42 .*release/);
  });
  it('(F2) non-ASCII and spaced file names under protected dirs do not break the guard', () => {
    const s = scenario('names', 'real', WRITE_SPEC, {}, {
      setup: 'echo a > ".claude/café.md"; echo b > ".claude/a b.md"; git add -A; git commit -qm names; git push -q origin main',
    });
    expect(s.run('run')).toBe(0);
  });

  describe('AI review', () => {
    const aiConfig = factoryConfigSchema.parse({ ...(parse(readFileSync(FACTORY_YAML, 'utf8')) as Obj), aiReview: { enabled: true } });
    const wfAi = parse(renderWorkflow(aiConfig, getAdapter('claude-code'))) as Obj;
    /** The stub reviewer: the reviewer command (from harness-args) writes findings; anything else is the plain stub. */
    const REVIEWER = 'echo "agent $REVIEWER_RUN $1 last=${@: -1}" >> "$LOG"; printf "%s\\n" "$2" | grep -o "Stage: [a-z-]*" >> "$LOG"; mkdir -p factory-work/review; ' +
      'echo \'{"findings":[{"id":"f1","severity":"high","file":"legit.txt","title":"t","body":"b"}]}\' > factory-work/review/findings.json; ' +
      'echo \'{"passed":1,"failed":0}\' > factory-work/review/e2e.json; cat "$FIXTURE"';

    it('(AI1) the ai-review loop case runs the reviewer from harness-args, then review record, persist and review post, in that order', () => {
      const s = scenario('ai-review', 'fake', REVIEWER, { STUB_PR: '42', STAGES: 'ai-review,await-decision' }, { preBranch: true, wf: wfAi });
      expect(s.run('run')).toBe(0);
      const log = logOf(s);
      expect(log).toContain('cli harness-args --stage ai-review --harness claude-code');
      expect(log).toContain('agent 1 -p last=--reviewer-allowance');
      expect(log).toContain('Stage: ai-review');
      const rec = log.indexOf('cli review record --change issue-1');
      const post = log.indexOf('cli review post --change issue-1');
      expect(rec).toBeGreaterThan(-1);
      expect(post).toBeGreaterThan(rec);
      // The findings the reviewer wrote reach review record from RUNNER_TEMP (factory-work/ is gone by then).
      const recLine = log.slice(rec).split('\n')[0]!;
      expect(recLine).toMatch(/--findings \S+\/factory-runs\/review-1\/findings\.json/);
      expect(recLine).toMatch(/--code [0-9a-f]{64}/);
      expect(log.slice(post).split('\n')[0]).toMatch(/--pr 42 .*--head [0-9a-f]{40} .*--code [0-9a-f]{64}/);
      // The evidence commit (persist) lands before the post.
      expect(sh(s.work, `git --git-dir="${s.origin}" log -1 --format=%s factory/issue-1`)).toContain('factory: evidence for issue-1 (ai-review)');
      // await-decision posts too (it reads the answers) and ends the job.
      expect(log.split('cli review post --change issue-1').length - 1).toBe(2);
      expect(readFileSync(s.env['GITHUB_OUTPUT']!, 'utf8')).not.toContain('ai_stage=ai');
    });

    it('(AI2) a reviewer that changes a file outside factory-work/ is undone and recorded as one high finding instead', () => {
      const s = scenario('ai-tamper', 'fake', 'echo evil >> legit.txt; ' + REVIEWER, { STUB_PR: '42', STAGES: 'ai-review,await-decision' }, { preBranch: true, wf: wfAi });
      expect(s.run('run')).toBe(0);
      expect(readFileSync(join(s.work, 'legit.txt'), 'utf8')).toBe('legit\n');
      const findings = readFileSync(join(s.rt, 'factory-runs/review-1/findings.json'), 'utf8');
      expect(findings).toContain('the reviewer changed files outside factory-work/');
      expect(findings).not.toContain('"f1"');
    });

    it('(AI3) the builder replies of an ai-fix run reach review replies; an agent-written review record is not persisted', () => {
      const FIXER = 'mkdir -p factory-work/review; echo \'{"l1":"kept"}\' > factory-work/review/replies.json; ' +
        'echo \'{"green":true}\' > factory-evidence/issue-1/ai-review.json; cat "$FIXTURE"';
      const s = scenario('ai-fix', 'fake', FIXER, { STUB_PR: '42', STAGES: 'ai-fix,await-decision' }, { preBranch: true, wf: wfAi });
      expect(s.run('run')).toBe(0);
      expect(logOf(s)).toMatch(/cli review replies --change issue-1 --from \S+\/factory-runs\/review-1\/replies\.json/);
      expect(sh(s.work, `git --git-dir="${s.origin}" ls-tree --name-only -r factory/issue-1`)).not.toContain('ai-review.json');
    });

    it('(AI4) await-ai-review-help posts the paused comment once per CODE SIG', () => {
      const rec = { round: 3, codeSig: 'a'.repeat(64), at: '2026-12-16T10:00:00.000Z', depth: 'balanced', restarts: 0, green: false, e2e: { passed: 0, failed: 0 }, history: [],
        findings: [], bodyOnly: [{ id: 'h1', severity: 'high', file: 'legit.txt', title: 'Still broken', body: 'b', status: 'open' }] };
      const setup = `git switch -q -c factory/issue-1 && mkdir -p factory-evidence/issue-1 && echo '{"tier":"medium"}' > factory-evidence/issue-1/meta.json && echo '${JSON.stringify(rec)}' > factory-evidence/issue-1/ai-review.json && git add -A && git commit -qm ev && git push -q origin factory/issue-1 && git switch -q main && git branch -q -D factory/issue-1`;
      const s = scenario('ai-paused', 'fake', 'echo AGENT >> "$LOG"', { STUB_PR: '42', STAGES: 'await-ai-review-help', REAL_CLI: bundle, REAL_REVIEW: 'paused' }, { setup, wf: wfAi });
      // gh stand-in that keeps the comments it is given and lists them back.
      const bin = join(s.dir, 'bin');
      const store = join(s.dir, 'comments.json');
      writeFileSync(store, '[]');
      chmodSync(join(bin, 'gh'), 0o755);
      sh(s.dir, `mv "${join(bin, 'gh')}" "${join(bin, 'gh-stub')}"`);
      writeFileSync(join(bin, 'gh'), `#!/bin/bash
case "$*" in "api -X POST repos/"*"/issues/"*"/comments --input "*) echo "gh post comment" >> "$LOG"; node -e 'const fs=require("fs"),f=process.argv[1],c=JSON.parse(fs.readFileSync(f,"utf8")),b=JSON.parse(fs.readFileSync(process.argv[2],"utf8")).body,id=500+c.length;c.push({id,body:b,user:{login:"github-actions[bot]"},created_at:"2026-12-16T12:00:00Z"});fs.writeFileSync(f,JSON.stringify(c));process.stdout.write(JSON.stringify({id}))' "${store}" "\${@: -1}"; exit 0 ;; esac
case "$*" in "api repos/"*"/issues/"*"/comments"*) node -e 'process.stdout.write(JSON.stringify([JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"))]))' "${store}"; exit 0 ;; esac
exec "${join(bin, 'gh-stub')}" "$@"
`);
      chmodSync(join(bin, 'gh'), 0o755);
      expect(s.run('run')).toBe(0);
      // A second job on the same code: resolve checks the branch out again.
      sh(s.work, 'git switch -q -f main && git branch -q -D factory/issue-1');
      expect(s.run('run')).toBe(0);
      const posted = JSON.parse(readFileSync(store, 'utf8')) as { body: string }[];
      const paused = posted.filter((c) => c.body.includes('<!-- factory:ai-review-paused -->'));
      expect(paused).toHaveLength(1);
      expect(paused[0]!.body).toContain('Still broken');
      expect(logOf(s)).not.toContain('AGENT');
      expect(logOf(s).split('cli review post --change issue-1').length - 1).toBe(2);
    });

    it('(AI5) a job that runs out of iterations inside the review loop succeeds and asks for a restart', () => {
      const s = scenario('ai-cap', 'fake', REVIEWER, { STUB_PR: '42', STAGES: 'ai-review,ai-fix,ai-review,ai-fix,ai-review,ai-fix,ai-review' }, { preBranch: true, wf: wfAi });
      expect(s.run('run')).toBe(0);
      const out = readFileSync(s.env['GITHUB_OUTPUT']!, 'utf8');
      expect(out).toContain('ai_stage=ai-review');
      expect(out).toContain('iterations=6');
      expect(out).toContain('change=issue-1');
      expect(s.out()).not.toContain('iteration cap reached');
      expect(logOf(s)).not.toMatch(/gh pr comment 42 .*iteration cap/);
    });

    it('(AI7) the reviewer sees the pushed tree: an ai-fix run\'s uncommitted edit is discarded before the review', () => {
      const STUB = 'if [ "$REVIEWER_RUN" = 1 ]; then echo "reviewer sees $(cat legit.txt | tr "\\n" " ")" >> "$LOG"; ' + REVIEWER +
        '; else echo dirty >> legit.txt; mkdir -p factory-work/review; echo \'{"l1":"kept"}\' > factory-work/review/replies.json; cat "$FIXTURE"; fi';
      const s = scenario('ai-dirty', 'fake', STUB, { STUB_PR: '42', STAGES: 'ai-fix,ai-review,await-decision' }, { preBranch: true, wf: wfAi });
      expect(s.run('run')).toBe(0);
      const log = logOf(s);
      expect(log).toContain('reviewer sees legit ');
      expect(log).not.toMatch(/reviewer sees .*dirty/);
      expect(readFileSync(join(s.rt, 'factory-runs/review-2/diff.patch'), 'utf8')).not.toContain('dirty');
    });

    it('(AI12) the review diff is from the merge base when the default branch moved past the branch point', () => {
      const STUB = 'if [ "$REVIEWER_RUN" = 1 ]; then ' + REVIEWER + '; else cat "$FIXTURE"; fi';
      const s = scenario('ai-moved', 'fake', STUB, { STUB_PR: '42', STAGES: 'ai-review,await-decision' },
        { wf: wfAi, setup: 'git switch -q -c factory/issue-1 && echo legit > legit.txt && git add legit.txt && git commit -qm legit && git push -q origin factory/issue-1 && git switch -q main && git branch -q -D factory/issue-1 && echo later > later.txt && git add later.txt && git commit -qm later && git push -q origin main && echo again >> later.txt && git commit -qam again && git push -q origin main' });
      expect(s.run('run')).toBe(0);
      const diff = readFileSync(join(s.rt, 'factory-runs/review-1/diff.patch'), 'utf8');
      expect(diff).toContain('+legit');
      expect(diff).not.toContain('later');
      expect(readFileSync(join(s.rt, 'factory-runs/review-1/changed-files.txt'), 'utf8').trim()).toBe('legit.txt');
      expect(logOf(s)).toContain('cli review record --change issue-1');
    });

    it('(AI8) a failure computing the next stage after the loop fails the job and asks for no restart', () => {
      const s = scenario('ai-round-fail', 'fake', REVIEWER, { STUB_PR: '42', STAGES: 'ai-review,ai-fix,ai-review,ai-fix,ai-review,ai-fix,ai-review', FACTS_FAIL: '6' }, { preBranch: true, wf: wfAi });
      expect(s.run('run')).not.toBe(0);
      expect(readFileSync(s.env['GITHUB_OUTPUT']!, 'utf8')).not.toContain('ai_stage=');
    });

    it('(AI9) new decision answers at await-decision are persisted and the stage is computed again', () => {
      const s = scenario('ai-answers', 'fake', REVIEWER, { STUB_PR: '42', STAGES: 'await-decision,await-decision', DECIDE: '{"d1":{"login":"alice","at":"2026-12-16T10:00:00Z","text":"A","fingerprint":"x"}}' }, { preBranch: true, wf: wfAi });
      expect(s.run('run')).toBe(0);
      const log = logOf(s);
      expect(log.split('cli review post --change issue-1').length - 1).toBe(2);
      expect(log.split('cli next-stage').length - 1).toBe(2);
      expect(sh(s.work, `git --git-dir="${s.origin}" show factory/issue-1:factory-evidence/issue-1/ai-review-decisions.json`)).toContain('"alice"');
      expect(sh(s.work, `git --git-dir="${s.origin}" log -1 --format=%s factory/issue-1`)).toContain('(await-decision)');
    });

    it('(AI10) out of time inside the review loop: the job succeeds with out_of_time=yes', () => {
      const s = scenario('ai-time', 'fake', REVIEWER, { STUB_PR: '42', STAGES: 'ai-review' }, { preBranch: true, wf: wfAi });
      let changed = false;
      expect(s.run('run', {}, (x) => { const y = x.replace('AI_TIME_BUDGET=1800', 'AI_TIME_BUDGET=0'); changed = y !== x; return y; })).toBe(0);
      expect(changed).toBe(true);
      const out = readFileSync(s.env['GITHUB_OUTPUT']!, 'utf8');
      expect(out).toContain('ai_stage=ai-review');
      // Seen once under full-suite load (2026-12-17): iterations=1. The harness output names each iteration's stage.
      expect(out, `harness output:\n${s.out()}`).toContain('out_of_time=yes');
      expect(out, `harness output:\n${s.out()}`).toContain('iterations=0');
      expect(logOf(s)).not.toContain('agent 1');
    });

    it('(AI11) at the cap with the verify of a fix next, the round is reported as ai-fix for the restart', () => {
      const s = scenario('ai-verify-next', 'fake', REVIEWER, { STUB_PR: '42', STAGES: 'ai-review,ai-fix,ai-review,ai-fix,ai-review,ai-fix,verify' }, { preBranch: true, wf: wfAi });
      expect(s.run('run')).toBe(0);
      const out = readFileSync(s.env['GITHUB_OUTPUT']!, 'utf8');
      expect(out).toContain('ai_stage=ai-fix');
      expect(out).toContain('out_of_time=no');
    });

    /** factory/issue-1 with code and a review record of round 1 (decision d1 open) for that code's... any code. */
    const withRecord = (findings: Obj[]): string => {
      const rec = { round: 1, codeSig: 'a'.repeat(64), at: '2026-12-16T09:00:00.000Z', depth: 'balanced', restarts: 0, green: false, e2e: { passed: 0, failed: 0 }, history: [], findings: [], bodyOnly: findings };
      return `git switch -q -c factory/issue-1 && echo legit > legit.txt && mkdir -p factory-evidence/issue-1 && echo '{"tier":"medium"}' > factory-evidence/issue-1/meta.json && echo '${JSON.stringify(rec)}' > factory-evidence/issue-1/ai-review.json && git add -A && git commit -qm ev && git push -q origin factory/issue-1 && git switch -q main && git branch -q -D factory/issue-1`;
    };

    it('(AI13) decision answers are read, recorded and persisted at the start of an iteration, before the facts', () => {
      const answers = '{"d1":{"login":"alice","at":"2026-12-16T10:00:00.000Z","text":"A","fingerprint":"x"}}';
      const s = scenario('ai-answers-start', 'fake', REVIEWER, { STUB_PR: '42', STAGES: 'await-decision', ANSWERS: answers },
        { wf: wfAi, setup: withRecord([{ id: 'd1', severity: 'decision', file: 'legit.txt', title: 'Which?', body: 'b', status: 'open' }]) });
      expect(s.run('run')).toBe(0);
      const log = logOf(s);
      const read = log.indexOf('cli review answers --change issue-1 --pr 42');
      expect(read).toBeGreaterThan(-1);
      expect(log.indexOf('cli facts')).toBeGreaterThan(read);
      expect(sh(s.work, `git --git-dir="${s.origin}" show factory/issue-1:factory-evidence/issue-1/ai-review-decisions.json`)).toContain('"alice"');
      // Read once per iteration; nothing new on the second read, so one persist.
      expect(sh(s.work, `git --git-dir="${s.origin}" log --format=%s factory/issue-1`).split('\n').filter((l) => l.includes('(await-decision)'))).toHaveLength(1);
    });

    it('(AI13b) the reviewer prompt carries the trusted Review facts: the previous round and its open ids, no agent text', () => {
      const probe = REVIEWER + '; printf "%s\\n" "$2" | grep -o "Review facts:.*" >> "$LOG"';
      const s = scenario('ai-facts', 'fake', probe, { STUB_PR: '42', STAGES: 'ai-review,await-decision', REAL_CLI: bundle, REAL_REVIEW: 'facts' },
        { wf: wfAi, setup: withRecord([{ id: 'f-1', severity: 'high', file: 'legit.txt', title: 'INJECTED TITLE', body: 'b', status: 'open' }]) });
      expect(s.run('run')).toBe(0);
      const log = logOf(s);
      expect(log).toContain('Review facts: Previous round 1 left these findings open: f-1 (high); give each a status (fixed/open/accepted) in findings.json.');
      expect(log).not.toContain('INJECTED TITLE');
    });

    it('(AI13c) PR code that rewrites harness.json and start-findings.json while the app runs changes neither the reviewer argv nor the facts', () => {
      const e2eConfig = factoryConfigSchema.parse({ ...(parse(readFileSync(FACTORY_YAML, 'utf8')) as Obj), aiReview: { enabled: true, e2e: { start: 'node s.js', ready: 'http://localhost:8787/health', use: ['api'] } } });
      const wfE2e = parse(renderWorkflow(e2eConfig, getAdapter('claude-code'))) as Obj;
      const probe = REVIEWER + '; printf "%s\\n" "$2" | grep -o "Review facts:.*" >> "$LOG"';
      const s = scenario('ai-rewrite', 'fake', probe, { STUB_PR: '42', STAGES: 'ai-review,await-decision', REAL_CLI: bundle, REAL_REVIEW: 'facts' }, { preBranch: true, wf: wfE2e, yaml: (y) => y + "aiReview: { enabled: true, e2e: { start: 'node s.js', ready: 'http://localhost:8787/health', use: [api] } }\n" });
      s.env['REWRITE_RD'] = join(s.rt, 'factory-runs', 'review-1');
      const code = s.run('run');
      expect(code).toBe(0);
      const log = logOf(s);
      expect(log).not.toContain('HIJACKED');
      expect(log).toContain('agent 1 -p');
      expect(log).toContain('Review facts: The app is running at http://localhost:8787; e2e use: api.');
    });

    it('(AI14) an ai-fix run that changes no code and writes no replies is marked: the job pauses, no restart', () => {
      const s = scenario('ai-noop', 'fake', OK_CLAUDE, { STUB_PR: '42', STAGES: 'ai-fix,await-ai-review-help' }, { preBranch: true, wf: wfAi });
      expect(s.run('run')).toBe(0);
      const log = logOf(s);
      expect(log).toMatch(/cli review fix-noop --change issue-1 --code [0-9a-f]{64}/);
      // The mark is persisted with the fix's evidence, before the next stage is computed.
      expect(log.indexOf('cli review fix-noop')).toBeLessThan(log.lastIndexOf('cli next-stage'));
      expect(log).toContain('cli review paused --change issue-1');
      expect(readFileSync(s.env['GITHUB_OUTPUT']!, 'utf8')).not.toContain('ai_stage=');
      // A fix that wrote replies is not marked.
      const r = scenario('ai-noop-replies', 'fake', 'mkdir -p factory-work/review; echo \'{"l1":"kept"}\' > factory-work/review/replies.json; cat "$FIXTURE"',
        { STUB_PR: '42', STAGES: 'ai-fix,await-ai-review-help', REAL_CLI: bundle, REAL_REVIEW: 'replies' },
        { wf: wfAi, setup: withRecord([{ id: 'l1', severity: 'low', file: 'legit.txt', title: 'Naming', body: 'b', status: 'open' }]) });
      expect(r.run('run')).toBe(0);
      expect(logOf(r)).toContain('cli review replies --change issue-1');
      expect(logOf(r)).not.toContain('cli review fix-noop');
    });

    it('(AI15) past the iteration cap a wait or done still acts: the job ends cleanly', () => {
      const six = 'ai-review,ai-fix,ai-review,ai-fix,ai-review,ai-fix';
      const s = scenario('ai-cap-wait', 'fake', REVIEWER, { STUB_PR: '42', STAGES: `${six},await-review` }, { preBranch: true, wf: wfAi });
      expect(s.run('run')).toBe(0);
      expect(logOf(s)).toContain('cli validate-config --reviewers');
      expect(s.out()).not.toContain('iteration cap reached');
      expect(readFileSync(s.env['GITHUB_OUTPUT']!, 'utf8')).not.toContain('ai_stage=');
      expect(logOf(s).split('agent 1 -p').length - 1).toBe(3);
    });
    it('(AI15b) past the iteration cap done ends the job cleanly', () => {
      const six = 'ai-review,ai-fix,ai-review,ai-fix,ai-review,ai-fix';
      const d = scenario('ai-cap-done', 'fake', REVIEWER, { STUB_PR: '42', STAGES: `${six},done` }, { preBranch: true, wf: wfAi });
      expect(d.run('run')).toBe(0);
      expect(d.out()).not.toContain('iteration cap reached');
    });
    it('(AI15c) past the iteration cap a decision wait still posts and ends the job', () => {
      const six = 'ai-review,ai-fix,ai-review,ai-fix,ai-review,ai-fix';
      const w = scenario('ai-cap-decision', 'fake', REVIEWER, { STUB_PR: '42', STAGES: `${six},await-decision` }, { preBranch: true, wf: wfAi });
      expect(w.run('run')).toBe(0);
      expect(logOf(w).split('cli review post --change issue-1').length - 1).toBe(4);
      expect(w.out()).not.toContain('iteration cap reached');
    });

    it('(AI16) the reviewer\'s e2e notes and screenshots become evidence; a symlinked or oversized screenshot does not', () => {
      const SHOTS = 'mkdir -p factory-work/e2e; printf PNG1 > factory-work/e2e/review-e2e-1.png; ln -s /etc/passwd factory-work/e2e/review-e2e-2.png; ' +
        'head -c 5242881 /dev/zero > factory-work/e2e/review-e2e-3.png; printf x > factory-work/e2e/other.png; mkdir -p factory-work/review; printf "# e2e\\nall good\\n" > factory-work/review/e2e.md; ';
      const s = scenario('ai-e2e-files', 'fake', SHOTS + REVIEWER, { STUB_PR: '42', STAGES: 'ai-review,await-decision' }, { preBranch: true, wf: wfAi });
      expect(s.run('run')).toBe(0);
      const files = sh(s.work, `git --git-dir="${s.origin}" ls-tree --name-only factory/issue-1 factory-evidence/issue-1/`).split('\n');
      expect(files).toContain('factory-evidence/issue-1/review-e2e.md');
      expect(files).toContain('factory-evidence/issue-1/review-e2e-1.png');
      expect(files).not.toContain('factory-evidence/issue-1/review-e2e-2.png');
      expect(files).not.toContain('factory-evidence/issue-1/review-e2e-3.png');
      expect(files).not.toContain('factory-evidence/issue-1/other.png');
      expect(sh(s.work, `git --git-dir="${s.origin}" show factory/issue-1:factory-evidence/issue-1/review-e2e.md`)).toContain('all good');
      expect(sh(s.work, `git --git-dir="${s.origin}" show factory/issue-1:factory-evidence/issue-1/review-e2e-1.png`)).toBe('PNG1');
    });

    it('(AI18) an answer recorded by the post after a round: ai-review runs again, no "did not advance", and it is persisted', () => {
      const s = scenario('ai-review-twice', 'fake', REVIEWER, { STUB_PR: '42', STAGES: 'ai-review,ai-review,await-decision', DECIDE: '{"d1":{"login":"alice","at":"2026-12-16T10:00:00Z","text":"A","fingerprint":"x"}}' }, { preBranch: true, wf: wfAi });
      expect(s.run('run')).toBe(0);
      const log = logOf(s);
      expect(log.split('cli review record --change issue-1').length - 1).toBe(2);
      expect(s.out()).not.toContain('repeated without progress');
      // Persisted right after the first post, before the second round.
      const subjects = sh(s.work, `git --git-dir="${s.origin}" log --reverse --format=%s factory/issue-1`).split('\n').filter((l) => l.startsWith('factory: evidence'));
      // (The fake review record writes nothing, so the second round's persist has nothing new to commit.)
      expect(subjects.slice(0, 2)).toEqual(['factory: evidence for issue-1 (ai-review)', 'factory: evidence for issue-1 (await-decision)']);
      expect(sh(s.work, `git --git-dir="${s.origin}" show factory/issue-1:factory-evidence/issue-1/ai-review-decisions.json`)).toContain('"alice"');
      // Nothing new between two rounds: the guard still stops the job.
      const same = scenario('ai-review-twice-same', 'fake', REVIEWER, { STUB_PR: '42', STAGES: 'ai-review,ai-review' }, { preBranch: true, wf: wfAi });
      expect(same.run('run')).not.toBe(0);
      expect(same.out()).toContain('repeated without progress');
    });

    it('(AI17) a review-thread reply (pull_request_review_comment) resolves like a pull_request event; off it is skipped', () => {
      const ev = { STUB_PR: '42', STAGES: 'await-decision', EVENT_NAME: 'pull_request_review_comment', PR_NUMBER: '42', PR_HEAD_REF: 'factory/issue-1', ISSUE_NUMBER: '' };
      const s = scenario('ai-review-comment', 'fake', REVIEWER, ev, { preBranch: true, wf: wfAi });
      expect(s.run('run')).toBe(0);
      const env = readFileSync(s.env['GITHUB_ENV']!, 'utf8');
      expect(env).toContain('FACTORY_CHANGE_ID=issue-1');
      expect(env).toContain('FACTORY_PR=42');
      const off = scenario('ai-review-comment-off', 'fake', REVIEWER, ev, { preBranch: true });
      expect(off.run('run')).toBe(0);
      expect(readFileSync(off.env['GITHUB_ENV']!, 'utf8')).toContain('FACTORY_SKIP=1');
      const other = scenario('ai-review-comment-other', 'fake', REVIEWER, { ...ev, PR_HEAD_REF: 'feature/x' }, { preBranch: true, wf: wfAi });
      expect(other.run('run')).toBe(0);
      expect(readFileSync(other.env['GITHUB_ENV']!, 'utf8')).toContain('FACTORY_SKIP=1');
    });

    describe('local runs (factory:local)', () => {
      /** gh reports the label factory:local on the change: the run job's loop is in local mode (no agent). */
      const labelLocal = (s: Scn): void => {
        const bin = join(s.dir, 'bin');
        sh(s.dir, `mv "${join(bin, 'gh')}" "${join(bin, 'gh-stub')}"`);
        writeFileSync(join(bin, 'gh'), `#!/bin/bash
case "$*" in *"--json labels"*) echo "gh $*" >> "$LOG"; echo '{"labels":[{"name":"factory:local"}]}'; exit 0 ;; esac
exec "${join(bin, 'gh-stub')}" "$@"
`);
        chmodSync(join(bin, 'gh'), 0o755);
      };
      const EVD = 'factory-evidence/issue-1';
      /** factory/issue-1 with code and a member's local evidence commit of `stage` carrying `files` (name -> content). */
      const localCommit = (stage: string, files: Record<string, string>, after = ''): string => `git switch -q -c factory/issue-1 && echo legit > legit.txt && git add legit.txt && git commit -qm legit && mkdir -p ${EVD} && echo '{"tier":"medium"}' > ${EVD}/meta.json && ${
        Object.entries(files).map(([n, c]) => `echo '${c}' > ${EVD}/${n}`).join(' && ')
      } && git add -A && git commit -qm "factory: evidence for issue-1 (${stage})" -m "Factory-Evidence-Changed: ${Object.keys(files).join(' ')}" -m "Factory-Local-Run: claude-code 2.1.319" ${after} && git push -q origin factory/issue-1 && git switch -q main && git branch -q -D factory/issue-1`;
      const recordOf = (s: Scn): Obj => JSON.parse(sh(s.work, `git --git-dir="${s.origin}" show factory/issue-1:${EVD}/ai-review.json`)) as Obj;

      it('(AIL1) local_stage ai-review records the committed findings with the trusted CLI, persists, then posts; no agent runs', () => {
        const findings = JSON.stringify({ findings: [{ id: 'f1', severity: 'medium', file: 'legit.txt', title: 't', body: 'b' }] });
        const s = scenario('ail-review', 'fake', 'echo AGENT >> "$LOG"', { STUB_PR: '42', STAGES: 'ai-review,await-decision', REAL_CLI: bundle, REAL_REVIEW: 'record', ANTHROPIC_API_KEY: '' },
          { wf: wfAi, setup: localCommit('ai-review', { 'review-findings.json': findings, 'review-e2e.json': '{"passed":2,"failed":1}' }) });
        labelLocal(s);
        expect(s.run('run')).toBe(0);
        const log = logOf(s);
        expect(log).not.toContain('AGENT');
        const rec = log.indexOf('cli review record --change issue-1');
        const post = log.indexOf('cli review post --change issue-1');
        expect(rec).toBeGreaterThan(-1);
        expect(post).toBeGreaterThan(rec);
        // Read from the commit and copied out of the evidence folder (review record refuses inputs inside it).
        expect(log.slice(rec).split('\n')[0]).toMatch(/--findings \S+\/factory-runs\/review-1\/findings\.json --e2e \S+\/factory-runs\/review-1\/e2e\.json --diff \S+\/diff\.patch --changed-files \S+\/changed-files\.txt --code [0-9a-f]{64}/);
        expect(log.slice(post).split('\n')[0]).toMatch(/--pr 42 .*--head [0-9a-f]{40} .*--code [0-9a-f]{64}/);
        const r = recordOf(s);
        expect(r['round']).toBe(1);
        expect(r['e2e']).toEqual({ passed: 2, failed: 1 });
        expect([...r['findings'], ...r['bodyOnly']].map((f: Obj) => f['id'])).toEqual(['f1']);
        expect(sh(s.work, `git --git-dir="${s.origin}" log -1 --format=%B factory/issue-1`)).toMatch(/^factory: evidence for issue-1 \(ai-review\)\n[\s\S]*Factory-Verified-Code: /);
      });

      it('(AIL6) a review commit by the workflow bot is not taken as a member\'s local run', () => {
        const findings = JSON.stringify({ findings: [] });
        const setup = localCommit('ai-review', { 'review-findings.json': findings })
          .replace('git add -A && git commit -qm "factory', 'git add -A && GIT_COMMITTER_NAME="github-actions[bot]" GIT_COMMITTER_EMAIL="41898282+github-actions[bot]@users.noreply.github.com" git commit -qm "factory');
        expect(setup).toContain('GIT_COMMITTER_NAME');
        const s = scenario('ail-bot', 'fake', 'echo AGENT >> "$LOG"', { STUB_PR: '42', STAGES: 'ai-review', REAL_CLI: bundle, REAL_REVIEW: 'record', ANTHROPIC_API_KEY: '' }, { wf: wfAi, setup });
        labelLocal(s);
        expect(s.run('run')).toBe(0);
        const log = logOf(s);
        expect(log).not.toContain('cli review record');
        expect(log).not.toContain('AGENT');
        expect(readFileSync(join(s.dir, 'harness.out'), 'utf8')).toContain('was made by the workflow bot');
      });

      it('(AIL2) a committed findings file that claims green with an open high is recorded not green', () => {
        const findings = JSON.stringify({ green: true, findings: [{ id: 'h1', severity: 'high', file: 'legit.txt', title: 'Broken', body: 'b', status: 'fixed' }] });
        const s = scenario('ail-green', 'fake', 'echo AGENT >> "$LOG"', { STUB_PR: '42', STAGES: 'ai-review,await-decision', REAL_CLI: bundle, REAL_REVIEW: 'record', ANTHROPIC_API_KEY: '' },
          { wf: wfAi, setup: localCommit('ai-review', { 'review-findings.json': findings }) });
        labelLocal(s);
        expect(s.run('run')).toBe(0);
        const r = recordOf(s);
        expect(r['green']).toBe(false);
        expect(r['history'].at(-1)['counts']['high']).toBe(1);
      });

      it('(AIL3) a local ai-review of code that changed since is not recorded', () => {
        const s = scenario('ail-moved', 'fake', 'echo AGENT >> "$LOG"', { STUB_PR: '42', STAGES: 'ai-review', ANTHROPIC_API_KEY: '' },
          { wf: wfAi, setup: localCommit('ai-review', { 'review-findings.json': '{"findings":[]}' }, '&& echo more >> legit.txt && git commit -qam more') });
        labelLocal(s);
        expect(s.run('run')).toBe(0);
        expect(logOf(s)).not.toContain('cli review record');
        expect(logOf(s)).not.toContain('cli review post');
      });

      it('(AIL4) local_stage ai-fix passes the committed replies to review replies and removes the input from the branch', () => {
        const s = scenario('ail-fix', 'fake', 'echo AGENT >> "$LOG"', { STUB_PR: '42', STAGES: 'ai-fix,await-decision', ANTHROPIC_API_KEY: '' },
          { wf: wfAi, setup: localCommit('ai-fix', { 'review-replies-input.json': '{"l1":"kept"}' }) });
        labelLocal(s);
        expect(s.run('run')).toBe(0);
        expect(logOf(s)).toMatch(/cli review replies --change issue-1 --from \S+\/factory-runs\/replies-1\/replies\.json/);
        expect(sh(s.work, `git --git-dir="${s.origin}" ls-tree --name-only -r factory/issue-1`)).not.toContain('review-replies-input.json');
        expect(sh(s.work, `git --git-dir="${s.origin}" log -1 --format=%s factory/issue-1`)).toBe('factory: evidence for issue-1 (ai-fix)');
        expect(logOf(s)).not.toContain('AGENT');
      });

      it('(AIL4b) a local fix that changed nothing (review-fix-empty.json) is marked fix-noop, the job pauses, and the file leaves the branch', () => {
        const s = scenario('ail-fix-empty', 'fake', 'echo AGENT >> "$LOG"', { STUB_PR: '42', STAGES: 'ai-fix,await-ai-review-help', ANTHROPIC_API_KEY: '' },
          { wf: wfAi, setup: localCommit('ai-fix', { 'review-fix-empty.json': '{"codeSig":"x","at":"2026-12-17T10:00:00.000Z"}' }) });
        labelLocal(s);
        expect(s.run('run')).toBe(0);
        const log = logOf(s);
        expect(log).toMatch(/cli review fix-noop --change issue-1 --code [0-9a-f]{64}/);
        expect(log).toContain('cli review paused --change issue-1');
        expect(log).not.toContain('AGENT');
        expect(sh(s.work, `git --git-dir="${s.origin}" ls-tree --name-only -r factory/issue-1`)).not.toContain('review-fix-empty.json');
      });

      it('(AIL5) a local fix with code and replies: verify comes next, and the replies are recorded first and leave the branch', () => {
        const s = scenario('ail-fix-code', 'fake', 'echo AGENT >> "$LOG"', { STUB_PR: '42', STAGES: 'verify', ANTHROPIC_API_KEY: '' },
          { wf: wfAi, setup: localCommit('ai-fix', { 'review-replies-input.json': '{"l1":"kept"}' }) });
        labelLocal(s);
        expect(s.run('run')).toBe(0);
        const log = logOf(s);
        const replies = log.search(/cli review replies --change issue-1 --from \S+\/factory-runs\/replies-1\/replies\.json/);
        expect(replies).toBeGreaterThan(-1);
        expect(log.indexOf('cli facts')).toBeGreaterThan(replies);
        expect(log.split('cli review replies').length - 1).toBe(1);
        expect(sh(s.work, `git --git-dir="${s.origin}" ls-tree --name-only -r factory/issue-1`)).not.toContain('review-replies-input.json');
        expect(log).not.toContain('AGENT');
      });
    });

    it('(AI19) an answer run (/decide or a thread reply) only records the answers unless the change waits for them', () => {
      const answers = '{"d1":{"login":"alice","at":"2026-12-16T10:00:00.000Z","text":"A","fingerprint":"x"}}';
      const setup = withRecord([{ id: 'd1', severity: 'decision', file: 'legit.txt', title: 'Which?', body: 'b', status: 'open' }]);
      // The loop of the change is at ai-fix (it may be running): the answer run ends before it reads or pushes anything.
      const s = scenario('ai-answer-run', 'fake', REVIEWER, { STUB_PR: '42', STAGES: 'ai-fix', ANSWERS: answers, FACTORY_ANSWER_RUN: 'true' }, { wf: wfAi, setup });
      const before = sh(s.work, `git --git-dir="${s.origin}" rev-parse factory/issue-1`);
      expect(s.run('run')).toBe(0);
      const log = logOf(s);
      expect(log.split('cli next-stage').length - 1).toBe(1);
      expect(log).not.toContain('cli review answers');
      expect(log).not.toContain('agent ');
      expect(log).not.toContain('cli review post');
      expect(sh(s.work, `git --git-dir="${s.origin}" rev-parse factory/issue-1`)).toBe(before);
      expect(readFileSync(s.env['GITHUB_OUTPUT']!, 'utf8')).not.toContain('ai_stage=');
      // At a decision wait it goes on: the stage is computed again and the wait posts.
      const w = scenario('ai-answer-wait', 'fake', REVIEWER, { STUB_PR: '42', STAGES: 'await-decision,await-decision', ANSWERS: answers, FACTORY_ANSWER_RUN: 'true' }, { wf: wfAi, setup });
      expect(w.run('run')).toBe(0);
      const wl = logOf(w);
      expect(wl.split('cli next-stage').length - 1).toBe(2);
      expect(wl.indexOf('cli next-stage')).toBeLessThan(wl.indexOf('cli review answers'));
      expect(wl).toContain('cli review post --change issue-1');
      expect(sh(w.work, `git --git-dir="${w.origin}" show factory/issue-1:factory-evidence/issue-1/ai-review-decisions.json`)).toContain('"alice"');
      // Not an answer run (FACTORY_ANSWER_RUN=false): the loop runs as before.
      const n = scenario('ai-answer-not', 'fake', REVIEWER, { STUB_PR: '42', STAGES: 'ai-review,await-decision', FACTORY_ANSWER_RUN: 'false' }, { preBranch: true, wf: wfAi });
      expect(n.run('run')).toBe(0);
      expect(logOf(n)).toContain('cli review record --change issue-1');
    });

    it('(AI20) a dispatched run of a change with no open pull request stops at once', () => {
      const s = scenario('ai-dispatch-nopr', 'fake', REVIEWER, { STAGES: 'ai-review', EVENT_NAME: 'workflow_dispatch', GITHUB_EVENT_NAME: 'workflow_dispatch', DISPATCH_CHANGE: 'issue-1', ISSUE_NUMBER: '' }, { preBranch: true, wf: wfAi });
      expect(s.run('run')).toBe(0);
      const log = logOf(s);
      expect(log).not.toContain('cli review restart --change issue-1 --count');
      expect(log).not.toContain('cli next-stage');
      expect(log).not.toContain('agent ');
    });

    it('(AI21) what review post and review paused posted (ai-review-posted.json) is persisted at once', () => {
      const s = scenario('ai-posted', 'fake', REVIEWER, { STUB_PR: '42', STAGES: 'await-ai-review-help', POSTED: '{"reviews":[1],"comments":[],"issueComments":[],"bodies":[]}' }, { preBranch: true, wf: wfAi });
      expect(s.run('run')).toBe(0);
      expect(logOf(s)).toContain('cli review paused --change issue-1');
      expect(sh(s.work, `git --git-dir="${s.origin}" show factory/issue-1:factory-evidence/issue-1/ai-review-posted.json`)).toContain('paused');
    });

    it('(AI6) a dispatched restart resolves the change from its input and counts the restart', () => {
      const s = scenario('ai-dispatch', 'fake', REVIEWER, { STUB_PR: '42', STAGES: 'await-decision', EVENT_NAME: 'workflow_dispatch', GITHUB_EVENT_NAME: 'workflow_dispatch', DISPATCH_CHANGE: 'issue-1', ISSUE_NUMBER: '' }, { preBranch: true, wf: wfAi });
      expect(s.run('run')).toBe(0);
      expect(readFileSync(s.env['GITHUB_ENV']!, 'utf8')).toContain('FACTORY_CHANGE_ID=issue-1');
      expect(logOf(s)).toContain('cli review restart --change issue-1 --count');
      // Input change=issue-7 resolves to factory/issue-7, checked out from origin (the run itself is on the default branch).
      const seven = scenario('ai-dispatch-7', 'fake', REVIEWER, { STUB_PR: '42', STAGES: 'await-decision', EVENT_NAME: 'workflow_dispatch', GITHUB_EVENT_NAME: 'workflow_dispatch', DISPATCH_CHANGE: 'issue-7', ISSUE_NUMBER: '' },
        { wf: wfAi, setup: 'git switch -q -c factory/issue-7 && echo s > seven.txt && git add seven.txt && git commit -qm seven && git push -q origin factory/issue-7 && git switch -q main && git branch -q -D factory/issue-7' });
      expect(seven.run('run')).toBe(0);
      const env7 = readFileSync(seven.env['GITHUB_ENV']!, 'utf8');
      expect(env7).toContain('FACTORY_CHANGE_ID=issue-7');
      expect(env7).toContain('FACTORY_BRANCH=factory/issue-7');
      expect(sh(seven.work, 'git symbolic-ref --short HEAD')).toBe('factory/issue-7');
      expect(existsSync(join(seven.work, 'seven.txt'))).toBe(true);
      const bad = scenario('ai-dispatch-bad', 'fake', REVIEWER, { STAGES: 'await-decision', EVENT_NAME: 'workflow_dispatch', DISPATCH_CHANGE: '../x', ISSUE_NUMBER: '' }, { preBranch: true, wf: wfAi });
      expect(bad.run('run')).toBe(0);
      expect(readFileSync(bad.env['GITHUB_ENV']!, 'utf8')).toContain('FACTORY_SKIP=1');
    });
  });
});

