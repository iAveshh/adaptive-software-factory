// Network limits: what code of the pull request leaves in .git (it holds the whole tree as factory-code or factory-agent)
// is never read by a later git command of the runner's user. The rendered steps are run with real git and a fake sudo.
import { afterAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PRELUDE_CORE, depsScript, netSetupScript } from '../src/ci/script.js';

const root = mkdtempSync(join(tmpdir(), 'net-gitcfg-'));
afterAll(() => {
  spawnSync('chmod', ['-R', 'u+rwx', root]);
  rmSync(root, { recursive: true, force: true });
});

const sh = (cwd: string, cmd: string): string => {
  const r = spawnSync('bash', ['-ec', cmd], { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`${cmd}\n${r.stdout}${r.stderr}`);
  return r.stdout.trim();
};

/** The trusted CLI's stand-in (taken from the default branch): the proxy says it listens; the install runs $ATTACK. */
const FAKE_CLI = `
import { spawnSync } from 'node:child_process';
const a = process.argv.slice(2);
if (a[0] === 'net' && a[1] === 'proxy') console.log('listening 127.0.0.1:1');
else if (a[0] === 'run-tests') process.exit(spawnSync('bash', ['-c', process.env.ATTACK || ':'], { stdio: 'inherit' }).status ?? 1);
`;

interface Box {
  dir: string; work: string; rt: string; origin: string; marks: string; base: string; config: string;
  step: (script: string, env?: NodeJS.ProcessEnv) => { status: number | null; out: string };
  setup: () => void;
  /** A later step of the job: the shared prelude of a render with the limit on, then body. */
  later: (body: string) => { status: number | null; out: string };
  ran: () => string[];
}

function box(name: string): Box {
  const dir = mkdtempSync(join(root, `${name}-`));
  const [work, rt, bin, marks] = ['work', 'rt', 'bin', 'marks'].map((d) => join(dir, d)) as [string, string, string, string];
  const origin = join(dir, 'origin.git');
  for (const d of [work, rt, bin, marks]) mkdirSync(d);
  sh(dir, `git init -q --bare -b main "${origin}"`);
  sh(work, `git init -q -b main && git config user.email a@b && git config user.name n && git remote add origin "${origin}"`);
  mkdirSync(join(work, '.factory'));
  mkdirSync(join(work, 'src'));
  writeFileSync(join(work, '.factory/factory.mjs'), FAKE_CLI);
  writeFileSync(join(work, 'factory.yaml'), 'client: c\n');
  writeFileSync(join(work, 'src/a.txt'), 'a\n');
  sh(work, 'git add -A && git commit -qm init && git push -q origin main && git fetch -q origin && git switch -q -c factory/issue-1');
  const fake = (f: string, text: string): void => { writeFileSync(join(bin, f), text); chmodSync(join(bin, f), 0o755); };
  fake('sudo', '#!/bin/bash\nexit 0\n');
  fake('pgrep', '#!/bin/bash\nexit 1\n');
  fake('setfacl', '#!/bin/bash\nexit 0\n');
  fake('gh', '#!/bin/bash\nexit 0\n');
  const tools = [join(bin, 'gh'), sh(dir, 'command -v git'), process.execPath] as const;
  const env: NodeJS.ProcessEnv = {
    PATH: `${bin}:/usr/local/bin:/usr/bin:/bin`, HOME: dir, RUNNER_TEMP: rt,
    FACTORY_GH: tools[0], FACTORY_GIT: tools[1], FACTORY_NODE: tools[2], FACTORY_TRUSTED_PATH: `${bin}:${join(process.execPath, '..')}:/usr/local/bin:/usr/bin:/bin`,
    FACTORY_TOOL_SUMS: sh(dir, `sha256sum -- ${tools.map((t) => `'${t}'`).join(' ')} | cut -d' ' -f1 | tr '\\n' ' '`) + ' ',
    DEFAULT_BRANCH: 'main', FACTORY_CHANGE_ID: 'issue-1', GITHUB_REPOSITORY: 'o/r', GH_TOKEN: 'tok',
    GITHUB_ENV: join(dir, 'ghenv'), GITHUB_OUTPUT: join(dir, 'ghout'),
    FACTORY_NET_MODE: 'enforce', FACTORY_NET_DEPS: 'registry.npmjs.org', FACTORY_NET_TESTS: '', FACTORY_NET_AGENT: 'api.anthropic.com',
  };
  writeFileSync(env['GITHUB_ENV']!, '');
  const step: Box['step'] = (script, over = {}) => {
    const cur = { ...env, ...over };
    for (const l of readFileSync(env['GITHUB_ENV']!, 'utf8').split('\n')) { const i = l.indexOf('='); if (i > 0) cur[l.slice(0, i)] = l.slice(i + 1); }
    const file = join(dir, 'step.sh');
    writeFileSync(file, script);
    const r = spawnSync('bash', [file], { cwd: work, env: cur, encoding: 'utf8' });
    return { status: r.status, out: r.stdout + r.stderr };
  };
  const later: Box['later'] = (body) => {
    const script = netSetupScript();
    if (!script.endsWith('\nnet_setup\n')) throw new Error('the set-up step changed');
    return step(script.slice(0, -'net_setup\n'.length) + body);
  };
  return {
    dir, work, rt, origin, marks, step, later,
    base: sh(work, 'git rev-parse origin/main'),
    config: readFileSync(join(work, '.git/config'), 'utf8'),
    setup: () => { const r = step(netSetupScript()); expect(r.status, r.out.slice(-3000)).toBe(0); },
    ran: () => sh(marks, 'ls').split('\n').filter((l) => l !== ''),
  };
}

/** What code holding the tree can plant: programs in .git/config, attributes in a folder, another origin and default ref. */
const plant = (b: Box): string => `
cat >> "${b.work}/.git/config" <<'EOF'
[filter "x"]
	clean = touch ${b.marks}/clean; cat
	smudge = touch ${b.marks}/smudge; cat
[core]
	fsmonitor = touch ${b.marks}/fsmonitor; false
EOF
echo '* filter=x' > "${b.work}/src/.gitattributes"
echo changed > "${b.work}/src/a.txt"
git -C "${b.work}" -c core.fsmonitor=false remote set-url origin /nonexistent/evil
`;
/** As plant, and the default branch's ref moved to a commit of the attacker (the anchor of the protected files). */
const plantRef = (b: Box): string => `${plant(b)}
git -C "${b.work}" -c core.fsmonitor=false update-ref refs/remotes/origin/main "$(git -C "${b.work}" -c core.fsmonitor=false commit-tree -m evil 'HEAD^{tree}')"
rm -f "${b.marks}"/*
`;
/** The git commands a following step runs over the work tree, then what it believes. */
const USE_GIT = `GIT_INDEX_FILE="$RUNNER_TEMP/idx-t" tgit add -A -- .
tgit status --short > /dev/null
tgit reset -q --mixed HEAD
git status --short > /dev/null
echo "BASE=$BASE_SHA URL=$ORIGIN_URL"
`;

describe('network limits: .git/config of code that held the tree is never used', { timeout: 120_000 }, () => {
  it('the control: without the trusted copy the planted filter does run under these commands', () => {
    const b = box('control');
    sh(b.work, plant(b));
    rmSync(b.marks, { recursive: true }); mkdirSync(b.marks);
    sh(b.work, `git -c core.fsmonitor=false add -A`);
    expect(b.ran()).toContain('clean');
  });

  it('the set-up step keeps .git/config and the default commit in a folder of the runner\'s user alone', () => {
    const b = box('keep');
    b.setup();
    const keep = join(b.rt, 'factory-gitcfg');
    expect(statSync(keep).mode & 0o777).toBe(0o700);
    expect(readFileSync(join(keep, 'config'), 'utf8')).toBe(b.config);
    expect(readFileSync(join(keep, 'base'), 'utf8')).toBe(`${b.base}\n`);
  });

  it('deps: what the install scripts planted is gone when the step ends, and a following step runs none of it', () => {
    const b = box('deps');
    b.setup();
    const d = b.step(depsScript('true', true), { ATTACK: plantRef(b) });
    expect(d.status, d.out).toBe(0);
    expect(readFileSync(join(b.work, '.git/config'), 'utf8')).toBe(b.config);
    const r = b.later(USE_GIT);
    expect(r.status, r.out).toBe(0);
    expect(b.ran()).toEqual([]);
    expect(r.out).toContain(`BASE=${b.base} URL=${b.origin}`);
  });

  it('a step that begins with a planted .git/config (the take-back never happened) uses the trusted copy', () => {
    const b = box('later');
    b.setup();
    sh(b.work, plantRef(b));
    const r = b.later(USE_GIT);
    expect(r.status, r.out).toBe(0);
    expect(b.ran()).toEqual([]);
    expect(r.out).toContain(`BASE=${b.base} URL=${b.origin}`);
    expect(readFileSync(join(b.work, '.git/config'), 'utf8')).toBe(b.config);
  });

  it.each([['tests'], ['format'], ['baseline']])('net_end after %s: .git is put back before the step\'s own git reads it', (phase) => {
    const b = box(`end-${phase}`);
    b.setup();
    const r = b.later(`net_begin ${phase}\n${plant(b)}\nnet_end\n${USE_GIT}`);
    expect(r.status, r.out).toBe(0);
    expect(b.ran()).toEqual([]);
    expect(readFileSync(join(b.work, '.git/config'), 'utf8')).toBe(b.config);
  });

  it('net_agent_end puts .git back and tells guard_after that the agent had changed it; nothing planted runs', () => {
    const b = box('agent');
    b.setup();
    const r = b.later(`net_agent_begin build\n${plant(b)}\nnet_agent_end build\necho "BAD=$AGENT_GIT_BAD"\n${USE_GIT}net_agent_begin build\nnet_agent_end build\necho "AGAIN=$AGENT_GIT_BAD"\n`);
    expect(r.status, r.out).toBe(0);
    expect(b.ran()).toEqual([]);
    expect(r.out).toContain('BAD=1');
    expect(r.out).toContain('AGAIN=\n');
  });

  it('fails closed: no trusted copy, or .git that is no longer a folder of its own', () => {
    const none = box('nocopy');
    none.setup();
    rmSync(join(none.rt, 'factory-gitcfg'), { recursive: true });
    const a = none.later('echo AFTER\n');
    expect(a.status, a.out).toBe(1);
    expect(a.out).not.toContain('AFTER\n');

    const link = box('gitlink');
    link.setup();
    renameSync(join(link.work, '.git'), join(link.dir, 'elsewhere'));
    symlinkSync(join(link.dir, 'elsewhere'), join(link.work, '.git'));
    const c = link.later('echo AFTER\n');
    expect(c.status, c.out).toBe(1);
    expect(c.out).not.toContain('AFTER\n');

    const end = box('gitlink-end');
    end.setup();
    const e = end.later(`net_begin tests\nmv "${end.work}/.git" "${end.dir}/elsewhere"; ln -s "${end.dir}/elsewhere" "${end.work}/.git"\nnet_end\necho AFTER\n`);
    expect(e.status, e.out).toBe(1);
    expect(e.out).not.toContain('AFTER\n');
  });

  it('with the limit off a step reads .git/config as before and keeps no copy', () => {
    const b = box('off');
    const r = b.later('echo "URL=$ORIGIN_URL"\n');
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain(`URL=${b.origin}`);
    expect(existsSync(join(b.rt, 'factory-gitcfg'))).toBe(false);
  });
});

describe('guard_after and .git/config', { timeout: 60_000 }, () => {
  const fn = (name: string): string => new RegExp(`^${name}\\(\\) \\{\\n[\\s\\S]*?\\n\\}\\n`, 'm').exec(PRELUDE_CORE)![0];
  const run = (how: 'same' | 'changed' | 'link' | 'agent'): { out: string; cfg: string; outside: string } => {
    const dir = mkdtempSync(join(root, `after-${how}-`));
    mkdirSync(join(dir, '.git'));
    const cfg = join(dir, '.git/config');
    const outside = join(dir, 'outside');
    writeFileSync(outside, 'outside\n');
    if (how === 'link') symlinkSync(outside, cfg);
    else writeFileSync(cfg, how === 'changed' ? '[core]\n\tfsmonitor = x\n' : '[core]\n');
    const stubs = 'chmod_protected() { :; }; rm_locks() { :; }; scrub_git() { :; }; no_replace_refs() { :; }; fresh_repo() { :; }; fetch_base() { :; }; worktree_clean() { :; }; remote_check() { :; }; comment() { :; }; rewind() { echo REWOUND; }; tgit() { echo refs/heads/factory/c1; }\n';
    const r = spawnSync('bash', ['-c', `set -uo pipefail\nRUNNER_TEMP="${dir}"; GITDIR="${dir}/.git"; ID=c1; OWN_BAD=0; REMOTE_UNREADABLE=0; REF_REPORT=""; LOCKED=""; REWIND_DROPPED=""\nAGENT_GIT_BAD="${how === 'agent' ? '1' : ''}"\nSNAP_CFG="$(printf '[core]\\n'; echo x)"\n${stubs}${fn('config_restore')}${fn('guard_after')}guard_after; echo "rc=$?"`], { encoding: 'utf8' });
    return { out: r.stdout + r.stderr, cfg: lstatSync(cfg).isFile() ? readFileSync(cfg, 'utf8') : 'not a file', outside: readFileSync(outside, 'utf8') };
  };

  it('unchanged: passes', () => {
    expect(run('same').out).toContain('rc=0');
  });

  it.each([['changed'], ['link'], ['agent']] as const)('%s: a violation, the config is put back and nothing is written through a link', (how) => {
    const r = run(how);
    expect(r.out).toContain('REWOUND');
    expect(r.out).toContain('rc=1');
    expect(r.cfg).toBe('[core]\n');
    expect(r.outside).toBe('outside\n');
  });
});
