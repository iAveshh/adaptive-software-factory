import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const section = (text: string, heading: string): string => {
  const at = text.indexOf(`\n${heading}\n`);
  expect(at, heading).toBeGreaterThan(-1);
  const rest = text.slice(at + heading.length + 2);
  const end = rest.search(/\n## /);
  return end === -1 ? rest : rest.slice(0, end);
};

const services = readFileSync('docs/guides/services.md', 'utf8');

describe('outside services: recipes and runbook', () => {
  const introduction = services.slice(0, services.indexOf('\n## '));
  it('has the two recipes and says what the agent may not do', () => {
    expect(section(services, '## Testcontainers')).toContain('@testcontainers/postgresql');
    expect(section(services, '## Services in your own CI')).toContain('services:');
    expect(introduction).toContain('stack.testCommand');
    expect(introduction).toMatch(/no secret|no credential/);
  });
  it('the runbook has the Testcontainers row for the trial repository, with its result', () => {
    const book = readFileSync('acceptance/cloud-local.md', 'utf8');
    expect(book).toContain('EXECUTED 2026-12-21');
    expect(book).toMatch(/\| E0-1 \|[^\n]*Testcontainers[^\n]*factory-trial-pastebin[^\n]*\*\*Pass\*\*/);
  });
});

describe('local services (environments): guide, workflow page, runbook, skills', () => {
  const guide = section(services, '## Stand-ins under `environments`');
  it('the guide has the example, the naming rule, the re-install rule, client packs and the costs', () => {
    for (const word of ['environments:', 'ZFORGE_DB_URL', 're-run the install', 'zforge-packs/', 'thirdParty', 'image:postgres', 'localstack@1', 'gcp-emulators@1', 'azurite@1', 'container@1']) expect(guide, word).toContain(word);
    expect(section(services, '## When a service fails')).toMatch(/before any step of zforge runs/);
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
    for (const f of ['zforge-plan', 'zforge-build']) expect(readFileSync(`core/skills/${f}/SKILL.md`, 'utf8'), f).toContain('local-service variables');
  });
});

describe('needs and profiles (E1b): guide, workflow page, runbook', () => {
  const guide = section(services, '### Needs and profiles');
  it('the guide has the example, the commands, CODEOWNERS and the refusal', () => {
    for (const word of ['needs:', 'profile: local-only', 'profileSha256', 'zforge profile add', 'CODEOWNERS', 'aws-standard']) expect(guide, word).toContain(word);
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
  const guide = readFileSync('docs/guides/your-ci.md', 'utf8');
  it('the workflow section says what counts, the claim, the permissions and why the wait is a bounded poll', () => {
    for (const word of ['Zforge-Ci-Fix', 'checks: read', 'statuses: read', 'CODE SIG', 'bounded', 'check_suite', 'workflow_run', 'after-merge', 'ci-results.md', 'await-ci']) expect(wf, word).toContain(word);
    expect(wf).toMatch(/check_run[^\n]*not confirmed|not confirmed[^\n]*check_run/);
  });
  it('the guide has the example, the required checks, the fork rule and /zforge fix', () => {
    for (const word of ['ci:', 'requiredChecks', 'waitMinutes', 'fork', '/zforge fix', 'persist-credentials: false', 'services.md#when-a-service-fails']) expect(guide, word).toContain(word);
    // What row E1-5 saw: an image that cannot be pulled fails the job before zforge's own steps.
    expect(section(services, '## When a service fails')).toContain('Initialize containers');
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
    expect(readFileSync('core/skills/zforge-build/SKILL.md', 'utf8')).toContain('zforge-work/ci-results.md');
    expect(readFileSync('docs/superpowers/plans/2026-12-13-close-decisions-and-real-system-checks.md', 'utf8')).toMatch(/Q3[^\n]*tested offline only/);
  });
});
