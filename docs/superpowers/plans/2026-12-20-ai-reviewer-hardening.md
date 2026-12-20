# AI Reviewer Hardening Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the trusted code around the AI reviewer fail closed on findings it cannot read, hold carried findings to their record, check a verdict for every acceptance criterion, record evidence and outcomes, and give the reviewer precise instructions.

**Architecture:** All checks live in the trusted CLI step `review record` (`src/cli/review.ts`), which already validates the reviewer's `findings.json` and computes green. Three new factory-computed findings (`findings-dropped`, `criteria-unverified`, `criteria-unmet`) follow the pattern of `applyNoE2eFinding` in `src/review/e2e.ts`. The reviewer writes one more list (`criteria`) into the file it already writes. Nothing in `src/ci/`, `src/harness/` or the generated workflow changes.

**Tech Stack:** TypeScript (ESM), Node 22, zod, vitest. Run tests as a normal user, not root.

**Spec:** `docs/superpowers/specs/2026-12-20-ai-reviewer-hardening-design.md` (read it first: every id, title, body text, cap and state table is there). Background: the audit `docs/superpowers/specs/2026-12-20-ai-reviewer-audit.md` (its probe was a throwaway script) and the industry study `docs/superpowers/specs/2026-12-20-ai-reviewer-industry-research.md`.

## Global Constraints

- The agent gets no new right. No new allowed tool, file or command for the reviewer or the builder. The reviewer still writes only `factory-work/review/findings.json`, `e2e.md`, `e2e.json` and `data/**`.
- Do not edit `src/harness/*`, `src/ci/*`, `src/evidence/test-integrity.ts`, `src/cli/pr-body.ts` or `src/cli/ticket.ts` (other threads own the last three). If a task seems to need one of them, stop and report.
- The sha256 hashes in `test/workflow.test.ts` and the snapshot `test/__snapshots__/harness-reviewer.test.ts.snap` must not change. If one changes, the task touched something it must not: stop and report.
- Do not change `aiReview.enabled` or its default.
- A record written before this change (`ai-review.json` without the new fields) must still parse and must not be rewritten except by the next round. Every new record field is optional.
- `review record` keeps its flags. A bare-array `findings.json` is still read.
- Nothing the agent writes decides a gate: `raisedRound`, `closedRound`, `closedBy`, `outside`, `dropped` and the stored `criteria` are computed in trusted code and never copied from the agent's file.
- Agent text that is stored or posted goes through `clean()` (`src/review/findings.ts`): secrets scrubbed, no links, mentions or HTML, capped. Caps: finding `evidence` 1000, criterion `evidence` 600 (one line).
- The Review facts text has no quote, dollar sign, backtick or backslash (the workflow renders it inside double quotes).
- The Guardrails section of a skill stays word for word the same in all seven skills.
- Exact ids, titles and bodies are in the spec. Copy them; do not reword.
- Docs, comments and commit messages in short, simple English. Record a result only if it was seen.
- One implementer per file at a time. See "Order and parallel work".

## Review Focus

1. **A reviewer that copies a factory-computed finding forward** (`e2e-none-ran`, `findings-dropped`, `criteria-unverified`) from the previous record: this must not count as a dropped entry, or `findings-dropped` would never clear. Test in Task 1 (unit) and Task 5 (CLI).
2. **A previous record written before this change**: its findings have no `raisedRound`, `outside` or `evidence`. Carrying, closing and posting them must work, and no `raisedRound` may be invented. Tests in Task 4.
3. **Evidence text with `|`, a line break, an HTML comment, a mention, a secret or 60,000 characters**: the criteria table must stay one row per criterion, forge no hidden marker and keep the review under `BODY_CAP`. Tests in Task 3 (cleaning) and Task 6 (table).
4. **A round whose app did not start, or whose reviewer changed files**: CI then passes `{findings}` without the reviewer's `criteria`. The round must show the app-start or tamper finding only, not a second finding about criteria. Tests in Task 3 and Task 5.
5. **A second round on the same code** (it happens after a builder reply or a decision answer): a low marked `fixed` or `accepted` must still close; a high marked `fixed` must stay open; the round after the next push must be able to close it. Tests in Task 2.

## Planner's notes (where a decision was changed, and why)

Each of these is also marked **Planner** in the spec. The coordinator should accept or reverse them before Task 1 starts.

1. **D1, title.** Decided: a title like "<N> findings from the reviewer could not be read". Changed to the fixed title `Findings from the reviewer could not be read`, with the number in the body. The fingerprint is `file` + `title`; the no-progress pause (`noProgress`), the match of a comment thread to its finding (`findingThreads` in `src/review/post.ts`) and `applyNoE2eFinding`'s own comment all rely on a title that does not change between rounds.
2. **D1, what counts as dropped.** Decided: "any dropped entry". `applyNoE2eFinding` adds 1 to `dropped` when the reviewer wrote an entry with the id `e2e-none-ran`. The skill tells the reviewer to carry previous findings forward, so that happens. Counting it would raise `findings-dropped` every round. Only the three causes in `validateFindings` count (schema, repeated id, over the cap); an entry with a factory-computed id is put aside without counting.
3. **D2, the exemption.** Checked: the CODE SIG (`code_sig` in `src/ci/script.ts:1199-1204`) hashes the whole tree of the tip except the record files in `RECORD_NAMES` directly in `factory-evidence/<id>/`. So `pr.md`, `spec.md` and `plan.md` are outside it; source and test files are inside. The exemption for `PR description` is right for a real description finding. But `validateFindings` also moves a finding on a file outside the change to `PR description`, and that one would have been exempt too. Added: trusted code stores `outside: true` on such a finding and the code-change rule applies to it. Old records have no flag and stay exempt.
4. **D2, default.** `validateFindings` takes a new `codeChanged` flag. When it is not given it counts as `false` (fail closed), so every caller must say it. Effect to know: on unchanged code the reviewer can no longer withdraw a high or medium it now thinks was wrong; the override label is the only way until `/dismiss` exists.
5. **D3, the CI merge step.** `MERGE_FINDINGS` (`src/ci/script.ts:912`) writes `{findings:[...]}` when the app did not start, so the reviewer's `criteria` list is lost in that round; the tamper replacement (`TAMPER_FINDINGS`) has none. Fixing the merge would change `src/ci/script.ts` and the hashes. Instead the criteria check is held in a round whose input has an open `e2e-app-start`, `e2e-port-in-use`, `e2e-install-failed` or `reviewer-changed-files`. That round is not green anyway.
6. **D3, local runs.** `writeReviewEvidence` (`src/local/run-steps.ts:383`) writes `{ findings: list }` and would drop `criteria` in every local run. It must pass the list through (Task 5). This file was not on the list of files to read.
7. **D3, `not-met`.** The open high finding for a `not-met` criterion is looked for in the whole round, so a high the reviewer left out and the factory carried from the previous round counts too. Looking only at this round's file would raise `criteria-unmet` next to a high that is already open for the same criterion.
8. **D1 and D3, a dead end (Task 8, optional).** A not-green round goes to `ai-fix` (`src/gates/gates.ts:119-127`). The builder cannot fix `findings-dropped` or `criteria-unverified`. With only those open: a paid builder run that changes nothing, then `review fix-noop`, then `await-ai-review-help`; `/factory` there asks the builder again. Nothing runs the reviewer again on the same code, and the loop refuses `ai-review` twice in a row in one job ("stage ai-review did not advance", `src/ci/script.ts:3411-3418`). Task 8 sends such a round to `await-ai-review-help` at once and lets a person's `/factory` run the reviewer again. It changes the stage rule in `src/gates/gates.ts` (no agent right), so it needs a yes. Without it, the documents must say that only a push or the override label moves such a change. `e2e-none-ran` has the same dead end today and is not changed here.
9. **D4.** "No evidence given." is shown on an open high or medium that is not factory-computed. The factory's own findings have no evidence field and the line would read as a reproach.
10. **D6 (d).** `test/skills-lint.test.ts:244-254` requires the Guardrails section to be identical in all seven skills, so guardrail 4 cannot be reworded for this skill. The skill keeps its opening sentence and gains one line under "Never". Rewording guardrail 4 in all seven skills is possible but touches the builder's skills; not in this batch.
11. **D6 (b).** Checked: `test-output.txt` and `test-result.json` are written by the trusted test run after every build and verify run and persisted to `factory-evidence/<id>/` on the branch; the reviewer's work tree is brought to the pushed tip before it runs. The skill names them "when the files exist".
12. **Seen, not changed.** `e2e-app-start`, `e2e-port-in-use`, `e2e-install-failed` and `reviewer-changed-files` are in `TRUSTED_FINDING_IDS` (so the prompt never lists them) but only the reviewer's `fixed` closes them. The new "Previous findings" text still lets the reviewer close them, because it reads them in `ai-review.json`. Worth its own look later.

## Order and parallel work

| Step | Tasks that may run at the same time | Files each one owns |
|---|---|---|
| 1 | Task 1, Task 7 | T1: `src/review/findings.ts`, `test/review-findings.test.ts`. T7: `core/skills/factory-review/SKILL.md`, `test/skills-lint.test.ts` |
| 2 | Task 2, Task 3 | T2: `src/review/findings.ts`, `src/cli/review.ts`, `test/review-findings.test.ts`, `test/review-records.test.ts`. T3: `src/review/criteria.ts`, `test/review-criteria.test.ts` (both new) |
| 3 | Task 4 | `src/review/records.ts`, `src/review/prompt-facts.ts`, `test/review-records.test.ts`, `test/review-facts.test.ts` |
| 4 | Task 5, Task 6 | T5: `src/cli/review.ts`, `src/review/prompt-facts.ts`, `src/local/run-steps.ts`, `test/review-records.test.ts`, `test/review-facts.test.ts`, `test/local-run.test.ts`. T6: `src/review/post.ts`, `test/review-post.test.ts` |
| 5 | Task 8 (optional) | `src/review/records.ts`, `src/gates/facts.ts`, `src/gates/gates.ts`, `src/cli/stage.ts`, `src/review/post.ts`, their tests |
| 6 | Task 9 | docs, the sweep, the full run |

Task 7 touches no code and can run at any step. Every task leaves `npx vitest run --exclude 'test/workflow-exec-pipeline-*.test.ts'` green.

---

### Task 1: Read findings leniently, cap by severity, fail closed on drops (D1, D4 parsing)

**Files:**
- Modify: `src/review/findings.ts`
- Test: `test/review-findings.test.ts`

**Interfaces:**
- Produces, all exported from `src/review/findings.ts`:
  - `type ClosedBy = 'fix' | 'reply' | 'left-change' | 'trusted'`
  - `interface Finding` gains optional `evidence?: string; outside?: true; raisedRound?: number; closedRound?: number; closedBy?: ClosedBy` (only `evidence` is set in this task; the others are set in Tasks 2 and 4).
  - `const RANK: Record<Severity, number>` (now exported; values unchanged).
  - `const DROPPED_ID = 'findings-dropped'`
  - `const RESERVED_IDS: readonly string[] = ['findings-dropped', 'criteria-unverified', 'criteria-unmet']`
  - `function withTrustedFinding<T extends { findings: Finding[]; bodyOnly: Finding[] }>(v: T, previous: Finding[], open: Finding | null, id: string): T`. Removes any entry with `id` from `v`. `open` given: appends it to `bodyOnly`. `open` null: when `previous` holds `id` with status `open`, appends that previous finding with `status: 'fixed'` (without `line`); otherwise appends nothing. Does not mutate `v`.
  - `function applyDroppedFinding<T extends { findings: Finding[]; bodyOnly: Finding[] }>(v: T, o: { dropped: number; previous: Finding[] }): T`
  - `validateFindings` keeps its signature and return type. `dropped` now counts only: entries that fail the three rules, repeated ids, entries over the cap.
