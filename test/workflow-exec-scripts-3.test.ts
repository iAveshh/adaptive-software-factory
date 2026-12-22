// Part of the former workflow-exec.test.ts, split so vitest can run the parts in parallel. Shared set-up: helpers/workflow-exec.ts.
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { useWorkflowExecBundle, FROM_CLONE, SPEC_TO, V2, WF, WITH_SPEC, WRITE_SPEC, bad, comment, config, logOf, remoteRef, scenario, sh } from './helpers/workflow-exec.js';

useWorkflowExecBundle();

describe('executed workflow scripts', { timeout: 120_000 }, () => {
  it('(WGF2) I2: an agent commit carrying Factory-Command-Handled or Factory-Ticket-Sig fails the run and is rewound; a CLI refusal is recorded by a trusted commit', () => {
    for (const line of ['Factory-Command-Handled: revise-spec 1', `Factory-Ticket-Sig: ${'b'.repeat(64)}`]) {
      const s = scenario(`wgf-i2-${line.slice(8, 15)}`, 'fake', `echo x > code.txt; git add -A; git commit -qm x -m '${line}'; git push -q origin HEAD; cat "$FIXTURE"`, { STUB_PR: '42', STAGES: 'build', FACTORY_TICKET_SIG: '' }, { setup: WITH_SPEC() });
      const before = remoteRef(s);
      expect(s.run('run'), line).not.toBe(0);
      expect(logOf(s), line).toContain('carries a Factory-Command-Handled or Factory-Ticket-Sig line');
      expect(remoteRef(s), line).toBe(before);
    }
    const r = scenario('wgf-refused', 'fake', 'echo AGENT >> "$LOG"; cat "$FIXTURE"', { STUB_PR: '42', STAGES: 'await-spec-approval', CMD_PENDING: 'refused 79', FACTORY_TICKET_SIG: '' }, { setup: WITH_SPEC() });
    expect(r.run('run')).toBe(0);
    expect(sh(r.work, `git --git-dir="${r.origin}" log -1 --format='%an|%B' factory/issue-1`)).toBe('factory-bot|factory: command for issue-1\n\nFactory-Command-Handled: refused 79');
    expect(logOf(r)).not.toContain('AGENT');
  });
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
    expect(JSON.parse(readFileSync(join(s.work, 'factory-evidence/issue-1/cost.json'), 'utf8'))).toEqual({ costUsd: 0.0123, runs: [{ stage: 'draft-spec', model: null, costUsd: 0.0123 }] });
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
});
