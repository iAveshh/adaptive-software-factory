# Only reviewers approve specs and plans: implementation plan

> **For agentic workers:** use superpowers:test-driven-development for each task. Steps use checkbox syntax.

**Goal:** the setting `approvals.reviewersOnly` (default false) limits spec and plan approval to `reviewers`.

**Spec:** docs/superpowers/specs/2026-12-24-reviewers-only-approval-design.md (read it first)

## Global constraints

- Default behaviour and every default text stay byte for byte the same when the switch is off.
- The deploy label is never limited by the switch.
- Login comparison ignores case. Fail closed.
- `authorisedApprovals` has two callers that must not differ: `src/cli/stage.ts` (CI) and `src/local/trusted-facts.ts`.
- Do not change the version or `CHANGELOG.md`'s released sections; add an "Unreleased" section only if the file already uses one, else report it.

## Task 1: the setting

`src/config/schema.ts`: `approvals: z.strictObject({ reviewersOnly: z.boolean().default(false) }).prefault({})`, and the
rule "true needs at least one reviewer" next to the present `reviewers` check, with a message that names both settings.
`src/settings/catalog.ts`: a line in "Risk and approvals" after `reviewers`. Find how a list or boolean setting is wired
through `zforge settings set/unset`, `check` and setup, and make the new one work there. Regenerate `docs/settings.md`.

- [ ] Tests: default false; true with a reviewer passes; true with none fails; unknown key in `approvals` fails;
  `settings set approvals.reviewersOnly true` works, and is refused with an empty `reviewers`.

## Task 2: the gate

Extend `authorisedApprovals` in `src/github/client.ts` with the limit (a login list or undefined), applied to gates
`spec` and `plan` only, and pass it from both callers from one shared helper on the config.

- [ ] Tests: off: any writer counts. On: a writer outside the list does not count for spec and plan, and does count for
  deploy; a listed login counts in any letter case; a listed login with read access does not count; a listed bot does not
  count; when the newest event is a non-reviewer's re-add, the earlier reviewer's approval does not count.
- [ ] Test through the `next-stage` command and through the local-run facts, not only the helper.

## Task 3: tell people

- The comment for a label that does not count (see the spec), once per label event (marker with the event's id or time),
  posted while the change waits for that gate; none for a label older than the spec or plan it is about. Follow how
  `src/github/gate.ts` posts and dedupes its comments, and where the workflow calls it.
- Every text that says who approves a spec or plan: `src/github/gate.ts`, `src/github/ticket.ts`, `src/jira/report.ts`,
  `src/local/run.ts`, the assistant and setup texts, and the status app if it says who is waited for. Search for others.
- The status app's timeline and health treat a person's label as the end of the wait: with the switch on, a label that
  does not count must not end it. If the status app does not know the config, report that instead of guessing.

- [ ] Tests for the comment (once per event, names without `@`, not when the switch is off) and for each changed text.

## Task 4: documentation

`docs/onboarding.md`, `docs/workflow.md`, `docs/handoff.md`, `docs/settings.md` (generated) and the README's approval
table: one or two plain sentences each where approval is explained. Keep section headings (tests read them).
Add acceptance rows for a real run in `acceptance/` in the form its files use: a developer's label is refused with the
comment, a reviewer's remove and add moves the change, and the default lets a developer approve.