- Consumes: nothing from other tasks.

- [x] **Step 1: Write the failing tests** in `test/review-findings.test.ts` (it already has the helpers `raw`, `f`, `ctx`). Add `applyDroppedFinding` to the import.

```ts
describe('validateFindings lenient parsing (G1)', () => {
  const all = (x: ReturnType<typeof validateFindings>): Finding[] => [...x.findings, ...x.bodyOnly];
  it('keeps a finding whose optional fields are null, a numeric string or invalid', () => {
    for (const extra of [{ line: null }, { criterion: null }, { suggestion: null }, { evidence: null }, { line: '12' }, { criterion: 0 },
      { line: -3 }, { line: 1.5 }, { body: undefined }, { body: 7 }, { suggestion: 9 }, { status: 'done' }]) {
      const out = validateFindings([raw({ severity: 'high', ...extra })], ctx);
      expect(out.dropped, JSON.stringify(extra)).toBe(0);
      expect(all(out).map((x) => [x.id, x.severity, x.status]), JSON.stringify(extra)).toEqual([['f1', 'high', 'open']]);
    }
    expect(validateFindings([raw({ line: '12' })], ctx).findings[0]!.line).toBe(12);
    expect(validateFindings([raw({ criterion: '2' })], ctx).findings[0]!.criterion).toBe(2);
    expect('criterion' in validateFindings([raw({ criterion: 0 })], ctx).findings[0]!).toBe(false);
    expect(validateFindings([raw({ body: undefined })], ctx).findings[0]!.body).toBe('');
    expect('suggestion' in validateFindings([raw({ suggestion: null })], ctx).findings[0]!).toBe(false);
    expect(validateFindings([raw({ file: 5 })], ctx).bodyOnly[0]!.file).toBe('PR description');
  });
  it('drops only an invalid id, an invalid severity, an empty title, or an entry that is not an object', () => {
    const out = validateFindings([raw({ id: 'bad id' }), raw({ id: 'a', severity: 'critical' }), raw({ id: 'b', title: '  ' }),
      raw({ id: 'c', title: 5 }), 'nope', null, raw({ id: 'ok' })], ctx);
    expect(out.dropped).toBe(6);
    expect(all(out).map((x) => x.id)).toEqual(['ok']);
  });
  it('takes the 50 most severe (high, decision, medium, low), the earlier first within a severity, in the written order (G9)', () => {
    const lows = Array.from({ length: 50 }, (_, i) => raw({ id: `l${i}`, severity: 'low', title: `low ${i}` }));
    const highs = Array.from({ length: 10 }, (_, i) => raw({ id: `h${i}`, severity: 'high', title: `high ${i}` }));
    const out = validateFindings([...lows, ...highs], ctx);
    expect(all(out).map((x) => x.id).sort()).toEqual([...lows.slice(0, 40), ...highs].map((x) => x.id as string).sort());
    expect(out.findings.map((x) => x.id)).toEqual([...lows.slice(0, 40), ...highs].map((x) => x.id));
    expect(out.dropped).toBe(10);
  });
  it('keeps the same file and title at two lines; merges the same line, the more severe winning (G8)', () => {
    const two = validateFindings([raw(), raw({ id: 'f2', line: 15, body: 'again' })], ctx);
    expect(two.findings.map((x) => [x.id, x.line])).toEqual([['f1', 12], ['f2', 15]]);
    expect(two.dropped).toBe(0);
    expect(fingerprint(two.findings[0]!)).toBe(fingerprint(two.findings[1]!));
    const same = validateFindings([raw({ severity: 'low' }), raw({ id: 'f2', severity: 'high' })], ctx);
    expect(same.findings.map((x) => [x.id, x.severity])).toEqual([['f2', 'high']]);
    expect(same.dropped).toBe(0);
  });
  it('keeps evidence, cleaned and capped at 1000; blank or not a string is absent (D4)', () => {
    const out = validateFindings([raw({ evidence: `src/a.ts:12 i <= n @alice ${'x'.repeat(2000)}` })], ctx);
    expect(out.findings[0]!.evidence).toHaveLength(1000);
    expect(out.findings[0]!.evidence).not.toMatch(/@alice/);
    expect('evidence' in validateFindings([raw({ evidence: 5 })], ctx).findings[0]!).toBe(false);
    expect('evidence' in validateFindings([raw({ evidence: '  ' })], ctx).findings[0]!).toBe(false);
  });
  it('puts aside an entry with an id the factory computes, without counting it; copies no outcome field (Review Focus 1)', () => {
    const out = validateFindings([raw({ id: 'findings-dropped' }), raw({ id: 'criteria-unverified' }), raw({ id: 'criteria-unmet' }),
      raw({ raisedRound: 1, closedRound: 2, closedBy: 'fix', outside: true })], ctx);
    expect(out.dropped).toBe(0);
    expect(out.findings).toEqual([{ id: 'f1', severity: 'medium', file: 'src/a.ts', line: 12, title: 'Off by one', body: 'The loop skips the last item.', status: 'open' }]);
    expect(out.bodyOnly).toEqual([]);
  });
});

describe('applyDroppedFinding', () => {
  const none = { findings: [] as Finding[], bodyOnly: [] as Finding[], dropped: 0 };
  const BODY = (n: string, was: string): string => `${n} from the reviewer could not be read (an invalid id or severity, an empty title, a repeated id, or more than 50 findings) and ${was} left out, so this round is not green. The next review round clears this when every finding can be read. A person can add the label factory:ai-review-override to accept the review as it is.`;
  const was: Finding = { id: 'findings-dropped', severity: 'high', file: 'PR description', title: 'Findings from the reviewer could not be read', body: 'old', status: 'open' };
  it('adds one open high on the PR description while entries were dropped', () => {
    const out = applyDroppedFinding(none, { dropped: 3, previous: [] });
    expect(out.bodyOnly).toEqual([{ ...was, body: BODY('3 findings', 'were') }]);
    expect(applyDroppedFinding(none, { dropped: 1, previous: [] }).bodyOnly[0]!.body).toBe(BODY('1 finding', 'was'));
    expect(isGreen(out.bodyOnly, new Set())).toBe(false);
    expect(none.bodyOnly).toEqual([]);
  });
  it('closes an earlier open one when nothing was dropped, and otherwise adds nothing', () => {
    expect(applyDroppedFinding(none, { dropped: 0, previous: [was] }).bodyOnly).toEqual([{ ...was, status: 'fixed' }]);
    expect(applyDroppedFinding(none, { dropped: 0, previous: [] }).bodyOnly).toEqual([]);
    expect(applyDroppedFinding(none, { dropped: 0, previous: [{ ...was, status: 'fixed' }] }).bodyOnly).toEqual([]);
  });
});
```

Replace the existing test `merges findings with the same fingerprint, keeping the most severe`: delete its first three lines (the line 12 and line 15 case, now covered above) and keep its `sev` half unchanged.

- [x] **Step 2: Run** `npx vitest run test/review-findings.test.ts`. Expected: the new tests fail (`applyDroppedFinding` is not exported; `line: null` is dropped).

- [x] **Step 3: Implement** in `src/review/findings.ts`.
  - Replace the zod `rawFinding` parse with a lenient reader that follows the table "Reading one entry" in the spec (D1). Keep the id pattern `^[A-Za-z0-9_.-]{1,64}$`.
  - Order of work in `validateFindings`: read each entry (count the failures) → put aside entries whose id is in `RESERVED_IDS` (not counted) → drop repeated ids, first one wins (counted) → when more than `MAX_FINDINGS` remain, choose the 50 by `RANK`, the earlier first within a rank, and keep the chosen in their written order (the rest counted) → build each `Finding` as today → merge on the key `file`, `title`, raw `line` (`''` when absent), the lower `RANK` winning, not counted.
  - `evidence`: `clean(value, 1000, secrets)`, set only when the result is not blank.
  - Build each `Finding` field by field, as today. Never spread the raw entry.
  - `applyDroppedFinding`: `withTrustedFinding(v, o.previous, o.dropped > 0 ? <the finding from the spec, D1> : null, DROPPED_ID)`.
  - Update the doc comment of `validateFindings` to the new rules.

- [x] **Step 4: Run** `npx vitest run test/review-findings.test.ts test/review-records.test.ts test/review-e2e.test.ts`. Expected: PASS. Then `npx tsx /tmp/review/probe/probe.ts`. Expected lines: `P1 0 false 1`; every `P1b` line `dropped 0 green false`; `P5 dropped 10 highs kept 10`; `P6 kept 2 dropped 0`.

- [x] **Step 5: Commit**

```bash
git add src/review/findings.ts test/review-findings.test.ts
git commit -m "AI review: findings are read leniently, capped by severity, and a dropped one fails closed"
```

---

### Task 2: Hold carried findings to their record (D2)

**Files:**
- Modify: `src/review/findings.ts`, `src/cli/review.ts` (one argument in `reviewRecord`)
- Test: `test/review-findings.test.ts`, `test/review-records.test.ts`

**Interfaces:**
- Consumes: `RANK`, `Finding.outside` from Task 1.
- Produces: `validateFindings(raw, ctx)` where `ctx` gains `codeChanged?: boolean` (true when this round's CODE SIG differs from the previous record's `codeSig`, or there is no previous record; not given counts as `false`). `validateFindings` sets `outside: true` on a finding it moves to `PR description` because its file is not a changed path.

- [x] **Step 1: Write the failing tests** in `test/review-findings.test.ts`.

