import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { runHarnessScript } from '../src/ci/script.js';

const script = runHarnessScript('cmd', '', null, [], 'local');
const fn = /^stamped_comment\(\) \{\n[\s\S]*?\n\}\n/m.exec(script)![0];
const say = (names: string, was: string): string =>
  execFileSync('bash', ['-c', `set -euo pipefail\ncomment() { printf '%s' "$1"; }\n${fn}stamped_comment "$1" "s p t" "$2"`, '-', names, was], { encoding: 'utf8' })
    .replace(/^<!-- zforge:stamped spec=s plan=p ticket=t -->\n/, '');

describe('what a new stamp says, decided per document', () => {
  const NEW = (what: string): string => `**zforge recorded ${what}. An approval given before this comment does not count.**`;
  const box = (what: string): string => `> [!IMPORTANT]\n> **Your turn: approve ${what} again.**`;
  it('a first plan beside a recorded spec is not called changed', () => {
    expect(say(' plan.md', 'abc none')).toBe(NEW('the plan'));
    expect(say(' spec.md plan.md', 'none none')).toBe(NEW('the spec and the plan'));
  });
  it('a changed document asks for its approval again', () => {
    expect(say(' spec.md', 'abc none')).toBe(`**The spec changed. Earlier approvals of it no longer count.**\n\n${box('the spec')}`);
    expect(say(' spec.md plan.md', 'abc def')).toBe(`**The spec and the plan changed. Earlier approvals of them no longer count.**\n\n${box('the spec and the plan')}`);
    expect(say(' spec.md plan.md', 'abc none')).toBe(`**The spec changed. Earlier approvals of it no longer count.**\n\n${box('the spec')}\n\nzforge also recorded the plan. An approval given before this comment does not count.`);
  });
  it('a changed ticket voids the approvals of the spec', () => {
    expect(say(' ticket.md', 'abc def')).toBe(`**The ticket changed. Earlier approvals of the spec no longer count.**\n\n${box('the spec')}`);
    expect(say(' ticket.md', 'none none')).toBe(NEW('the ticket'));
  });
});
