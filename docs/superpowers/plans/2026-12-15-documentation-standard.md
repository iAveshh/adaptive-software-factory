# Documentation standard Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Specs, pull-request descriptions and tickets always have the same sections in the same order, checked mechanically, with a Jira ticket id when Jira is configured.

**Architecture:** One pure checker (`checkDocument`) used at write time (`evidence write`) and in the trusted facts/verification. The agent writes `pr.md` as evidence; a trusted CLI subcommand turns it plus measured facts into the pull-request title and body, set by the workflow and by `factory run`. The installer adds a GitHub ticket form; the skills carry the headings and repository-type guidance.

**Tech Stack:** TypeScript (NodeNext, strict), zod, vitest, bash (rendered workflow), `gh`. No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-15-documentation-standard-design.md` (approved 2026-12-15).

## Global Constraints

- Spec headings, exact and in order: title line `# <Imperative title> (<id>[, #<issue>][, <JIRA-ID>])`, then `## Problem`, `## Goals`, `## Non-goals`, `## Design`, `## Alternatives`, `## Acceptance criteria`, `## Risks and rollback`, `## Assumptions`, `## Open questions`.
- `pr.md` headings, exact and in order: `# <Imperative title>`, `## Why`, `## What changed`, `## How verified`, `## Risk and rollback`, `## Out of scope`.
- No other `##` headings; `###` and deeper are free. Optional sections (Assumptions, Open questions, Out of scope) may say `None`; a required section is empty when it has no text or only `N/A`, `NA`, `None`, `-`, `TBD` (case-insensitive, trailing punctuation ignored).
- Jira: optional `jira: { projectKey: "<KEY>" }` in `factory.yaml`; when set, the spec title carries an id matching `^<KEY>-[1-9][0-9]*$`; when unset, nothing about Jira applies.
- Grandfathering: `evidence init` writes `docStandard: 1` into `meta.json`; every check applies only when that marker is present; every path that rewrites `meta.json` keeps it.
- PR title `<title> (<id>)`, or `<JIRA-ID> <title> (<id>)` with Jira; body = `pr.md` + a factory block: `Closes #<n>` (from `issue-<n>` ids only), Size (`git diff --numstat` against the default-branch base, excluding `factory-evidence/`; a warning over 400 changed lines), Tests (`command`, `exitCode` from `test-result.json`), `Jira: <id>` when configured, tier and evidence folder. Scrubbed, `@` neutralised, capped at 65,536 characters with a note. If `pr.md` is missing or fails the check: title `Factory change <id>`, the old one-line body, and a line saying the description is not ready.
- The ticket step's fallback to the pull request reads its title only, never the body.
- Ticket form `.github/ISSUE_TEMPLATE/factory-change.yml`: managed, not protected, no `labels:` key; fields Problem (required), Desired outcome (required), Acceptance criteria, Links and context, Out of scope; plus "Jira ticket" (required) only when `jira` is configured.
- Rendered workflows stay under 500,000 bytes (OpenCode is ~492 KB): PR-body logic lives in the CLI; each shell call site is one short line.
- Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. `export PATH=$HOME/.local/node/bin:$PATH`. Never run the full suite inside a task.

## Review Focus

1. A change opened before the update (no `docStandard` in `meta.json`) with an old-shape spec: still advances past `draft-spec` and verify without `pr.md`. Test in Task 2.
2. `pr.md` containing a secret-looking string, an `@user` mention or 100 KB of text: the PR body is scrubbed, mentions neutralised, capped with a note. Test in Task 3.
3. Jira configured but the ticket has no id: the spec is refused with a message naming the missing id; the change stays at `draft-spec`. Test in Task 1 (checker) and Task 2 (facts).
4. A client repository that already has `.github/ISSUE_TEMPLATE/factory-change.yml` of its own: kept, warning printed. Test in Task 4.
5. `raise-tier` and a local run rewrite `meta.json`: `docStandard` survives. Test in Task 2.

---

### Task 1: The checker and the Jira setting

**Files:**
- Create: `src/evidence/document.ts`
- Modify: `src/config/schema.ts` (optional `jira: { projectKey }`, key `^[A-Z][A-Z0-9_]{1,9}$`)
- Test: `test/document.test.ts`, `test/config.test.ts`