```ts
describe('carried findings are held to their record (G4, G2)', () => {
  const prev: Finding[] = [
    f({ id: 'h1', severity: 'high', title: 'Auth bypass' }),
    f({ id: 'l1', severity: 'low', title: 'Naming' }),
    f({ id: 'p1', severity: 'high', file: 'PR description', line: undefined, title: 'Description misstates the change' }),
    f({ id: 'o1', severity: 'high', file: 'PR description', line: undefined, title: 'Caller breaks', outside: true }),
    f({ id: 'x1', severity: 'high', title: 'Closed before', status: 'fixed' }),
  ];
  const v = (over: Record<string, unknown>, o: { codeChanged?: boolean; replies?: string[] } = {}): Finding => {
    const out = validateFindings([raw(over)], { ...ctx, previous: prev, replies: new Set(o.replies ?? []), ...(o.codeChanged === undefined ? {} : { codeChanged: o.codeChanged }) });
    return [...out.findings, ...out.bodyOnly][0]!;
  };
  it('keeps the file and title of the record and never lowers the severity (probe P2)', () => {
    const x = v({ id: 'h1', severity: 'low', file: 'src/b.ts', title: 'Reworded', status: 'accepted' }, { replies: ['h1'] });
    expect(x).toMatchObject({ id: 'h1', severity: 'high', file: 'src/a.ts', title: 'Auth bypass', status: 'open' });
    expect('line' in x).toBe(false);
    expect(v({ id: 'l1', severity: 'high', title: 'Naming' }).severity).toBe('high');
    expect(v({ id: 'h1', severity: 'high', title: 'Auth bypass', body: 'new text' })).toMatchObject({ body: 'new text', line: 12 });
  });
  it('fixed on an open high or medium about a file counts only when the code changed (probe P3)', () => {
    expect(v({ id: 'h1', status: 'fixed' }).status).toBe('open');
    expect(v({ id: 'h1', status: 'fixed' }, { codeChanged: false }).status).toBe('open');
    expect(v({ id: 'h1', status: 'fixed' }, { codeChanged: true }).status).toBe('fixed');
    expect(v({ id: 'h1', severity: 'low', status: 'fixed' }, { codeChanged: false }).status).toBe('open');
    expect(v({ id: 'o1', status: 'fixed' }, { codeChanged: false }).status).toBe('open');
    expect(v({ id: 'o1', status: 'fixed' }, { codeChanged: true })).toMatchObject({ status: 'fixed', file: 'PR description', outside: true });
  });
  it('the rule leaves a low, a description finding and an already fixed one alone (Review Focus 5)', () => {
    expect(v({ id: 'l1', severity: 'low', status: 'fixed' }, { codeChanged: false }).status).toBe('fixed');
    expect(v({ id: 'l1', severity: 'low', status: 'accepted' }, { codeChanged: false, replies: ['l1'] }).status).toBe('accepted');
    expect(v({ id: 'p1', status: 'fixed' }, { codeChanged: false }).status).toBe('fixed');
    expect(v({ id: 'x1', status: 'fixed' }, { codeChanged: false }).status).toBe('fixed');
    expect(v({ id: 'x1', status: 'open' }, { codeChanged: false }).status).toBe('open');
  });
  it('marks a finding on a file outside the change with outside: true', () => {
    expect(validateFindings([raw({ file: 'src/unchanged.ts' })], ctx).bodyOnly[0]).toMatchObject({ file: 'PR description', outside: true });
    expect('outside' in validateFindings([raw()], ctx).findings[0]!).toBe(false);
    expect('outside' in validateFindings([raw({ file: 'PR description' })], ctx).bodyOnly[0]!).toBe(false);
  });
});
```

In the existing `describe('validateFindings statuses')`, give its helper `v` the context `codeChanged: true` (its test `lets the reviewer mark a carried id fixed` is about a medium in a file).

In `test/review-records.test.ts` add `const SIG3 = 'c'.repeat(64);` and, in `describe('factory review record')`:

```ts
  it('fixed on a high counts only for changed code: the same CODE SIG keeps it open (probe P3)', async () => {
    expect(await record([finding()])).toBe(0);
    expect(await record([finding({ status: 'fixed' })])).toBe(0);
    expect(rec().findings[0]!.status).toBe('open');
    expect(rec().green).toBe(false);
    expect(await record([finding({ status: 'fixed' })], SIG2)).toBe(0);
    expect(rec().findings[0]!.status).toBe('fixed');
    expect(rec().green).toBe(true);
  });
```

In the existing test `a previous finding left out of the next round is carried forward unchanged (silence is never green)`, change the code of its third and fourth `record(...)` calls from `SIG2` to `SIG3` (the third call marks the high `h1` fixed; the round before it was on `SIG2`).

- [x] **Step 2: Run** `npx vitest run test/review-findings.test.ts test/review-records.test.ts`. Expected: the new tests fail (severity `low` is taken; `fixed` on the same code is accepted).

- [x] **Step 3: Implement.**
  - In `validateFindings`, look the entry's id up in `ctx.previous` (a `Map` by id). When found: `file` and `title` come from the previous finding; `severity` is the one with the lower `RANK`; `outside` is the previous one's; `line` is kept only when the entry's own `file` equals the held `file`. The body prefix "On <path> (not a file this change touches)" is still built from the entry's own `file`.
  - `trustedStatus` gets the held severity, the previous finding and `ctx.codeChanged === true`, and follows the state table in the spec (D2). "About a file": `file !== PR_DESCRIPTION || outside === true`.
  - A new finding moved to `PR description` because its file is not a changed path gets `outside: true`.
  - In `src/cli/review.ts`, `reviewRecord`: pass `codeChanged: prev === null || prev.codeSig !== codeSig` to `validateFindings`.

- [x] **Step 4: Run** `npx vitest run test/review-findings.test.ts test/review-records.test.ts test/review-post.test.ts test/cli-facts-cost.test.ts`. Expected: PASS. Then `npx tsx /tmp/review/probe/probe.ts`. Expected: `P2 [ [ 'high', 'open' ] ] green false` and `P3 same codeSig, green false`.

- [x] **Step 5: Commit**

```bash
git add src/review/findings.ts src/cli/review.ts test/review-findings.test.ts test/review-records.test.ts
git commit -m "AI review: a carried finding keeps its file, title and severity; fixed needs changed code"
```

---

### Task 3: Criteria verdicts, checked by trusted code (D3, the pure part)

**Files:**
- Create: `src/review/criteria.ts`
- Test: create `test/review-criteria.test.ts`

**Interfaces:**
- Consumes from `src/review/findings.ts`: `clean`, `oneLine`, `PR_DESCRIPTION`, `type Finding`, `withTrustedFinding` (Task 1).
- Produces, exported from `src/review/criteria.ts`:
  - `type Verdict = 'met' | 'not-met' | 'unverified'`
  - `interface CriterionVerdict { criterion: number; verdict: Verdict; evidence: string }`
  - `const CRITERIA_UNVERIFIED_ID = 'criteria-unverified'`, `const CRITERIA_UNMET_ID = 'criteria-unmet'`
  - `const HOLD_CRITERIA_IDS: readonly string[] = ['e2e-app-start', 'e2e-port-in-use', 'e2e-install-failed', 'reviewer-changed-files']`
  - `function parseCriteria(raw: unknown, secrets?: string[]): CriterionVerdict[]` (the valid entries of `raw.criteria`, at most 1000; `[]` for a bare array or no list)
  - `function checkCriteria(n: number, entries: CriterionVerdict[]): { criteria: CriterionVerdict[]; unverified: number[]; notMet: number[] }`
  - `function applyCriteriaFindings<T extends { findings: Finding[]; bodyOnly: Finding[] }>(v: T, o: { n: number | undefined; entries: CriterionVerdict[]; previous: Finding[]; round: Finding[] }): { validated: T; criteria?: CriterionVerdict[] }`. `n`: `criteriaCount` of the spec, `undefined` when the spec cannot be read. `round`: every finding of the round (this round's and the carried ones), for the `not-met` rule.

- [x] **Step 1: Write the failing tests** in `test/review-criteria.test.ts`.

```ts
import { describe, expect, it } from 'vitest';
import { applyCriteriaFindings, checkCriteria, CRITERIA_UNMET_ID, CRITERIA_UNVERIFIED_ID, parseCriteria, type CriterionVerdict, type Verdict } from '../src/review/criteria.js';
import { isGreen, RESERVED_IDS, type Finding } from '../src/review/findings.js';

const e = (criterion: number, verdict: Verdict = 'met', evidence = 'src/a.ts:12 returns 404; test missing-id passes'): CriterionVerdict => ({ criterion, verdict, evidence });
const none = { findings: [] as Finding[], bodyOnly: [] as Finding[], dropped: 0 };
const high = (criterion: number, over: Partial<Finding> = {}): Finding => ({ id: `h${criterion}`, severity: 'high', file: 'src/a.ts', criterion, title: `AC${criterion} fails`, body: 'b', status: 'open', ...over });
const UNVERIFIED: Finding = { id: 'criteria-unverified', severity: 'high', file: 'PR description', title: 'Acceptance criteria without a verdict', status: 'open',
  body: 'The spec lists 3 acceptance criteria. The reviewer gave no usable verdict for criteria 1, 2, 3: each needs one entry in the criteria list of findings.json with the verdict met or not-met and its evidence. The next review round clears this when every criterion has a verdict. A person can add the label factory:ai-review-override to accept the review without them.' };

describe('parseCriteria', () => {
  it('reads the criteria list of an object; a bare array or a missing list has none', () => {
    expect(parseCriteria({ findings: [], criteria: [e(1), { criterion: '2', verdict: 'not-met', evidence: ' GET /x\n gives 500 ' }] }))
      .toEqual([e(1), { criterion: 2, verdict: 'not-met', evidence: 'GET /x gives 500' }]);
    expect(parseCriteria([])).toEqual([]);
    expect(parseCriteria({ findings: [] })).toEqual([]);
    expect(parseCriteria({ criteria: 'x' })).toEqual([]);
    expect(parseCriteria(null)).toEqual([]);
  });
  it('leaves out an entry with an invalid number or verdict; evidence that is missing or not a string is empty', () => {
    expect(parseCriteria({ criteria: [{ criterion: 0, verdict: 'met', evidence: 'x' }, { criterion: 1, verdict: 'passed', evidence: 'x' }, 'nope', null,
      { criterion: 2, verdict: 'met' }, { criterion: 3, verdict: 'met', evidence: 7 }] }))
      .toEqual([{ criterion: 2, verdict: 'met', evidence: '' }, { criterion: 3, verdict: 'met', evidence: '' }]);
  });
  it('cleans the evidence like other agent text, on one line, capped at 600 (Review Focus 3)', () => {
    const [c] = parseCriteria({ criteria: [e(1, 'met', `@alice <!-- factory:finding h1 --> closes #3\nghp_abcdefghijklmnopqrstuvwxyz ${'y'.repeat(900)}`)] }, []);
    expect(c!.evidence).toHaveLength(600);
    expect(c!.evidence).not.toMatch(/@alice/);
    expect(c!.evidence).not.toContain('<!--');
    expect(c!.evidence).not.toContain('ghp_');
    expect(c!.evidence).not.toContain('\n');
  });
  it('reads at most 1000 entries', () => {
    expect(parseCriteria({ criteria: Array.from({ length: 1200 }, (_, i) => e(i + 1)) })).toHaveLength(1000);
  });
});

describe('checkCriteria', () => {
  it('gives one resolved entry for each criterion 1 to n; a number above n is ignored', () => {
    const r = checkCriteria(4, [e(1), e(2, 'not-met'), e(3, 'unverified'), e(9)]);
    expect(r.criteria).toEqual([e(1), e(2, 'not-met'), e(3, 'unverified'), { criterion: 4, verdict: 'unverified', evidence: '' }]);
    expect(r.unverified).toEqual([3, 4]);
    expect(r.notMet).toEqual([2]);
  });
  it('a verdict without evidence, or two entries that disagree, is unverified; two that agree count once', () => {
    expect(checkCriteria(1, [e(1, 'met', '')])).toEqual({ criteria: [{ criterion: 1, verdict: 'unverified', evidence: '' }], unverified: [1], notMet: [] });
    expect(checkCriteria(1, [e(1, 'met'), e(1, 'not-met')])).toEqual({ criteria: [{ criterion: 1, verdict: 'unverified', evidence: '' }], unverified: [1], notMet: [] });
    expect(checkCriteria(1, [e(1, 'met', ''), e(1, 'met')])).toEqual({ criteria: [e(1)], unverified: [], notMet: [] });
  });
});

