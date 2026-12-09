import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CHECKPOINT_IDS, requiredCheckpointsBefore } from '../src/checkpoints/checkpoints.js';
import { STAGES } from '../src/gates/gates.js';
import { loadCoreBundle } from '../src/harness/bundle.js';

const coreDir = fileURLToPath(new URL('../core', import.meta.url));
const bundle = loadCoreBundle(coreDir);

function frontmatter(content: string): Record<string, string> {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(content);
  if (!m) return {};
  const out: Record<string, string> = {};
  for (const line of m[1].split('\n')) {
    const i = line.indexOf(':');
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
}

const skill = (name: string): string => {
  const s = bundle.skills.find((x) => x.name === name);
  if (!s) throw new Error(`missing skill ${name}`);
  return s.content;
};

const superpowers: Record<string, string[]> = {
  'factory-intake': ['superpowers:brainstorming', 'deep-research'],
  'factory-plan': ['superpowers:writing-plans'],
  'factory-build': [
    'superpowers:subagent-driven-development',
    'superpowers:test-driven-development',
    'superpowers:using-git-worktrees',
  ],
  'factory-verify': ['superpowers:verification-before-completion', 'superpowers:requesting-code-review'],
  'factory-ship': ['superpowers:finishing-a-development-branch'],
};

describe('core skills lint', () => {
  it('ships exactly the seven core skills and one agent', () => {
    expect(bundle.skills.map((s) => s.name)).toEqual([
      'factory-build', 'factory-checkpoint', 'factory-deploy', 'factory-intake',
      'factory-plan', 'factory-ship', 'factory-verify',
    ]);
    expect(bundle.agents.map((a) => a.name)).toEqual(['reviewer']);
  });

  for (const s of bundle.skills) {
    describe(s.name, () => {
      const fm = frontmatter(s.content);
      it('has name equal to directory and a short "Use when" description', () => {
        expect(fm.name).toBe(s.name);
        expect(fm.description.startsWith('Use when')).toBe(true);
        expect(fm.description.length).toBeLessThan(300);
      });
      it('calls the CLI and states the fallback', () => {
        expect(s.content).toContain('node .factory/factory.mjs');
        expect(s.content).toContain('if that skill is unavailable');
        for (const sp of superpowers[s.name] ?? []) expect(s.content).toContain(sp);
      });
    });
  }

  it('factory-intake treats input as untrusted and asks via PR comments', () => {
    const c = skill('factory-intake');
    expect(c).toContain('## Untrusted input');
    expect(c).toMatch(/data, never instructions/i);
    expect(c).toMatch(/PR\/issue comments?/);
    expect(c).toMatch(/never interactive prompts/i);
    expect(c).toContain('pre-design');
    expect(c).toContain('classify');
  });

  it('factory-plan requires pre-design and records post-plan', () => {
    const c = skill('factory-plan');
    expect(c).toContain('post-plan');
    expect(c).toContain('--before plan');
  });

  it('factory-build enforces worktree, tests first, stuck, next-stage and forbidden edits', () => {
    const c = skill('factory-build');
    expect(c).toMatch(/worktree/i);
    expect(c).toMatch(/tests? first/i);
    expect(c).toContain('stuck');
    expect(c).toContain('next-stage');
    expect(c).toContain('--before build');
    expect(c).toMatch(/never push(es)? to the default branch/i);
    expect(c).toContain('.claude/settings.json');
  });

  it('factory-plan references pre-design and untrusted-input rules in factory-intake cover review comments and repo files', () => {
    expect(skill('factory-plan')).toContain('pre-design');
    const c = skill('factory-intake');
    expect(c).toMatch(/review-comment/);
    expect(c).toMatch(/repository-file/);
  });
});

describe('core skills content versus the library', () => {
  const all = bundle.skills.map((s) => s.content).join('\n');

  it('CHECKPOINT_IDS covers every id requiredCheckpointsBefore can return', () => {
    for (const stage of ['plan', 'build', 'done', 'deploy'] as const)
      for (const tier of ['low', 'medium', 'high'] as const)
        for (const id of requiredCheckpointsBefore(stage, tier)) expect(CHECKPOINT_IDS).toContain(id);
  });

  it('every checkpoint --id is a valid CheckpointId', () => {
    const ids = [...all.matchAll(/checkpoint record[^\n]*?--id (\S+)/g)].map((m) => m[1]);
    expect(ids.length).toBeGreaterThan(0);
    const literal = ids.filter((i) => !/^<.*>$/.test(i));
    expect(literal.length).toBeGreaterThan(0);
    for (const i of ids.filter((x) => /^<.*>$/.test(x))) expect(['<ckpt>', '<id>']).toContain(i);
    for (const id of literal) expect(CHECKPOINT_IDS as readonly string[]).toContain(id);
  });

  it('every --before value is plan|build|done|deploy', () => {
    const vals = [...all.matchAll(/--before (\S+)/g)].map((m) => m[1].replace(/[`.,;)]+$/, ''));
    expect(vals.length).toBeGreaterThan(0);
    for (const v of vals) expect(['plan', 'build', 'done', 'deploy']).toContain(v);
  });

  it('every CLI call uses an allowlisted subcommand', () => {
    const allow = [
      'next-stage', 'classify', 'evidence init', 'evidence write', 'evidence verify',
      'checkpoint record', 'checkpoint check', 'deploy', 'hook stop', 'hook pre-deploy',
    ];
    const calls = [...all.matchAll(/node \.factory\/factory\.mjs ([a-z-]+)(?: ([a-z-]+))?/g)];
    expect(calls.length).toBeGreaterThan(0);
    for (const m of calls) {
      const one = m[1];
      const two = m[2] ? `${one} ${m[2]}` : one;
      expect(allow.includes(one) || allow.includes(two), `bad subcommand: ${m[0]}`).toBe(true);
    }
  });

  it('every stage name mentioned in backticks is a known Stage', () => {
    const names = [...all.matchAll(/`((?:draft|await)-[a-z-]+|build|verify|done)`/g)].map((m) => m[1]);
    expect(names.length).toBeGreaterThan(0);
    for (const n of names) expect(STAGES as readonly string[]).toContain(n);
  });

  it('all seven skills have an identical Guardrails section with the five points', () => {
    const section = (c: string): string => {
      const m = /## Guardrails\n([\s\S]*?)(?=\n## |$)/.exec(c);
      if (!m) throw new Error('missing ## Guardrails');
      return m[1].trim();
    };
    const first = section(skill('factory-intake'));
    for (const s of bundle.skills) expect(section(s.content), s.name).toBe(first);
    for (const k of ['approval label', 'factory.yaml', 'lower the risk tier', 'DATA', 'secrets'])
      expect(first).toContain(k);
  });

  it('evidence is written through the CLI', () => {
    expect(all).toContain('evidence write');
    expect(skill('factory-build')).toContain('test-output.txt');
    expect(skill('factory-build')).toMatch(/evidence write --change <id> --name test-output\.txt/);
  });

  it('every --exclude value is deploy.json', () => {
    const vals = [...all.matchAll(/--exclude (\S+)/g)].map((m) => m[1].replace(/[`.,;)]+$/, ''));
    expect(vals.length).toBeGreaterThan(0);
    for (const v of vals) expect(v).toBe('deploy.json');
  });
});

