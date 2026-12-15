# Documentation standard for spec, ticket and pull request: design

Status: approved by the owner on 2026-12-15. Nothing built.

## Intent

The agent writes specs and pull-request descriptions, and reviewers read them. Today the spec has most of the right sections but no fixed order, the pull request carries a one-line body ("Factory change issue-N for #N. Tier: medium. Evidence: …"), and tickets are free text. The owner wants the same sections, in the same order, every time, so reviewers know where to look and the agent always covers the same ground (owner, 2026-12-15).

## Who it serves (owner)

The agent (it writes them) and reviewers (they read them). Client teams filing tickets are served by a ticket form (owner decision).

## Goals

- One fixed core per document (spec, ticket, pull request), in a fixed order.
- No extra headings by repository type: a client usually has separate repositories for front-end, back-end and data (owner). Type-specific concerns go inside the core sections, from guidance in the skills, applied by the agent to the repository it is in.
- When Jira is configured at setup, every spec, pull request and ticket carries a Jira ticket id; when it is not, the id is skipped (owner).
- A mechanical check: a stage cannot finish with a required section missing or empty (owner chose approach A).
- A GitHub ticket form installed in client repositories (owner).
- The pull request shows a real description written from the evidence, plus facts the factory measures itself (size, test result).

## Non-goals

- The plan document's format (`plan.md`) — unchanged.
- Jira (separate roadmap item 10; the ticket fields here are its template).
- Changing who approves what, or any gate.
- Judging the quality of the writing; the check is about presence and order, reviewers judge content.
- Conventional Commits titles or release notes.

## Anti-goals

- A section filled with filler ("N/A") to pass the check where the section matters. Only sections marked optional below may say "None".
- Agent-written text claiming facts the factory did not measure (size, test results) without the measured value next to it.
- A ticket form that starts the factory by itself.

## Approaches (owner chose A)

| Approach | Trade-off |
|---|---|
| **A · Templates plus a check** | Headings fixed in the skills; the agent writes `pr.md` as evidence and the factory copies it into the pull request; a check refuses a stage with a missing section. Consistent, checkable, little code |
| B · Skill text only | Cheapest; nothing catches a skipped or renamed section, which defeats the goal |
| C · Structured data rendered by the factory | Most uniform; rigid, every new section is a code change |

Research behind the sections (2026-12-15): Google design docs and CL descriptions, Google small-CL guidance (~100 lines reasonable, ~1,000 too large), React, Kubernetes, Airflow, Next.js and dbt-core PR templates, dbt Labs' analytics PR template, GitHub issue-form docs, New Relic and Atlassian ticket guidance, Fowler on Given/When/Then. Sources are listed in the session's research report; the key URLs are in "References" below.

## Design

### Spec (`factory-evidence/<id>/spec.md`)

Exact headings, in this order:

```
# <Imperative title> (<id>[, #<issue>][, <JIRA-ID>])
## Problem
## Goals
## Non-goals
## Design
## Alternatives
## Acceptance criteria
## Risks and rollback
## Assumptions        (may say "None")
## Open questions     (may say "None")
```

- Acceptance criteria: a numbered list of testable statements; Given/When/Then for behaviour with state or inputs, a plain statement otherwise (migrations, performance budgets, docs).
- Non-goals: things someone could reasonably expect, not negated goals.
- Design: the approach and its trade-offs, briefly; not an implementation manual.

### Pull request (`factory-evidence/<id>/pr.md`, new evidence file)

```
# <Imperative title>
## Why
## What changed
## How verified
## Risk and rollback
## Out of scope     (may say "None")
```

- Written by the agent at `draft-spec` (Why, Out of scope, What changed as "planned", How verified as "not built yet") and rewritten at `verify` with the full picture.
- The factory (trusted, never the agent) sets the pull-request title to `<title> (<id>)`, or `<JIRA-ID> <title> (<id>)` when Jira is configured, and its body to: `pr.md` content, then a factory block it measures itself:
  - `Closes #<issue>` when the change came from an issue;
  - Size: lines added/removed and files changed against the default branch, excluding `factory-evidence/`; a warning line when over 400 changed lines (owner-accepted proposal; Google gives no hard limit);
  - Tests: the trusted test command and exit code from `test-result.json` when present;
  - Tier and the evidence folder link.