describe('applyCriteriaFindings', () => {
  const ids = (x: { bodyOnly: Finding[] }): string[] => x.bodyOnly.map((f) => f.id);
  it('uses the reserved ids', () => {
    expect(RESERVED_IDS).toContain(CRITERIA_UNVERIFIED_ID);
    expect(RESERVED_IDS).toContain(CRITERIA_UNMET_ID);
  });
  it('criteria in the spec and no list: one open high naming every number, so not green (G3)', () => {
    const r = applyCriteriaFindings(none, { n: 3, entries: [], previous: [], round: [] });
    expect(r.validated.bodyOnly).toEqual([UNVERIFIED]);
    expect(isGreen(r.validated.bodyOnly, new Set())).toBe(false);
    expect(r.criteria).toEqual([1, 2, 3].map((n) => ({ criterion: n, verdict: 'unverified', evidence: '' })));
    expect(applyCriteriaFindings(none, { n: 2, entries: [e(1)], previous: [], round: [] }).validated.bodyOnly[0]!.body)
      .toContain('The spec lists 2 acceptance criteria. The reviewer gave no usable verdict for criterion 2: each needs');
    expect(none.bodyOnly).toEqual([]);
  });
  it('every criterion met with evidence adds nothing', () => {
    expect(applyCriteriaFindings(none, { n: 2, entries: [e(1), e(2)], previous: [], round: [] })).toEqual({ validated: none, criteria: [e(1), e(2)] });
  });
  it('not-met needs an open high finding with that criterion number, anywhere in the round', () => {
    const entries = [e(1), e(2, 'not-met', 'POST /items gives 500')];
    const r = applyCriteriaFindings(none, { n: 2, entries, previous: [], round: [] });
    expect(r.validated.bodyOnly).toEqual([{ id: 'criteria-unmet', severity: 'high', file: 'PR description', title: 'Acceptance criteria not met, with no finding', status: 'open',
      body: 'The reviewer marked criterion 2 as not met but raised no open high finding for it. What the reviewer saw:\n\n- Criterion 2: POST /items gives 500\n\nThe change is not green until the reviewer marks it met.' }]);
    expect(ids(applyCriteriaFindings(none, { n: 2, entries, previous: [], round: [high(2)] }).validated)).toEqual([]);
    for (const other of [high(2, { severity: 'medium' }), high(2, { status: 'fixed' }), high(1)]) {
      expect(ids(applyCriteriaFindings(none, { n: 2, entries, previous: [], round: [other] }).validated)).toEqual(['criteria-unmet']);
    }
    expect(applyCriteriaFindings(none, { n: 3, entries: [e(1, 'not-met', 'a'), e(2), e(3, 'not-met', 'c')], previous: [], round: [] }).validated.bodyOnly[0]!.body)
      .toBe('The reviewer marked criteria 1, 3 as not met but raised no open high finding for them. What the reviewer saw:\n\n- Criterion 1: a\n- Criterion 3: c\n\nThe change is not green until the reviewer marks them met.');
  });
  it('closes an earlier open one when the condition no longer holds; a spec without a list closes it too', () => {
    const was = { ...UNVERIFIED, body: 'old' };
    expect(applyCriteriaFindings(none, { n: 1, entries: [e(1)], previous: [was], round: [] }).validated.bodyOnly).toEqual([{ ...was, status: 'fixed' }]);
    const r = applyCriteriaFindings(none, { n: 0, entries: [e(1)], previous: [was], round: [] });
    expect(r.validated.bodyOnly).toEqual([{ ...was, status: 'fixed' }]);
    expect(r.criteria).toBeUndefined();
  });
  it('is held when the spec cannot be read, or this round has an open app-start or tamper finding (Review Focus 4)', () => {
    const was = { ...UNVERIFIED, body: 'old' };
    expect(applyCriteriaFindings(none, { n: undefined, entries: [], previous: [was], round: [] })).toEqual({ validated: none });
    for (const id of ['e2e-app-start', 'e2e-port-in-use', 'e2e-install-failed', 'reviewer-changed-files']) {
      const v = { ...none, bodyOnly: [{ id, severity: 'high', file: 'PR description', title: 't', body: 'b', status: 'open' } as Finding] };
      expect(applyCriteriaFindings(v, { n: 2, entries: [], previous: [was], round: v.bodyOnly }), id).toEqual({ validated: v });
    }
    const closed = { ...none, bodyOnly: [{ id: 'e2e-app-start', severity: 'high', file: 'PR description', title: 't', body: 'b', status: 'fixed' } as Finding] };
    expect(ids(applyCriteriaFindings(closed, { n: 2, entries: [], previous: [], round: closed.bodyOnly }).validated)).toEqual(['e2e-app-start', 'criteria-unverified']);
  });
});
```

- [x] **Step 2: Run** `npx vitest run test/review-criteria.test.ts`. Expected: FAIL, the module does not exist.

- [x] **Step 3: Implement** `src/review/criteria.ts`.
  - `parseCriteria`: `criterion` is read like a finding's `criterion` in Task 1 (a whole number above 0 or a string of digits). Evidence: `clean(oneLine(text), 600, secrets)`.
  - `checkCriteria`: the table in the spec (D3).
  - `applyCriteriaFindings`: held (return `{ validated: v }` untouched) when `o.n === undefined` or `v` holds an open finding whose id is in `HOLD_CRITERIA_IDS`. Otherwise call `withTrustedFinding` twice, once per id, with the open finding from the spec or `null`. With `o.n === 0` both are `null` and `criteria` is not returned. The "held" check looks at `v` (this round's input), never at `o.round`.
  - Bodies: exact copy from the spec; `criterion N` and `it` for one number, `criteria N, M` and `them` for more; `The spec lists 1 acceptance criterion.` when n is 1. Both bodies go through `sliceSafe(body, 2000)` (`src/cli/pr-body.ts`, import only).

- [x] **Step 4: Run** `npx vitest run test/review-criteria.test.ts`. Expected: PASS.

- [x] **Step 5: Commit**

```bash
git add src/review/criteria.ts test/review-criteria.test.ts
git commit -m "AI review: a verdict per acceptance criterion, checked by trusted code"
```

---

### Task 4: The record: new optional fields and outcome data (D5, storage for D1, D3, D4)

**Files:**
- Modify: `src/review/records.ts`, `src/review/prompt-facts.ts` (the id list only)
- Test: `test/review-records.test.ts`, `test/review-facts.test.ts`

**Interfaces:**
- Consumes: `Finding` fields and `ClosedBy` (Task 1), `CriterionVerdict` (Task 3).
- Produces:
  - `TRUSTED_FINDING_IDS` (in `src/review/prompt-facts.ts`) gains `'findings-dropped'`, `'criteria-unverified'`, `'criteria-unmet'`.
  - `interface ReviewRecord` gains `dropped?: number` and `criteria?: CriterionVerdict[]`.
  - `nextRecord(prev, input)`: `input` gains `dropped?: number` and `criteria?: CriterionVerdict[] | undefined`. The record gets `dropped` only when it is above 0 and `criteria` only when given. Every finding of the new record gets its outcome fields by the rules below.
  - The zod schemas accept the new optional fields: finding `evidence` (string), `outside` (literal `true`), `raisedRound`, `closedRound` (positive whole numbers), `closedBy` (the four values); record `dropped` (whole number, 0 or more), `criteria` (array of `{ criterion: positive whole number, verdict: 'met' | 'not-met' | 'unverified', evidence: string }`).

Outcome rules, per finding of the new round (`was` = the same id in `prev`, if any; `round` = the new round number):

| Case | `raisedRound` | `closedRound`, `closedBy` |
|---|---|---|
| no `was` | `round` | as below |
| `was` | `was.raisedRound` (absent stays absent) | as below |
| status `open` | | both removed |
| not open, and `was` was not open either | | `was`'s values, unchanged (absent stays absent) |
| not open, and `was` was open or there is no `was` | | `closedRound: round`; `closedBy`: `trusted` when the id is in `TRUSTED_FINDING_IDS`; else `reply` for status `accepted`; else `left-change` when the id is not among this round's validated findings (the factory closed it because its file left the change); else `fix` |

- [x] **Step 1: Write the failing tests.** In `test/review-facts.test.ts`, in the test that already checks `TRUSTED_FINDING_IDS`, add:

```ts
    for (const id of ['findings-dropped', 'criteria-unverified', 'criteria-unmet']) expect(TRUSTED_FINDING_IDS).toContain(id);
```

In `test/review-records.test.ts` (add `parseReviewRecord` to the import from `records.js`; `SIG3` exists since Task 2):

```ts
describe('nextRecord outcome fields (M1)', () => {
  const ctx = { changedFiles: ['src/a.ts'], hunks: { 'src/a.ts': [[10, 13]] as [number, number][] } };
  const opts = (codeSig: string) => ({ codeSig, at: 't', depth: 'balanced' as const, current: ctx, e2e: { passed: 0, failed: 0 }, answered: new Set<string>() });
  const empty = { findings: [] as Finding[], bodyOnly: [] as Finding[], dropped: 0 };
  const byId = (r: ReviewRecord, id: string): Finding => [...r.findings, ...r.bodyOnly].find((x) => x.id === id)!;
  const low = { id: 'l1', severity: 'low', title: 'Naming' };

  it('stamps raisedRound, then closedRound and closedBy, keeps them while closed, and removes them on a reopen', () => {
    const r1 = nextRecord(null, { ...opts(SIG1), validated: validateFindings([finding(), finding(low)], ctx) });
    expect(byId(r1, 'h1')).toMatchObject({ raisedRound: 1, status: 'open' });
    expect('closedRound' in byId(r1, 'h1')).toBe(false);
    const v2 = validateFindings([finding({ status: 'fixed' }), finding({ ...low, status: 'accepted' })],
      { ...ctx, previous: [...r1.findings, ...r1.bodyOnly], replies: new Set(['l1']), codeChanged: true });
    const r2 = nextRecord(r1, { ...opts(SIG2), validated: v2 });
    expect(byId(r2, 'h1')).toMatchObject({ raisedRound: 1, closedRound: 2, closedBy: 'fix' });
    expect(byId(r2, 'l1')).toMatchObject({ raisedRound: 1, closedRound: 2, closedBy: 'reply' });
    const r3 = nextRecord(r2, { ...opts(SIG2), validated: empty });
    expect(byId(r3, 'h1')).toMatchObject({ raisedRound: 1, closedRound: 2, closedBy: 'fix', status: 'fixed' });
    const v4 = validateFindings([finding({ status: 'open' })], { ...ctx, previous: [...r3.findings, ...r3.bodyOnly] });
    const h = byId(nextRecord(r3, { ...opts(SIG2), validated: v4 }), 'h1');
    expect(h).toMatchObject({ raisedRound: 1, status: 'open' });
    expect('closedRound' in h || 'closedBy' in h).toBe(false);
  });
  it('closedBy is left-change when the file left the change, and trusted for a factory-computed id', () => {
    const r1 = nextRecord(null, { ...opts(SIG1), validated: validateFindings([finding()], ctx) });
    const r2 = nextRecord(r1, { ...opts(SIG2), current: { changedFiles: ['src/b.ts'], hunks: {} }, validated: empty });
    expect(byId(r2, 'h1')).toMatchObject({ status: 'fixed', raisedRound: 1, closedRound: 2, closedBy: 'left-change' });
    const t: Finding = { id: 'findings-dropped', severity: 'high', file: 'PR description', title: 'Findings from the reviewer could not be read', body: 'b', status: 'open' };
    const d1 = nextRecord(null, { ...opts(SIG1), validated: { ...empty, bodyOnly: [t] }, dropped: 1 });
    const d2 = nextRecord(d1, { ...opts(SIG1), validated: { ...empty, bodyOnly: [{ ...t, status: 'fixed' }] }, dropped: 0 });
    expect(d1.dropped).toBe(1);
    expect('dropped' in d2).toBe(false);
    expect(byId(d2, 'findings-dropped')).toMatchObject({ raisedRound: 1, closedRound: 2, closedBy: 'trusted' });
  });
  it('stores the criteria given, and none when not given', () => {
    const criteria = [{ criterion: 1, verdict: 'met' as const, evidence: 'e' }];
    expect(nextRecord(null, { ...opts(SIG1), validated: empty, criteria }).criteria).toEqual(criteria);
    expect('criteria' in nextRecord(null, { ...opts(SIG1), validated: empty })).toBe(false);
  });
});

