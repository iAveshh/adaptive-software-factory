import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const section = (text: string, heading: string): string => {
  const at = text.indexOf(`\n${heading}\n`);
  expect(at, heading).toBeGreaterThan(-1);
  const rest = text.slice(at + heading.length + 2);
  const end = rest.search(/\n## /);
  return end === -1 ? rest : rest.slice(0, end);
};

describe('outside services: recipes and runbook', () => {
  const guide = section(readFileSync('docs/onboarding.md', 'utf8'), '## Outside services');
  it('has the two recipes and says what the agent may not do', () => {
    expect(guide).toContain('### Recipe 1: Testcontainers');
    expect(guide).toContain('### Recipe 2: service containers in your own CI');
    expect(guide).toContain('stack.testCommand');
    expect(guide).toMatch(/no secret|no credential/);
  });
  it('the runbook has the Testcontainers row for the trial repository, not yet run', () => {
    const book = readFileSync('acceptance/cloud-local.md', 'utf8');
    expect(book).toContain('NOT YET EXECUTED');
    expect(book).toMatch(/\| E0-1 \|[^\n]*Testcontainers[^\n]*factory-trial-pastebin/);
  });
});
