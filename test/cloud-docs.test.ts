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
  it('the runbook has the Testcontainers row for the trial repository, with its result', () => {
    const book = readFileSync('acceptance/cloud-local.md', 'utf8');
    expect(book).toContain('EXECUTED 2026-12-21');
    expect(book).toMatch(/\| E0-1 \|[^\n]*Testcontainers[^\n]*factory-trial-pastebin[^\n]*\*\*Pass\*\*/);
  });
});

describe('local services (environments): guide, workflow page, runbook, skills', () => {
  const guide = section(readFileSync('docs/onboarding.md', 'utf8'), '## Local services (environments)');
  it('the guide has the example, the naming rule, the re-install rule, client packs and the costs', () => {
    for (const word of ['environments:', 'FACTORY_DB_URL', 're-run the install', 'factory-packs/', 'thirdParty', 'image:postgres', 'localstack@1', 'gcp-emulators@1', 'azurite@1', 'container@1']) expect(guide, word).toContain(word);
    expect(guide).toMatch(/before any step of the factory runs/);
    expect(guide).toMatch(/last free Community release/);
    expect(guide).toMatch(/no secret|hold no secret/);
  });
  it('the workflow page has a Local resources section', () => {
    expect(readFileSync('docs/workflow.md', 'utf8')).toContain('\n## Local resources\n');
  });
  it('the runbook has the rows E1-1 to E1-5, each with a result', () => {
    const book = readFileSync('acceptance/cloud-local.md', 'utf8');
    for (const row of ['E1-1', 'E1-2', 'E1-3', 'E1-4', 'E1-5']) expect(book, row).toMatch(new RegExp(`\\| ${row} \\|[^\\n]*\\| (\\*\\*(Pass|Seen|Partly seen)|Left for the owner)[^\\n]*\\|\\n`));
    expect(book).toMatch(/\| E1-5 \|[^\n]*does not exist[^\n]*no comment is posted/);
  });
  it('the plan and build skills tell the agent to read the service variables from the environment', () => {
    for (const f of ['factory-plan', 'factory-build']) expect(readFileSync(`core/skills/${f}/SKILL.md`, 'utf8'), f).toContain('local-service variables');
  });
});

describe('needs and profiles (E1b): guide, workflow page, runbook', () => {
  const guide = section(readFileSync('docs/onboarding.md', 'utf8'), '### Needs and profiles');
  it('the guide has the example, the commands, CODEOWNERS and the refusal', () => {
    for (const word of ['needs:', 'profile: local-only', 'profileSha256', 'factory profile add', 'CODEOWNERS', 'aws-standard']) expect(guide, word).toContain(word);
    expect(guide).toContain('a name in both `needs` and `resources` is refused');
  });
  it('the workflow page says needs are resolved at install', () => {
    expect(section(readFileSync('docs/workflow.md', 'utf8'), '## Local resources')).toContain('needs');
  });
  it('the runbook has the row E1b-1, with its result', () => {
    expect(readFileSync('acceptance/cloud-local.md', 'utf8')).toMatch(/\| E1b-1 \|[^\n]*needs: \{ db: \{ type: postgres \} \}[^\n]*local-only[^\n]*\| \*\*Pass\*\*[^\n]*\|/);
  });
});

describe("the client's CI (C1): workflow page, guide, runbook, agent files", () => {
  const wf = section(readFileSync('docs/workflow.md', 'utf8'), '## Client CI (ci.enabled)');
  const guide = section(readFileSync('docs/onboarding.md', 'utf8'), '## Your CI in the loop');
  it('the workflow section says what counts, the claim, the permissions and why the wait is a bounded poll', () => {
    for (const word of ['Factory-Ci-Fix', 'checks: read', 'statuses: read', 'CODE SIG', 'bounded', 'check_suite', 'workflow_run', 'after-merge', 'ci-results.md', 'await-ci']) expect(wf, word).toContain(word);
    expect(wf).toMatch(/check_run[^\n]*not confirmed|not confirmed[^\n]*check_run/);
  });
  it('the guide has the example, the required checks, the fork rule and /factory fix', () => {
    for (const word of ['ci:', 'requiredChecks', 'waitMinutes', 'fork', '/factory fix', 'persist-credentials: false', 'E1-5']) expect(guide, word).toContain(word);
  });
  it('the flow, the triggers and the limits of the workflow page mention the ci stage', () => {
    const page = readFileSync('docs/workflow.md', 'utf8');
    expect(page).toMatch(/`ci`[^\n]*`await-ci`/);
    expect(section(page, '## Limits')).toContain('Client CI');
    expect(section(page, '## Triggers') + '\n').toContain('checks: read');
  });
  it('the runbook has the rows C1-1 to C1-7, each with a result or the reason it is left', () => {
    const book = readFileSync('acceptance/cloud-local.md', 'utf8');
    for (const row of ['C1-1', 'C1-2', 'C1-3', 'C1-4', 'C1-5', 'C1-6', 'C1-7']) expect(book, row).toMatch(new RegExp(`\\| ${row} \\|[^\\n]*\\| (\\*\\*(Pass|Seen|Partly seen)|Left for the owner)[^\\n]*\\|\\n`));
  });
  it('the agent files name the ci stage and the results file', () => {
    expect(readFileSync('core/AGENTS.md', 'utf8')).toMatch(/`ci`/);
    expect(readFileSync('core/skills/factory-build/SKILL.md', 'utf8')).toContain('factory-work/ci-results.md');
    expect(readFileSync('docs/superpowers/plans/2026-12-13-close-decisions-and-real-system-checks.md', 'utf8')).toMatch(/Q3[^\n]*tested offline only/);
  });
});