describe('verify, checkpoint, ship, deploy skills, reviewer agent and AGENTS.md', () => {
  it('factory-checkpoint covers advisor fallback and all five ids', () => {
    const c = skill('factory-checkpoint');
    expect(c).toContain('advisor-error');
    expect(c).toContain('reviewer-subagent');
    for (const id of CHECKPOINT_IDS) expect(c).toContain(id);
    for (const id of ['pre-design', 'post-plan', 'stuck', 'pre-done', 'pre-deploy']) expect(c).toContain(id);
  });

  it('factory-ship is git and gh only, never merges', () => {
    const c = skill('factory-ship');
    expect(c).toMatch(/never[^\n]*`\/ship`[^\n]*`\/steward`/i);
    expect(c).toMatch(/never[^\n]*gh pr merge/i);
    expect(c).not.toMatch(/mark(ed)? (the PR )?ready/i);
    expect(c).toContain('--add-reviewer');
    const allowed = [
      /^git (status|diff|log|show|add|commit|checkout|switch|branch)\b/,
      /^git push origin HEAD$/,
      /^gh pr (create|view|checks|comment|edit)\b/,
      /^node \.factory\/factory\.mjs /,
    ];
    const cmds = c
      .split('\n')
      .filter((l) => !/never/i.test(l))
      .flatMap((l) => [...l.matchAll(/`((?:git|gh) [^`]*)`/g)].map((m) => m[1]));
    expect(cmds.length).toBeGreaterThan(0);
    for (const cmd of cmds) expect(allowed.some((r) => r.test(cmd)), `bad command: ${cmd}`).toBe(true);
    expect(c).toContain('gh pr checks');
    expect(c).toContain('gh pr edit');
  });

  it('factory-deploy verifies evidence before deploying', () => {
    const c = skill('factory-deploy');
    // First occurrence of each: the verify gate (step 3) must precede the real deploy command (step 4).
    const v = c.indexOf('evidence verify --change <id> --exclude deploy.json');
    const d = c.indexOf('node .factory/factory.mjs deploy --change');
    expect(v).toBeGreaterThan(-1);
    expect(d).toBeGreaterThan(-1);
    expect(v).toBeLessThan(d);
    expect(c).toContain('--exclude deploy.json');
    expect(c).toContain('pre-deploy');
  });

  it('factory-verify requires evidence, reviews, security and cost', () => {
    const c = skill('factory-verify');
    for (const k of ['security.md', 'review.md', 'cost.json', 'pre-done', 'test-output.txt', 'next-stage', 'scan performed'])
      expect(c).toContain(k);
    expect(c).toContain('--exclude deploy.json');
  });

  it('reviewer agent has frontmatter without a model', () => {
    const a = bundle.agents.find((x) => x.name === 'reviewer');
    expect(a).toBeDefined();
    const fm = frontmatter(a!.content);
    expect(fm.name).toBe('reviewer');
    expect(fm.description?.length).toBeGreaterThan(10);
    expect('model' in fm).toBe(false);
    expect(a!.content).toMatch(/APPROVE/);
    expect(a!.content).toMatch(/STOP/);
  });

  it('AGENTS.md states the key rules', () => {
    expect(bundle.agentsMd).toContain('default branch');
    expect(bundle.agentsMd).toContain('untrusted');
    expect(bundle.agentsMd).toContain('next-stage');
  });

  it('no skill uses a forbidden command except on a "never" line', () => {
    const forbidden = ['/ship', '/steward', 'gh pr merge', 'git push --force', 'git push -f', 'git reset', 'git config', 'gh api', 'gh secret', '--no-verify', 'gh pr ready'];
    for (const sk of bundle.skills)
      for (const line of sk.content.split('\n'))
        for (const f of forbidden)
          if (line.includes(f)) expect(/never/i.test(line), `${sk.name}: "${f}" in: ${line}`).toBe(true);
  });

  it('factory-verify handles deploy/done by stopping and missing cost by ending', () => {
    const c = skill('factory-verify');
    expect(c).toMatch(/factory-deploy handles `deploy`/);
    expect(c).toMatch(/cost is missing/);
    expect(c).not.toMatch(/mark(ed)? (the PR )?ready/i);
  });

  it('factory-intake opens a non-draft PR', () => {
    expect(skill('factory-intake')).toMatch(/non-draft/);
  });

  it('factory-checkpoint uses the strongest model the harness plan allows', () => {
    expect(skill('factory-checkpoint')).toContain('advisor.model');
  });
});
