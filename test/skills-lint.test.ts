import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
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
};

describe('core skills lint', () => {
  it('ships the three core skills', () => {
    expect(bundle.skills.map((s) => s.name)).toEqual(
      expect.arrayContaining(['factory-intake', 'factory-plan', 'factory-build']),
    );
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
});