- The body is scrubbed for secrets and capped (GitHub's body limit, 65,536 characters; cut with a note); `@` mentions neutralised.
- When it is written:
  - `factory run` opens the pull request after its push with the body built from the worktree's `pr.md`.
  - The workflow updates title and body (`gh pr edit`, idempotent) at the end of every run that has a pull request, reading `pr.md` from the pushed branch tip it already trusts. One CLI subcommand builds the body; one shell line calls it.
  - If `pr.md` is missing or fails the check at that moment, the old one-line body and the title `Factory change <id>` are used, with a line saying the description is not ready. The copy step always re-runs the check, so an agent-written file never reaches the pull request unchecked.
- `Closes #<n>` comes from an `issue-<n>` change id only (local and CI alike).
- Size comes from `git diff --numstat <default-branch base>...<tip> -- . ':(exclude)factory-evidence'` in the trusted step; Tests from `test-result.json` (`command`, `exitCode`), which the trusted test run already writes.

### Repository type (guidance, no headings)

The skills tell the agent what the core sections must cover for the kind of repository it is in. There are no add-on headings and the check does not look for these items; reviewers do.

| Repository | Covered in |
|---|---|
| Front-end | How verified: before/after screenshots or a recording (or why there are none), accessibility and keyboard check, browser/device support |
| Back-end / API | Design and Risks and rollback: API or contract changes, migrations in backward-compatible steps, feature flags, monitoring/logging |
| Data pipeline | Design, How verified and Risks and rollback: schema changes, backfill plan, data checks (row counts, nulls, keys), downstream consumers affected |

### Jira ticket id

- New optional config: `jira: { projectKey: "<KEY>" }` in `factory.yaml` (set at setup; the installer adds a commented example). Without it, nothing below applies.
- With it, the Jira id (`<KEY>-<number>`, matching `^<KEY>-[1-9][0-9]*$`) is required:
  - in the ticket form (a required field "Jira ticket"; the installer renders the form with it only when `jira` is configured);
  - in the spec title line, checked by `checkDocument`;
  - in the pull-request title, which the factory sets from the spec, and in a `Jira: <id>` line of the factory block.
- The agent takes the id from the ticket; a ticket without one gives a spec the check refuses, so the change stops at `draft-spec` with the problem named. The id is untrusted text: only the validated form is used.
- Jira integration itself (reading tickets from Jira, updating them) is roadmap item 10, not this design.

### The check

- A new pure function `checkDocument(kind: 'spec' | 'pr', text, opts: { jiraKey?: string }): string[]` returns problems: a missing core heading, a heading out of order, an empty required section, any `##` heading other than the core ones, and, when `jiraKey` is set, a spec title without a valid Jira id. `###` and deeper headings are free inside any section.
- Empty: a required section is empty when it has no text, or only `N/A`, `NA`, `None`, `-`, `TBD` (case-insensitive, trailing punctuation ignored). Optional sections (Assumptions, Open questions, Out of scope) may say `None`.
- `evidence write --name spec.md|pr.md` refuses a document with problems and prints them (fast feedback to the agent).
- Trusted enforcement (the agent can write files without the CLI): `specDrafted` is true only for a well-formed spec; `pr.md` becomes required evidence for verify completion and must be well-formed. `draft-spec` needs only a well-formed spec (a `pr.md` written then is used if valid). A malformed document keeps the change at its stage, in CI and in local runs alike.
- `pr.md` is an ordinary evidence name (not reserved): the agent writes it with `evidence write`.

### Ticket form

The installer writes `.github/ISSUE_TEMPLATE/factory-change.yml` (a managed file, like the others it installs):

- title placeholder: an imperative sentence;
- Problem (required), Desired outcome (required), Acceptance criteria (optional), Links and context (optional), Out of scope (optional);
- no `labels:` key: a person adds `factory` to start it (owner-accepted proposal).

The intake skill maps the form's fields to the spec (Problem → Problem, Desired outcome → Goals, …); GitHub renders them as `### <label>` with `_No response_` for empty optional fields, which counts as empty. Free-text tickets still work.

- Not a protected path: the form shapes input, it is not part of the trust model. A client's own file of the same name is kept and skipped with a warning, as for other managed files.
- The ticket step's fallback to the pull request (when there is no issue) reads the pull-request title only, never the body, so agent-written text is not fed back to the agent as the ticket.

## Constraints

- The rendered workflow must stay under GitHub's 500 KB limit; the OpenCode workflow is at ~492 KB. The pull-request body work goes into the TypeScript CLI (one subcommand), called by one short shell line per place.
- Existing guarantees unchanged: trusted CLI and config from the default branch, protected paths, gates, verified code; ticket and `pr.md` text are untrusted data.
- Changes already open before the update keep working: `evidence init` writes `docStandard: 1` into `meta.json` for new changes, and every check (spec shape, `pr.md` required and well-formed) applies only when that marker is present. The marker is read inside `verifyEvidence` and the facts derivation; every code path that rewrites `meta.json` (`raise-tier`, the local run) must keep it.
- Tests first, no new runtime dependency.

## Calls made while writing this (owner may change)

- When the pull-request body is written (above) and the fallback when `pr.md` is not ready.
- Grandfathering by the `docStandard` marker only.
- No add-on headings; repository-type items are guidance inside the core sections (owner); no free `##` headings.
- The Jira key lives in `factory.yaml` as `jira.projectKey`; the form field is rendered only when it is set.
- The filler words that count as empty.
- The ticket form is not protected; the PR-body fallback is not used as ticket text.

## Left to the builder

- The exact Markdown parsing (heading levels, whitespace) and problem messages.
- Where the size and tests block is computed (CLI subcommand name and options).
- The issue-form YAML wording and descriptions.
- Docs layout (onboarding, workflow, README) and skill wording beyond the headings above.

## References

- https://www.industrialempathy.com/posts/design-docs-at-google/
- https://google.github.io/eng-practices/review/developer/cl-descriptions.html
- https://google.github.io/eng-practices/review/developer/small-cls.html
- https://raw.githubusercontent.com/facebook/react/main/.github/PULL_REQUEST_TEMPLATE.md
- https://raw.githubusercontent.com/kubernetes/kubernetes/master/.github/PULL_REQUEST_TEMPLATE.md
- https://raw.githubusercontent.com/dbt-labs/dbt-core/main/.github/pull_request_template.md
- https://docs.getdbt.com/blog/analytics-pull-request-template
- https://docs.github.com/en/communities/using-templates-to-encourage-useful-issues-and-pull-requests/syntax-for-issue-forms
- https://docs.newrelic.com/docs/agile-handbook/appendices/ticket-best-practices
- https://martinfowler.com/bliki/GivenWhenThen.html