**Interfaces:**
- Produces: `type DocKind = 'spec' | 'pr'`; `SPEC_HEADINGS`, `PR_HEADINGS` (readonly string arrays, the exact `##` texts); `checkDocument(kind: DocKind, text: string, opts?: { jiraKey?: string }): string[]` (problems, empty when fine); `specTitle(text: string): { title: string; jiraId: string | null } | null`; `FactoryConfig.jira?: { projectKey: string }`.

- [ ] **Step 1: Write the failing tests**

```ts
it('accepts a well-formed spec', () => { expect(checkDocument('spec', goodSpec)).toEqual([]); });
it('names a missing and an out-of-order heading', () => {
  expect(checkDocument('spec', without(goodSpec, '## Alternatives'))).toContain('missing section: Alternatives');
  expect(checkDocument('spec', swap(goodSpec, '## Goals', '## Non-goals'))).toContain('section out of order: Non-goals');
});
it('treats filler as empty only in required sections', () => {
  expect(checkDocument('spec', setBody(goodSpec, 'Design', 'N/A.'))).toContain('empty section: Design');
  expect(checkDocument('spec', setBody(goodSpec, 'Open questions', 'None'))).toEqual([]);
});
it('refuses an unknown ## heading and allows ### subheadings', () => {});
it('pr.md: same rules with PR_HEADINGS; Out of scope may be None', () => {});
it('with a Jira key the spec title must carry a valid id', () => {
  expect(checkDocument('spec', goodSpec, { jiraKey: 'ABC' })).toContain('spec title needs a Jira id like ABC-123');
  expect(checkDocument('spec', titled('# Show TB sizes (issue-19, #19, ABC-42)'), { jiraKey: 'ABC' })).toEqual([]);
  expect(checkDocument('spec', titled('# Show TB sizes (issue-19, ABC-0)'), { jiraKey: 'ABC' })).not.toEqual([]);
});
it('config accepts jira.projectKey and refuses a bad key', () => {});
```