describe('records written before this change (Review Focus 2)', () => {
  const old: ReviewRecord = {
    round: 1, codeSig: SIG1, at: '2026-12-17T10:00:00.000Z', depth: 'balanced', restarts: 0,
    findings: [{ id: 'h1', severity: 'high', file: 'src/a.ts', line: 11, title: 'Null dereference', body: 'b', status: 'open' }],
    bodyOnly: [], e2e: { passed: 0, failed: 0 }, green: false,
    history: [{ round: 1, codeSig: SIG1, at: '2026-12-17T10:00:00.000Z', open: ['src/a.ts\u0000Null dereference'], serious: ['src/a.ts\u0000Null dereference'], counts: { high: 1, medium: 0, low: 0, decision: 0 } }],
  };
  const ctx = { changedFiles: ['src/a.ts'], hunks: { 'src/a.ts': [[10, 13]] as [number, number][] } };
  it('still parse, unchanged', () => {
    expect(parseReviewRecord(JSON.parse(JSON.stringify(old)))).toEqual(old);
  });
  it('a finding carried from one gets no raisedRound, but gets closedRound and closedBy when it closes', () => {
    const r2 = nextRecord(old, { codeSig: SIG2, at: 't', depth: 'balanced', current: ctx, e2e: { passed: 0, failed: 0 }, answered: new Set(),
      validated: { findings: [{ ...old.findings[0]!, status: 'fixed' }], bodyOnly: [], dropped: 0 } });
    expect('raisedRound' in r2.findings[0]!).toBe(false);
    expect(r2.findings[0]).toMatchObject({ status: 'fixed', closedRound: 2, closedBy: 'fix' });
  });
  it('the new optional fields survive a write and a read; a wrong value makes the record unreadable', () => {
    const now = { ...old, dropped: 2, criteria: [{ criterion: 1, verdict: 'not-met', evidence: 'e' }],
      findings: [{ ...old.findings[0]!, evidence: 'src/a.ts:11', outside: true, raisedRound: 1, closedRound: 2, closedBy: 'left-change' }] };
    expect(parseReviewRecord(JSON.parse(JSON.stringify(now)))).toEqual(now);
    expect(parseReviewRecord({ ...old, criteria: [{ criterion: 1, verdict: 'passed', evidence: 'e' }] })).toBeNull();
    expect(parseReviewRecord({ ...old, findings: [{ ...old.findings[0]!, closedBy: 'agent' }] })).toBeNull();
  });
});
```

- [x] **Step 2: Run** `npx vitest run test/review-records.test.ts test/review-facts.test.ts`. Expected: the new tests fail (zod strips the new fields; no outcome fields are set).

- [x] **Step 3: Implement.** Add the three ids to `TRUSTED_FINDING_IDS`. In `src/review/records.ts`: extend `findingSchema`, `recordSchema` and `ReviewRecord`; in `nextRecord`, after `roundFindings`, map every finding through the outcome rules (a new object per finding; `roundFindings` and `recheck` stay as they are). `records.ts` imports the value `TRUSTED_FINDING_IDS` from `./prompt-facts.js` (that file imports only a type from `records.ts`, so there is no cycle at run time).

- [x] **Step 4: Run** `npx vitest run test/review-records.test.ts test/review-facts.test.ts test/review-post.test.ts test/cli-facts-cost.test.ts test/gates.test.ts`, then `npx vitest run test/status-app` (the status app reads records through the same schema). Expected: PASS.

- [x] **Step 5: Commit**

```bash
git add src/review/records.ts src/review/prompt-facts.ts test/review-records.test.ts test/review-facts.test.ts
git commit -m "AI review record: dropped count, criteria, evidence and per-finding outcome fields"
```

---

### Task 5: Wire it into `review record`, the Review facts and local runs (D1, D3)

**Files:**
- Modify: `src/cli/review.ts` (`reviewRecord`), `src/review/prompt-facts.ts` (`reviewFactsText`), `src/local/run-steps.ts` (`writeReviewEvidence`)
- Test: `test/review-records.test.ts`, `test/review-facts.test.ts`, `test/local-run.test.ts`

**Interfaces:**
- Consumes: `applyDroppedFinding` (Task 1), `parseCriteria`, `applyCriteriaFindings` (Task 3), `nextRecord` with `dropped` and `criteria` (Task 4), `criteriaCount` (`src/evidence/document.ts`), `readSpecText` (`src/review/prompt-facts.ts`), `roundFindings` (`src/review/records.ts`).
- Produces:
  - `review record` writes `dropped` and `criteria` to `ai-review.json` and adds the three factory-computed findings. Flags and the stdout line are unchanged.
  - `reviewFactsText` adds one sentence when the spec lists criteria (exact text in the tests).
  - `writeReviewEvidence` writes `{ findings, criteria }` when the reviewer's file is an object whose `criteria` is an array (copied as it is; CI validates it), and `{ findings }` otherwise, also when the findings were replaced by the tamper finding.

The order inside `reviewRecord`, after `validateFindings` returns `v0`:

```ts
const dropped = v0.dropped;                                   // only validateFindings' own count (Planner's note 2)
const v1 = applyNoE2eFinding(v0, { ... });                    // as today
const spec = readSpecText(folder.root);
const r1 = roundFindings(prev, v1, current);
const c = applyCriteriaFindings(v1, { n: spec === undefined ? undefined : criteriaCount(spec),
  entries: parseCriteria(raw, secrets), previous, round: [...r1.findings, ...r1.bodyOnly] });
const validated = applyDroppedFinding(c.validated, { dropped, previous });
// then roundFindings + nextRecord as today, with `validated`, `dropped` and `criteria: c.criteria`
```

- [x] **Step 1: Write the failing tests.** In `test/review-records.test.ts`:

```ts
describe('factory review record: dropped findings fail closed (G1)', () => {
  const all = (): Finding[] => [...rec().findings, ...rec().bodyOnly];
  it('a high with "line": null is kept and the round is not green (probe P1)', async () => {
    expect(await record({ findings: [finding({ line: null })] })).toBe(0);
    expect(all().map((x) => [x.id, x.status])).toEqual([['h1', 'open']]);
    expect(rec().green).toBe(false);
    expect('dropped' in rec()).toBe(false);
  });
  it('a dropped entry adds findings-dropped and stores the count; a clean next round clears it', async () => {
    expect(await record([finding({ severity: 'critical' })])).toBe(0);
    expect(rec().dropped).toBe(1);
    expect(rec().green).toBe(false);
    expect(all().map((x) => [x.id, x.severity, x.status, x.title])).toEqual([['findings-dropped', 'high', 'open', 'Findings from the reviewer could not be read']]);
    expect(await record([])).toBe(0);
    expect(all().map((x) => [x.id, x.status, x.closedBy])).toEqual([['findings-dropped', 'fixed', 'trusted']]);
    expect('dropped' in rec()).toBe(false);
    expect(rec().green).toBe(true);
  });
  it('a reviewer that lists factory-computed findings causes no findings-dropped (Review Focus 1)', async () => {
    writeFileSync(cfg, E2E_CFG("start: 'node s.js', ready: 'http://localhost:1/', use: [api]"));
    expect(await record([], SIG1, { passed: 0, failed: 0 }, { log: '' })).toBe(0);
    const copied = [finding({ id: 'e2e-none-ran', status: 'fixed' }), finding({ id: 'findings-dropped', status: 'fixed' }), finding({ id: 'criteria-unverified' })];
    expect(await record(copied, SIG1, { passed: 0, failed: 0 }, { log: LOG1 })).toBe(0);
    expect(all().map((x) => [x.id, x.status])).toEqual([['e2e-none-ran', 'fixed']]);
    expect('dropped' in rec()).toBe(false);
    expect(rec().green).toBe(true);
  });
});

