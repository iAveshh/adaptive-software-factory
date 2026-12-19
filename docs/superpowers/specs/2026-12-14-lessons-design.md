# Lessons: one per change (short design)

Status: parked by the owner (2026-12-19). Built on the separate local branch `lessons`, not merged into `main`; the reasons are in item 6 of `docs/superpowers/plans/2026-12-13-close-decisions-and-real-system-checks.md`. Reviewed once by an Opus reviewer agent (read-only, 2026-12-14); its findings are applied below.

## Intent

Each change leaves a short lesson about the client's project, and later changes read it, so the same mistake or discovery is not paid for twice. A lesson counts only once a person has merged it.

## Goals

- A change can record one lesson. Recording none is normal.
- Later runs get the lessons on the default branch, and only those.
- Works the same on every harness.

## Non-goals

- Improving the factory itself from run data (section 8 of the 2026-12-09 design).
- Lessons from changes that fail or are closed unmerged. A person can add a `lesson.md` by hand.
- Sharing lessons between client repositories.

## Approaches

| Approach | Trade-off |
|---|---|
| **One file per change (chosen by the owner)** | No merge conflicts and no new write command; the pile grows, so what is read is capped |
| One shared `LESSONS.md` | Easy to read; parallel changes conflict and an agent can rewrite old lessons |
| A comment a person copies into `AGENTS.md` | Smallest build; likely skipped |

## Design

- **Where:** `factory-evidence/<id>/lesson.md`.
- **Who writes:** the agent in the `build` stage, with the existing `evidence write`. The workflow persists `lesson.md` from `build` only, as it already does for test output: a lesson saved by the `verify` or `deploy` agent would move the signature after it was taken, so verify would repeat or the deploy would be refused. It is not a reserved record name, so it is part of the verified-code signature: changing it after verification or after a high-tier review makes that verification stale, as for code.
- **What:** at most 1,000 bytes: what was learned about this project, and what to do next time. No ticket text copied, no secrets.
- **When to write none:** by default. Write one only for a fact or rule specific to this project that a later change would otherwise get wrong.
- **Who reads:** `draft-spec`, `draft-plan` and `build`.
- **How it reaches the agent:** the workflow, not the agent, collects `factory-evidence/*/lesson.md` from the default-branch commit it already trusts (`BASE_SHA`) into `factory-work/lessons.md` before the agent starts. It fetches that commit again if needed. Highest issue number first (the fetch is shallow, so file dates are not available); secrets scrubbed and control and zero-width characters removed (the agent can write the file without `evidence write`); each cut at 1,000 bytes; 16,000 bytes in all; the number left out is stated.
- **Approval:** merging the pull request. The workflow quotes the lesson in a pull request comment, inside a code block so that nothing is hidden or turned into a mention, and names any `lesson.md` the change adds or edits under another change id.
- **Trust:** a lesson is advice about the project. It cannot change gates, permissions or the factory's rules. Human merge is the control, and the protected-path guard limits what bad advice can do.
- **Not required:** `evidence verify` does not ask for it.

## Known limits

- The lesson is written before verify, review and deploy, where many real lessons appear. Adding one later moves the signature and repeats verification.
- It is only as good as what the approver reads before merging. Weak lessons push older ones past the cap.

## Left to the builder

Function names and the exact comment wording.