- [ ] **Step 2: Run** `npx vitest run test/document.test.ts test/config.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** `src/evidence/document.ts` and the schema field.
- [ ] **Step 4: Run** the same — Expected: PASS; `npx tsc --noEmit` clean.
- [ ] **Step 5: Commit** `feat(evidence): document checker and the optional Jira key`

### Task 2: Enforce the standard (write time, facts, verification)

**Files:**
- Modify: `src/cli/evidence.ts` (init writes `docStandard: 1`; write refuses a malformed `spec.md`/`pr.md` when the marker is present; raise-tier keeps the marker), `src/gates/facts.ts` (`specDrafted` needs a well-formed spec when marked), `src/evidence/verify.ts` (`pr.md` required and well-formed when marked), `src/local/run-steps.ts` (keeps the marker when rewriting `meta.json`), `src/evidence/folder.ts` (meta type)
- Test: `test/evidence.test.ts`, `test/cli-facts-cost.test.ts`, `test/local-run.test.ts`

**Interfaces:**
- Consumes: `checkDocument`, `FactoryConfig.jira` (Task 1).
- Produces: `docStandardOf(meta: unknown): 0 | 1`; meta field `docStandard?: 1`.

- [ ] **Step 1: Write the failing tests**

```ts
it('evidence init marks new changes docStandard 1', () => {});
it('evidence write refuses a malformed spec.md and names the problems', () => { /* exit 1, stderr contains 'missing section: Design' */ });
it('a malformed spec does not count as drafted when marked; an unmarked old spec still does', () => {}); // Review Focus 1
it('verify needs a well-formed pr.md when marked, not when unmarked', () => {}); // Review Focus 1
it('Jira configured, spec title without an id: not drafted, problem named', () => {}); // Review Focus 3
it('raise-tier and a local run keep docStandard', () => {}); // Review Focus 5
```

- [ ] **Step 2: Run** `npx vitest run test/evidence.test.ts test/cli-facts-cost.test.ts test/local-run.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement.** The checks read the Jira key from the trusted config the caller already loads.
- [ ] **Step 4: Run** the same plus `npx vitest run test/local-trusted-facts.test.ts test/acceptance-check.test.ts` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(evidence): enforce the spec and pr.md standard for new changes`

### Task 3: Pull-request title and body

**Files:**
- Create: `src/cli/pr-body.ts`
- Modify: `src/cli/subcommands.ts`, `src/cli/main.ts`, `test/cli-support.test.ts`, `src/ci/script.ts` (one call after each run that has a PR; ticket fallback title-only), `src/local/run.ts` (`openPr` and its update use the same builder)
- Test: `test/pr-body.test.ts`, `test/workflow.test.ts`, `test/local-run.test.ts`

**Interfaces:**
- Consumes: `checkDocument`, `specTitle` (Task 1), `docStandardOf` (Task 2).
- Produces: `buildPrText(o: { id: string; evidenceDir: string; numstat: string; config: FactoryConfig; secrets: string[] }): { title: string; body: string; ready: boolean }` and CLI `factory pr-body --change <id> [--evidence-dir d] --numstat-file <f> --title-out <f> --body-out <f>`; shell: `tcli pr-body … && gh pr edit "$PR" --title "$(cat t)" --body-file b`.

- [ ] **Step 1: Write the failing tests**

```ts
it('builds title and body from pr.md and measured facts', () => {
  expect(r.title).toBe('Show sizes of 1 TB and more in TB (issue-19)');
  expect(r.body).toContain('Closes #19');
  expect(r.body).toMatch(/Size: \+12 −1 in 2 files/);
  expect(r.body).toContain('Tests: npm run test:factory && npm run typecheck → exit 0');
});
it('puts the Jira id first in the title and lists it when configured', () => { expect(r.title).toBe('ABC-42 Show sizes of 1 TB and more in TB (issue-19)'); });
it('warns over 400 changed lines', () => {});
it('falls back when pr.md is missing or malformed', () => { expect(r).toMatchObject({ title: 'Factory change issue-19', ready: false }); });
it('scrubs secrets, neutralises @mentions and caps at 65,536 characters', () => {}); // Review Focus 2
it('the workflow updates the PR in one short line and the ticket fallback reads the PR title only', () => {});
it('workflow size stays under 500,000 bytes for every harness', () => {});
it('factory run opens the PR with the built title and body', () => {});
```

- [ ] **Step 2: Run** `npx vitest run test/pr-body.test.ts test/workflow.test.ts test/local-run.test.ts test/cli-support.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement.** Reuse `scrubSecrets`; neutralise `@` as `@​`.
- [ ] **Step 4: Run** the same plus `npx vitest run test/conformance.test.ts test/workflow-exec.test.ts` and `npx vitest run test/workflow-exec-pipeline.test.ts -t "local runs"` — Expected: PASS.
- [ ] **Step 5: Commit** `feat: pull-request title and description from pr.md and measured facts`

### Task 4: Ticket form, skills and docs

**Files:**
- Modify: `src/install/install.ts` (write the form as a managed file; Jira field only with `jira`; commented `jira` example in the scaffolded `factory.yaml`), `core/skills/factory-intake/SKILL.md` (spec headings, form-field mapping, `_No response_` is empty, Jira id from the ticket, write `pr.md` draft), `core/skills/factory-verify/SKILL.md` (rewrite `pr.md` with the full picture), `core/skills/factory-build/SKILL.md` (repository-type guidance for How verified), `core/AGENTS.md` (one line pointing at the standard), `docs/onboarding.md`, `docs/workflow.md`, `README.md`
- Test: `test/install.test.ts`, `test/skills-lint.test.ts`, `test/acceptance-runbook.test.ts`

- [ ] **Step 1: Write the failing tests**

```ts
it('installs the ticket form without labels, with the Jira field only when configured', () => {});
it('keeps a client form of the same name and warns', () => {}); // Review Focus 4
it('skills name every spec and pr.md heading in order', () => { /* SPEC_HEADINGS and PR_HEADINGS appear in the intake and verify skills */ });
it('the repository-type guidance is present for front-end, back-end/API and data pipeline', () => {});
```

- [ ] **Step 2: Run** `npx vitest run test/install.test.ts test/skills-lint.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** the installer change, the skill text and the docs (headings, Jira setting, ticket form, `pr.md`, the 400-line size flag, the repository-type guidance table from the spec).
- [ ] **Step 4: Run** the same plus `npx vitest run test/acceptance-runbook.test.ts test/final-fixes.test.ts test/conformance.test.ts` — Expected: PASS.
- [ ] **Step 5: Commit** `feat: ticket form, skills and docs for the documentation standard`