describe('factory review record: acceptance criteria (G3)', () => {
  const SPEC3 = '# Spec\n\n## Acceptance criteria\n\n- One\n- Two\n- Three\n';
  const spec = (text = SPEC3): void => writeFileSync(join(ev, ID, 'spec.md'), text);
  const c = (criterion: number, verdict = 'met', evidence = 'src/a.ts:11 does it; test x passes') => ({ criterion, verdict, evidence });
  const all = (): Finding[] => [...rec().findings, ...rec().bodyOnly];
  it('an empty findings list with no criteria is not green when the spec lists criteria; nor is a bare array', async () => {
    spec();
    expect(await record({ findings: [] })).toBe(0);
    expect(rec().green).toBe(false);
    expect(all().map((x) => [x.id, x.status])).toEqual([['criteria-unverified', 'open']]);
    expect(rec().criteria).toEqual([1, 2, 3].map((n) => ({ criterion: n, verdict: 'unverified', evidence: '' })));
    expect(await record([])).toBe(0);
    expect(rec().green).toBe(false);
  });
  it('a verdict with evidence for every criterion is green and clears the finding', async () => {
    spec();
    expect(await record({ findings: [] })).toBe(0);
    expect(await record({ findings: [], criteria: [c(1), c(2), c(3)] })).toBe(0);
    expect(rec().green).toBe(true);
    expect(rec().criteria).toEqual([c(1), c(2), c(3)]);
    expect(all().map((x) => [x.id, x.status, x.closedBy])).toEqual([['criteria-unverified', 'fixed', 'trusted']]);
  });
  it('not-met without an open high for the criterion adds criteria-unmet; with one, carried too, it does not', async () => {
    spec();
    const criteria = [c(1), c(2, 'not-met', 'POST /items gives 500'), c(3)];
    expect(await record({ findings: [], criteria })).toBe(0);
    expect(all().map((x) => [x.id, x.status])).toEqual([['criteria-unmet', 'open']]);
    expect(await record({ findings: [finding({ criterion: 2 })], criteria }, SIG2)).toBe(0);
    expect(all().map((x) => [x.id, x.status]).sort()).toEqual([['criteria-unmet', 'fixed'], ['h1', 'open']]);
    expect(await record({ findings: [], criteria }, SIG3)).toBe(0);
    expect(all().map((x) => [x.id, x.status]).sort()).toEqual([['criteria-unmet', 'fixed'], ['h1', 'open']]);
    expect(rec().green).toBe(false);
  });
  it('is skipped without a spec and with prose criteria; held in a round whose app did not start (Review Focus 4)', async () => {
    expect(await record({ findings: [] })).toBe(0);
    expect(rec().green).toBe(true);
    expect('criteria' in rec()).toBe(false);
    spec('# Spec\n\n## Acceptance criteria\n\nIt works.\n');
    expect(await record({ findings: [] }, SIG2)).toBe(0);
    expect(rec().green).toBe(true);
    spec();
    expect(await record([finding({ id: 'e2e-app-start', file: 'PR description', line: undefined, title: 'the app did not start' })], SIG3)).toBe(0);
    expect(all().map((x) => x.id)).toEqual(['e2e-app-start']);
    expect('criteria' in rec()).toBe(false);
  });
});
```

In `test/review-facts.test.ts`:

```ts
describe('acceptance criteria in the facts', () => {
  const AC = (body: string): string => `# Spec\n\n## Acceptance criteria\n${body}\n\n## Open questions\nNone\n`;
  const facts = (spec?: string): string => reviewFactsText({ e2e: undefined, appStarted: true, previous: null, spec });
  it('says how many criteria the spec lists and that each needs a verdict', () => {
    expect(facts(AC('- a\n- b\n- c'))).toBe('Review facts: The spec lists 3 acceptance criteria; findings.json needs a criteria list with one entry for each number 1 to 3, with a verdict (met, not-met or unverified) and its evidence, or the round is not green.');
    expect(facts(AC('1. a'))).toBe('Review facts: The spec lists 1 acceptance criterion; findings.json needs a criteria list with one entry for number 1, with a verdict (met, not-met or unverified) and its evidence, or the round is not green.');
  });
  it('says nothing for prose criteria, a missing section or no spec; comes before the open questions; no quote, dollar, backtick or backslash', () => {
    expect(facts(AC('It works.'))).toBe('');
    expect(facts('# Spec\n\n## Problem\nx\n')).toBe('');
    expect(facts()).toBe('');
    const both = facts('# Spec\n\n## Acceptance criteria\n- a\n\n## Open questions\n- q?\n');
    expect(both.indexOf('acceptance criterion')).toBeLessThan(both.indexOf('open question'));
    expect(both).not.toMatch(/["`$\\]/);
  });
});
```

In `test/local-run.test.ts`, next to `writeReviewEvidence commits the trusted e2e log ...` and with the same set-up (a work tree with `factory-work/review/`, an evidence folder):

```ts
    it('writeReviewEvidence passes the reviewer\'s criteria list through to review-findings.json, and only a list', async () => {
      const { writeReviewEvidence } = await import('../src/local/run-steps.js');
      const wt = mkdtempSync(join(root, 'crit-'));
      const evDir = join(wt, 'factory-evidence', ID);
      mkdirSync(evDir, { recursive: true });
      mkdirSync(join(wt, 'factory-work', 'review'), { recursive: true });
      const folder = { root: evDir, changeId: ID };
      const written = (): unknown => JSON.parse(readFileSync(join(evDir, 'review-findings.json'), 'utf8'));
      const put = (text: string): void => writeFileSync(join(wt, 'factory-work', 'review', 'findings.json'), text);
      const criteria = [{ criterion: 1, verdict: 'met', evidence: 'e' }];
      put(JSON.stringify({ findings: [], criteria }));
      expect(writeReviewEvidence(wt, folder, { tampered: false, startFinding: null, secrets: [] })).toBeNull();
      expect(written()).toEqual({ findings: [], criteria });
      expect(writeReviewEvidence(wt, folder, { tampered: true, startFinding: null, secrets: [] })).toBeNull();
      expect(written()).not.toHaveProperty('criteria');
      put('[]');
      expect(writeReviewEvidence(wt, folder, { tampered: false, startFinding: null, secrets: [] })).toBeNull();
      expect(written()).toEqual({ findings: [] });
      put('{"findings":[],"criteria":"x"}');
      expect(writeReviewEvidence(wt, folder, { tampered: false, startFinding: null, secrets: [] })).toBeNull();
      expect(written()).toEqual({ findings: [] });
    });
```

- [x] **Step 2: Run** `npx vitest run test/review-records.test.ts test/review-facts.test.ts`, and `npx vitest run test/local-run.test.ts -t "criteria list"`. Expected: the new tests fail.

- [x] **Step 3: Implement** the three changes. In `reviewFactsText` the new sentence goes right before the open-questions sentence. In `writeReviewEvidence` keep `findingsList` as it is and read `criteria` from the same parsed value.

- [x] **Step 4: Run** `npx vitest run test/review-records.test.ts test/review-facts.test.ts test/review-e2e.test.ts test/cli-facts-cost.test.ts`, then `npx vitest run test/local-run.test.ts`. Expected: PASS.

- [x] **Step 5: Commit**

```bash
git add src/cli/review.ts src/review/prompt-facts.ts src/local/run-steps.ts test/review-records.test.ts test/review-facts.test.ts test/local-run.test.ts
git commit -m "review record: dropped findings and unchecked acceptance criteria keep a round from green"
```

---

### Task 6: Post the evidence and the criteria table (D3, D4)

**Files:**
- Modify: `src/review/post.ts`
- Test: `test/review-post.test.ts`

**Interfaces:**
- Consumes: `Finding.evidence` (Task 1), `ReviewRecord.criteria` (Task 4), `TRUSTED_FINDING_IDS` (`src/review/prompt-facts.ts`).
- Produces: `findingText(f, cut?)` and `reviewPayload(...)` keep their signatures. New exported `criteriaTable(criteria: CriterionVerdict[]): { full: string; cut: string }`.

Texts:
- Under the body of a finding, before a suggestion block: `Evidence: <evidence>`. When the finding is open, `high` or `medium`, has no evidence and its id is not in `TRUSTED_FINDING_IDS`: `No evidence given.` Neither line when the text is cut (`cut = true`).
- The table is the first cuttable entry of the review body, after the head lines. `cut` is its first line only. Row verdicts read `met`, `not met`, `unverified`. An evidence cell: `|` written as `\|`, at most 300 characters then `…`, and `(none)` when empty. At most 50 rows: rows that are not `met` are taken first, then `met` rows, and the taken rows are shown in number order; when rows are left out the last line is `(<k> more in the review record ai-review.json)`.

- [x] **Step 1: Write the failing tests** in `test/review-post.test.ts` (helpers `f`, `record`, `SHA` exist).

```ts
describe('evidence and criteria in the posted review', () => {
  it('shows the evidence under the body, before the suggestion', () => {
    const p = reviewPayload(record({ findings: [f({ evidence: 'src/a.ts:11 x.y with x undefined', suggestion: 'x?.y' })] }), SHA);
    expect(p.comments[0]!.body).toBe('**HIGH** · Null dereference\n\nthe body\n\nEvidence: src/a.ts:11 x.y with x undefined\n\n```suggestion\nx?.y\n```\n\n<!-- factory:finding h1 -->');
  });
  it('says "No evidence given." on an open high or medium without evidence; never on a low, a decision or a factory-computed finding', () => {
    const rec = record({
      findings: [f(), f({ id: 'm1', severity: 'medium', line: 12, title: 'M' }), f({ id: 'l1', severity: 'low', line: 13, title: 'L' }), f({ id: 'd1', severity: 'decision', line: 14, title: 'D' })],
      bodyOnly: [f({ id: 'findings-dropped', file: 'PR description', line: undefined, title: 'Findings from the reviewer could not be read' })],
    });
    const p = reviewPayload(rec, SHA);
    expect(p.comments[0]!.body).toBe('**HIGH** · Null dereference\n\nthe body\n\nNo evidence given.\n\n<!-- factory:finding h1 -->');
    expect(p.comments[1]!.body).toContain('No evidence given.');
    expect(p.comments[2]!.body).not.toContain('No evidence given.');
    expect(p.comments[3]!.body).not.toContain('No evidence given.');
    expect(p.body).toContain('Findings from the reviewer could not be read');
    expect(p.body).not.toContain('No evidence given.');
  });
  it('shows the acceptance criteria as a table after the head lines; none without criteria (Review Focus 3)', () => {
    const rec = record({ criteria: [
      { criterion: 1, verdict: 'met', evidence: 'GET /items gives 200 | test lists-items' },
      { criterion: 2, verdict: 'not-met', evidence: 'POST /items gives 500' },
      { criterion: 3, verdict: 'unverified', evidence: '' },
    ] });
    const body = reviewPayload(rec, SHA).body;
    expect(body).toContain('Acceptance criteria: 1 of 3 met\n\n| # | Verdict | Evidence |\n|---|---|---|\n| 1 | met | GET /items gives 200 \\| test lists-items |\n| 2 | not met | POST /items gives 500 |\n| 3 | unverified | (none) |');
    expect(body.indexOf('Acceptance criteria:')).toBeGreaterThan(body.indexOf('Reviewed commit'));
    expect(body.indexOf('Acceptance criteria:')).toBeLessThan(body.indexOf('<!-- factory:ai-review-round 1 -->'));
    expect(reviewPayload(record(), SHA).body).not.toContain('Acceptance criteria');
  });
  it('keeps the table to 50 rows of at most 300 characters of evidence, rows that are not met first', () => {
    const criteria = Array.from({ length: 80 }, (_, i) => ({ criterion: i + 1, verdict: i === 79 ? 'not-met' as const : 'met' as const, evidence: 'e'.repeat(600) }));
    const body = reviewPayload(record({ criteria }), SHA).body;
    expect(body.length).toBeLessThanOrEqual(60_000);
    expect(body).toContain('Acceptance criteria: 79 of 80 met');
    expect(body).toContain(`| 49 | met | ${'e'.repeat(300)}… |`);
    expect(body).not.toContain('| 50 | met');
    expect(body).toContain('| 80 | not met |');
    expect(body).toContain('(30 more in the review record ai-review.json)');
  });
});
```

- [x] **Step 2: Run** `npx vitest run test/review-post.test.ts`. Expected: the new tests fail.

- [x] **Step 3: Implement** in `src/review/post.ts`. `reviewPayload` pushes `criteriaTable(rec.criteria)` as the first element of `entries` when `rec.criteria` has entries, so `capped()` cuts it last. Stored evidence is already cleaned and on one line; the table only escapes `|` and shortens.

- [x] **Step 4: Run** `npx vitest run test/review-post.test.ts`. Expected: PASS. An existing test that compares a whole high or medium comment body may now see the extra line `No evidence given.`: update that expected text, nothing else.

- [x] **Step 5: Commit**

```bash
git add src/review/post.ts test/review-post.test.ts
git commit -m "AI review post: evidence under each finding and the acceptance criteria table"
```

---

### Task 7: The reviewer's skill (D6)

**Files:**
- Modify: `core/skills/factory-review/SKILL.md`
- Test: `test/skills-lint.test.ts`

**Interfaces:**
- Consumes: the file shape of D3 and D4 (names only): `{ "findings": [ ... ], "criteria": [ ... ] }`, the entry `{ "criterion": 1, "verdict": "met", "evidence": "..." }`, the finding field `evidence`.
- Produces: skill text. No code depends on it.

Do not touch the `## Guardrails` section (it must stay the same in all seven skills). Keep every sentence the existing lint tests pin. No `core/skills/factory-build` or `factory-verify` change.

- [x] **Step 1: Write the failing lint test** in `test/skills-lint.test.ts`, in `describe('factory-review and fix mode')`. In the existing test `factory-review names its inputs, severities, output files and their shape`, replace the pinned string `'{ "findings": [ ... ] }'` with `'{ "findings": [ ... ], "criteria": [ ... ] }'` and add `'"evidence"'` to its list of quoted keys. Then add:

```ts
  it('factory-review: check before reporting, read around the diff, compare then judge each criterion, list only open previous findings', () => {
    const c = skill('factory-review');
    for (const k of [
      '## Reading the change', '## Acceptance criteria', '## Before you report',
      'read each file in `factory-work/changed-files.txt` in full, not only its changed lines',
      'search the repository for its callers and read them',
      'factory-evidence/<change-id>/test-output.txt', 'factory-evidence/<change-id>/test-result.json',
      'state what the criterion requires', 'give the verdict: `met`, `not-met` or `unverified`',
      'Do not start from the verdict',
      '{ "criterion": 1, "verdict": "met", "evidence": "..." }',
      'confirm it on the current code',
      'a problem that was there before this change, unless the change exposes it or breaks it',
      'style that a formatter or a linter covers',
      'a guess about code you did not read',
      'When you are not sure, check it or leave it out. An empty findings list is a valid review',
      'list each previous finding that is still open, and each one you close this round',
      'Report a problem in an unchanged file only when the change causes or exposes the problem',
      '- Never post a comment: where guardrail 4 below says to note an attempt in a PR comment, raise a `high` finding instead.',
    ]) expect(c, k).toContain(k);
    expect(c).not.toContain('carry each previous finding forward');
    expect(c).not.toContain('for a problem in an unchanged file, use `PR description` and name the file in the body');
    expect(c).not.toContain('Report real problems only, each once.');
    expect(c.indexOf('state what the criterion requires')).toBeLessThan(c.indexOf('give the verdict: `met`'));
    expect(c.indexOf('## Before you report')).toBeLessThan(c.indexOf('## Severities'));
  });
```

- [x] **Step 2: Run** `npx vitest run test/skills-lint.test.ts`. Expected: the new test and the changed pin fail.

- [x] **Step 3: Edit the skill.** The copy below is fixed; keep the document's existing style around it.

  1. **Steps.** Step 2 ends with a new sentence: `Then read the change itself (Reading the change, below).` Step 4 ends with: `Give every acceptance criterion a verdict (Acceptance criteria, below) and check each problem before you report it (Before you report, below).`
  2. **Inputs**, a new bullet after the pull request description bullet:
     `- the trusted test results, when the files exist: \`factory-evidence/<change-id>/test-output.txt\` (the output of the factory's own test run on this code) and \`factory-evidence/<change-id>/test-result.json\` (its command and exit code). The factory writes them, never the builder;`
  3. A new section after the Inputs section (after its closing paragraph about data):

     ```markdown
     ## Reading the change

     Read before you judge. The diff alone is not enough:

     - read each file in `factory-work/changed-files.txt` in full, not only its changed lines;
     - for every exported name the change adds, removes or alters, search the repository for its callers and read them;
     - read the tests that cover the changed behaviour;
     - read the trusted test results (Inputs), when they exist: a test named in an "AC<n>" line must be there and must have passed.
     ```
  4. A new section after `## End to end`:

     ```markdown
     ## Acceptance criteria

     Give every acceptance criterion of the spec a verdict. For each one, in the spec's order, work in these four steps and write the verdict last:

     1. state what the criterion requires;
     2. state what the code or the running app actually does, from the files you read and the responses you got;
     3. compare the two;
     4. give the verdict: `met`, `not-met` or `unverified` (you could not check it; say why in the evidence).

     Do not start from the verdict, and do not explain a fix here. A criterion that is `not-met` also gets a `high` finding with its `criterion` number; the fix goes in that finding.

     Hard rule: the factory counts the criteria in the spec itself. Write one entry per criterion in the `criteria` list of `findings.json` (Output, below). A criterion with no entry, with no evidence or with `unverified` keeps the round from green, and so does `not-met` without an open `high` finding for that criterion.
     ```
  5. **Review.** Its last paragraph becomes `Give a concrete fix in \`suggestion\` where you can.` Then a new section before `## Severities`:

     ```markdown
     ## Before you report

     For each problem, before you write it down:

     - confirm it on the current code: open the file and its callers and check that the problem is really there now;
     - put the evidence in `evidence`: the line, quoted, with its file and number; or the request you sent and the response; or the test and its result;
     - report it once.

     Do not report:

     - a problem that was there before this change, unless the change exposes it or breaks it;
     - style that a formatter or a linter covers;
     - "could be cleaner", or any other matter of taste;
     - a guess about code you did not read.

     When you are not sure, check it or leave it out. An empty findings list is a valid review; the `criteria` list is still required.
     ```
  6. **Previous findings.** Replace the sentence that starts `When there is a previous round, carry each previous finding forward` with: `When there is a previous round, list each previous finding that is still open, and each one you close this round, with the same \`id\`, \`severity\`, \`file\` and \`title\`, and set its \`status\`:` (the three bullets stay). After the bullets add: `Do not list a finding that was already \`fixed\` or \`accepted\` in the previous round, unless it is a problem again (then \`open\`). The factory keeps the \`file\` and \`title\` it first recorded and never lowers a severity. On a \`high\` or \`medium\` in a file, \`fixed\` counts only when the code changed since the previous round. Leave out the findings the factory computes itself (\`e2e-none-ran\`, \`findings-dropped\`, \`criteria-unverified\`, \`criteria-unmet\`): it sets their status.`
  7. **Output.** The paragraph on `findings.json` becomes: `\`factory-work/review/findings.json\` holds \`{ "findings": [ ... ], "criteria": [ ... ] }\`. Write \`"findings": []\` when there are none; the \`criteria\` list is needed whenever the spec lists acceptance criteria. A bare array of findings is still read, but it has no criteria, so it cannot be green when the spec lists any. Leave an optional field out when you have no value for it. Each finding:` The JSON example gains `"evidence": "..."` after `"body"`. In the `file` bullet, replace `for a problem in an unchanged file, use \`PR description\` and name the file in the body` with `Report a problem in an unchanged file only when the change causes or exposes the problem (a caller the change breaks): use \`PR description\` and name the file in the body`. Add a bullet after `title`: `- \`evidence\`: at most 1000 characters; what shows the problem (Before you report). A \`high\` or \`medium\` without it is posted with "No evidence given.";` After the finding bullets add:

     ````markdown
     Each entry of `criteria`:

     ```json
     { "criterion": 1, "verdict": "met", "evidence": "..." }
     ```

     - `criterion`: the criterion's number in the spec, from 1;
     - `verdict`: `met`, `not-met` or `unverified`;
     - `evidence`: one line, at most 600 characters: what the spec requires, what the code or the app does, and where (file and line, the request and its status, or the test name).
     ````
  8. **Thorough.** After the merge sentence add: `The \`criteria\` list comes from pass A.`
  9. **Never.** Add the bullet: `- Never post a comment: where guardrail 4 below says to note an attempt in a PR comment, raise a \`high\` finding instead.`

- [x] **Step 4: Run** `npx vitest run test/skills-lint.test.ts test/harness-reviewer.test.ts`. Expected: PASS, and `git status` shows no change under `test/__snapshots__/`.

- [x] **Step 5: Commit**

```bash
git add core/skills/factory-review/SKILL.md test/skills-lint.test.ts
git commit -m "factory-review skill: check before reporting, read around the diff, a verdict per criterion"
```

---

### Task 8 (optional, needs a yes; see Planner's note 8): a way out when only the reviewer's output is at fault

**Files:**
- Modify: `src/review/records.ts`, `src/gates/facts.ts`, `src/gates/gates.ts`, `src/cli/stage.ts`, `src/review/post.ts` (`pausedComment`)
- Test: `test/review-records.test.ts`, `test/gates.test.ts`, `test/cli-facts-cost.test.ts` (it holds the `aiReviewFactsOf` tests), the test file that checks `--facts.aiReview.<k> must be a boolean` (find it with `grep -rn "must be a boolean" test/`), `test/review-post.test.ts`

**Interfaces:**
- Produces:
  - `const REVIEWER_OWED_IDS: readonly string[] = ['findings-dropped', 'criteria-unverified']` and `function reviewerOwed(rec: ReviewRecord): boolean` in `src/review/records.ts`: true when at least one finding blocks green and every blocking finding, decisions aside, has an id in `REVIEWER_OWED_IDS`. "Blocks green" as in `isGreen`: a low that is `open`, a high or medium that is not `fixed`.
  - `AiReviewFacts` (`src/gates/gates.ts`) gains `reviewerOwed?: boolean`. `aiReviewFactsOf` sets it to `reviewedCode && !rec.green && reviewerOwed(rec)`.
  - `nextStage`: inside the not-green branch, right after the line that returns `'ai-review'` for unreviewed code, newer replies or answered decisions, add: when `ai.reviewerOwed === true`, return `ai.resumeRequested ? 'ai-review' : 'await-ai-review-help'`.
  - `parseAiReview` (`src/cli/stage.ts`): `reviewerOwed` is optional; when present it must be a boolean (same error text form as the others). Do not add it to `AI_BOOLS` (those are required).
  - `pausedComment`: when `reviewerOwed(rec)` and the pause is not a no-op fix, the first line is `AI review paused after round <n>: the reviewer's own output was incomplete, which the builder cannot fix.` and way (2) reads `comment \`/factory\` to run the reviewer again`.
- Consumes: the ids from Tasks 1 and 3.

- [x] **Step 1: Write the failing tests.**

In `test/gates.test.ts`, `describe('ai review stages')`:

```ts
  it('only reviewer-owed findings open => await-ai-review-help at once; /factory runs the reviewer again, never the builder', () => {
    expect(stage({ reviewedCode: true, reviewerOwed: true })).toBe('await-ai-review-help');
    expect(stage({ reviewedCode: true, reviewerOwed: true, resumeRequested: true })).toBe('ai-review');
    expect(stage({ reviewedCode: true, reviewerOwed: true, paused: true, resumeRequested: true })).toBe('ai-review');
    expect(stage({ reviewedCode: true, reviewerOwed: true, fixNoop: true })).toBe('await-ai-review-help');
    expect(stage({ reviewedCode: true, reviewerOwed: true, repliesNewer: true })).toBe('ai-review');
    expect(stage({ reviewedCode: false, reviewerOwed: true })).toBe('ai-review');
    expect(stage({ reviewedCode: true, reviewerOwed: true, overridden: true })).toBe('await-deploy-approval');
    expect(stage({ reviewedCode: true, reviewerOwed: false })).toBe('ai-fix');
  });
```

In `test/review-records.test.ts`:

```ts
describe('reviewerOwed', () => {
  const t = (id: string, over: Partial<Finding> = {}): Finding => ({ id, severity: 'high', file: 'PR description', title: id, body: 'b', status: 'open', ...over });
  const of = (bodyOnly: Finding[]): ReviewRecord => ({ round: 1, codeSig: SIG1, at: 't', depth: 'balanced', restarts: 0, findings: [], bodyOnly, e2e: { passed: 0, failed: 0 }, green: false, history: [] });
  it('is true only when every blocking finding, decisions aside, is findings-dropped or criteria-unverified', () => {
    expect(reviewerOwed(of([t('criteria-unverified'), t('findings-dropped')]))).toBe(true);
    expect(reviewerOwed(of([t('criteria-unverified'), t('d1', { severity: 'decision' }), t('old', { status: 'fixed' })]))).toBe(true);
    expect(reviewerOwed(of([t('criteria-unverified'), t('h1')]))).toBe(false);
    expect(reviewerOwed(of([t('criteria-unverified'), t('l1', { severity: 'low' })]))).toBe(false);
    expect(reviewerOwed(of([t('criteria-unmet')]))).toBe(false);
    expect(reviewerOwed(of([t('e2e-none-ran')]))).toBe(false);
    expect(reviewerOwed(of([t('criteria-unverified', { status: 'fixed' })]))).toBe(false);
    expect(reviewerOwed(of([]))).toBe(false);
  });
});
```

In `test/cli-facts-cost.test.ts`, next to the `aiReviewFactsOf` tests and with their helpers: a record with only an open `criteria-unverified` gives `reviewerOwed: true` for the record's code and `false` for other code; a green record gives `false`.

In the `next-stage` facts test: `--facts` with `aiReview.reviewerOwed: "yes"` fails with `--facts.aiReview.reviewerOwed must be a boolean`; without the key it is accepted.

In `test/review-post.test.ts`, next to the `pausedComment` tests:

```ts
  it('a pause for the reviewer\'s own omissions says so and offers to run the reviewer again', () => {
    const owed = f({ id: 'criteria-unverified', file: 'PR description', line: undefined, title: 'Acceptance criteria without a verdict' });
    const body = pausedComment(record({ findings: [], bodyOnly: [owed] }), {}, 'a'.repeat(64));
    expect(body).toContain("AI review paused after round 1: the reviewer's own output was incomplete, which the builder cannot fix.");
    expect(body).toContain('(2) comment `/factory` to run the reviewer again;');
    expect(body).not.toContain('have the builder try');
    expect(pausedComment(record(), {}, 'a'.repeat(64))).toContain('have the builder try the open findings once more');
  });
```

- [x] **Step 2: Run** `npx vitest run test/gates.test.ts test/review-records.test.ts test/cli-facts-cost.test.ts test/review-post.test.ts`. Expected: the new tests fail.

- [x] **Step 3: Implement** as in Interfaces. No change to `src/ci/`: the loop already runs whatever stage `next-stage` prints, and `review paused` already posts the comment at `await-ai-review-help`.

- [x] **Step 4: Run** the same command plus `npx vitest run test/workflow.test.ts test/status-app`. Expected: PASS, hashes unchanged.

- [x] **Step 5: Commit**

```bash
git add src/review/records.ts src/gates/facts.ts src/gates/gates.ts src/cli/stage.ts src/review/post.ts test/
git commit -m "AI review: when only the reviewer's own output is at fault, wait for a person and run the reviewer again"
```

---

### Task 9: Documents, the sweep of other tests, and the full run (D7)

**Files:**
- Modify: `docs/cli.md`, `docs/workflow.md`, `docs/status.md`, `docs/onboarding.md` (only if Task 8 landed), `docs/superpowers/specs/2026-12-16-ai-reviewer-design.md`, this plan (tick the boxes, record what was seen)

**Interfaces:** none.

- [x] **Step 1: Documents.**
  - `docs/cli.md`, row `review record`: lenient reading and the three drop rules; the cap by severity; `findings-dropped`; held file, title and severity; `fixed` needs a changed CODE SIG (and what the CODE SIG covers); the `criteria` list, `criteria-unverified`, `criteria-unmet`, when the check is skipped or held; the new record fields `dropped`, `criteria`, `evidence`, `outside`, `raisedRound`, `closedRound`, `closedBy`. Row `review facts`: the criteria sentence. Row `review post`: the evidence line, "No evidence given.", the criteria table.
  - `docs/workflow.md`, section "AI review": the bullets "Findings and green" (green also needs no open factory-computed finding; an empty list is green only when the spec lists no criteria) and "Posting"; the local-run paragraph that names `review-findings.json` (the `criteria` list travels in it). In the limits list add: the criteria check is held in a round whose app did not start; a spec with prose criteria is not checked.
  - If Task 8 landed: `docs/workflow.md` (the stage rule), `docs/onboarding.md` "Pause and override". If it did not: say in `docs/workflow.md` that with only `findings-dropped` or `criteria-unverified` open, a push or the override label is the way on.
  - `docs/status.md`: a dated entry at the top (what landed, what was run and seen), and the AI reviewer line.
  - `docs/superpowers/specs/2026-12-16-ai-reviewer-design.md`: a last section `## Amendments 2026-12-20` with one line per decision D1 to D6 and a link to the new design.

- [x] **Step 2: The sweep.** Run each and fix only what this batch explains. Expected state of every user of the changed code:

| File | Uses | Expected |
|---|---|---|
| `test/review-findings.test.ts` | `validateFindings` | changed in Tasks 1 and 2 (the merge test; `codeChanged: true` in the statuses helper) |
| `test/review-records.test.ts` | `review record`, `nextRecord`, `ReviewRecord` | changed in Tasks 2, 4, 5 (the `SIG3` change in the "silence is never green" test). Its other CLI tests write no `spec.md`, so the criteria check is skipped for them |
| `test/review-e2e.test.ts`, `test/review-restart.test.ts`, `test/review-http.test.ts` | `applyNoE2eFinding`, records | no change expected |
| `test/review-facts.test.ts` | `reviewFactsText`, `TRUSTED_FINDING_IDS` | changed in Tasks 4 and 5; its other specs have no criteria list |
| `test/review-post.test.ts` | `ReviewRecord`, `findingText` | Task 6; a whole-body comparison of a high or medium may need the line `No evidence given.` |
| `test/cli-facts-cost.test.ts` | writes records, calls `review record` once for argument checks | no change expected (Task 8 adds tests) |
| `test/gates.test.ts`, `test/command.test.ts`, `test/local-trusted-facts.test.ts` | facts, record names | no change expected (Task 8 adds tests to the first) |
| `test/local-run.test.ts` | stub reviewers that write `factory-work/review/findings.json` (the `ai-review` scenarios, around lines 1200 to 1350) | no change needed: a local run does not record; CI does. Only the new `writeReviewEvidence` test (Task 5). Its facts assertion uses `toContain`, so one more sentence does not break it |
| `test/workflow-exec-ai-review.test.ts` | stub reviewer at line 20 writes `{"findings":[...]}`; local commits with `review-findings.json` (lines 353 to 405) | no change needed: these tests run the **fake** CLI (`FAKE_CLI` in `test/helpers/workflow-exec.ts`), whose `review record` writes nothing. No stub needs a `criteria` list |
| `test/helpers/workflow-exec.ts` | `FAKE_CLI`; `human-findings.json` (the `/factory fix` input, not the reviewer's file) | no change |
| `test/helpers/workflow-exec-pipeline.ts`, `test/workflow-exec-pipeline-*.test.ts` | the real bundled CLI; `PIPE_SPEC` has **two** list criteria | no change today: `aiReview` is off in the pipeline, so no reviewer runs and `review record` is never called. **If the thread that owns `aiReview.enabled` turns it on for these tests, its stub reviewer must write** `"criteria":[{"criterion":1,"verdict":"met","evidence":"test/feature.test.js passes"},{"criterion":2,"verdict":"met","evidence":"the log line is written"}]` **next to `findings`, or every round is not green** |
| `test/workflow-exec-scripts-2.test.ts`, `test/workflow.test.ts` | the rendered workflow | hashes must be unchanged. A changed hash means a forbidden file was touched |
| `test/__snapshots__/harness-reviewer.test.ts.snap` | the reviewer's command line | must be unchanged |
| `test/status-app*.test.ts`, `test/fixtures/status-app/` | `parseReviewRecord` on old records | no change; they prove old records still parse |
| `test/skills-lint.test.ts` | the skill | Task 7 |

  Check with: `grep -rln "validateFindings\|nextRecord\|ReviewRecord\|roundFindings\|parseReviewRecord\|reviewFactsText\|findingText\|reviewPayload\|writeReviewEvidence" test src` and compare with the table; a file not in the table is a gap to report.

- [ ] **Step 3: The probe.** `npx tsx /tmp/review/probe/probe.ts`. Expected: `P1 0 false 1`; `P1b` all `dropped 0 green false`; `P2 ... 'high', 'open' ... green false`; `P3 same codeSig, green false`; `P5 dropped 10 highs kept 10`; `P6 kept 2 dropped 0`. `P4 ... false` and `P5 empty green true` stay as they were: the round cap (G7) is not in this batch, and the probe calls `nextRecord` without a spec, where the criteria check does not run.

- [ ] **Step 4: The full run** (from `docs/handoff.md`, section 11; as a normal user, not root):

```bash
npm run typecheck
npm run bundle
npx vitest run --exclude 'test/workflow-exec-pipeline-*.test.ts'
npx vitest run test/workflow-exec-pipeline-
git diff --stat "$BASE" -- src/ci src/harness test/__snapshots__ test/workflow.test.ts   # BASE: the commit that added this plan; expected: no output
```

Expected: all pass; the last command prints nothing. The pipeline tests take about 10 CPU-minutes per file (8 files); do not run them at the same time as the main suite on one machine (time-based tests can fail).

- [x] **Step 5: Commit**

```bash
git add docs/
git commit -m "docs: AI reviewer hardening (dropped findings, held findings, criteria verdicts, evidence, outcomes)"
```

---

## Self-review (done by the planner)

- **Spec coverage:** D1 → Tasks 1, 5. D2 → Task 2. D3 → Tasks 3, 4, 5, 6, 7. D4 → Tasks 1, 4, 6, 7. D5 → Task 4. D6 → Task 7. D7 → Task 9. The lifecycle table → Tasks 1 (`withTrustedFinding`), 3, 4. Backward compatibility → Task 4 and the sweep. The way out → Task 8.
- **Types:** `Finding` fields and `ClosedBy` are defined in Task 1 and used in 2, 4, 6. `CriterionVerdict` is defined in Task 3 and used in 4, 5, 6. `withTrustedFinding(v, previous, open, id)` has the same argument order in Tasks 1 and 3. `applyCriteriaFindings` returns `{ validated, criteria? }` in Tasks 3 and 5.
- **Each task leaves the suite green:** Task 2 changes the default of `codeChanged`, so it also passes the flag in `review record` and fixes the one CLI test that marked a high fixed on the same code. Task 4 adds the ids to `TRUSTED_FINDING_IDS` because its `closedBy: trusted` test needs them.
- **Not covered by a test, on purpose:** the real reviewer's behaviour with the new skill text (no paid run in this plan). Record it as "not seen" in `docs/status.md`.
