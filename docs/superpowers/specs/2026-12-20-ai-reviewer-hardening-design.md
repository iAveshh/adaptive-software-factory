# AI reviewer hardening: design (2026-12-20)

Status: decisions D1 to D7 were made in the project thread (2026-12-19) after the Fable 5.2 audit of the AI reviewer; this document makes them exact. The planner checked each against the code; where the code forced a change it is marked **Planner** and listed again in "Planner's notes" of the plan. Not yet approved by the owner. Plan: `docs/superpowers/plans/2026-12-20-ai-reviewer-hardening.md`.

Sources: the audit (items G1, G2, G3, G4, G8, G9, P1, P3, P5, P6, P9, P10, C1, M1) and the industry research (practices 3, 4, 10 and 12: evidence, compare-then-judge for criteria, outcome data, silence allowed). Base design: `docs/superpowers/specs/2026-12-16-ai-reviewer-design.md`.

## Intent

> Note (2026-12-20): later changes of the same day touch what this design says about lows, `depth` and the reviewer's single run. A low the builder replied to is now closed by the reply; `depth: thorough` is the old name of `aiReview.level: max`, with a reviewer model for each level; an optional second look can follow the reviewer's run. See `2026-12-20-ai-reviewer-round2-design.md`. The text below is as it was written.

The trusted shell around the reviewer is strong. The weak part is how much the gate believes the reviewer's file. Today a finding with `"line": null` is thrown away and the round is green; the reviewer alone can lower a high to a low or call it fixed on unchanged code; an empty list is green with no proof of work.

This batch makes trusted code check more and believe less, and gives the reviewer clearer instructions. The agent gets no new right: the reviewer still writes only `findings.json`, `e2e.md`, `e2e.json` and `data/**`. The generated workflow, the harness adapters and `aiReview.enabled` do not change.

## Words

- **Trusted code**: the factory CLI (`review record`, `review post`, `review facts`), run from the default branch.
- **CODE SIG**: the hash of every file of the tip, except the factory's record files directly in `factory-evidence/<change-id>/` (`spec.md`, `plan.md`, `pr.md`, `test-output.txt`, `ai-review*.json` and the others in `RECORD_NAMES`, `src/ci/script.ts`). So source files and test files move it; a rewrite of `pr.md` does not.
- **Factory-computed finding**: a finding trusted code adds itself. The reviewer cannot write or close it.
- **Fingerprint**: `file` + `title` (unchanged). The no-progress pause, decision answers and comment threads use it.

## D1. Dropped findings fail closed (G1, G9, G8)

**Reading one entry.** Only three things drop an entry: an `id` that does not match `^[A-Za-z0-9_.-]{1,64}$`, a `severity` that is not `high`, `medium`, `low` or `decision`, or a `title` that is not a string or is empty after cleaning. An entry that is not an object is dropped too. Everything else is read leniently:

| Field | Given | Read as |
|---|---|---|
| any optional field | `null` | absent |
| `line`, `criterion` | a whole number above 0, or a string of digits such as `"12"` | that number |
| `line`, `criterion` | anything else (`0`, `-3`, `1.5`, `"x"`) | absent; the finding is kept |
| `body` | missing or not a string | `''` |
| `suggestion`, `evidence` | not a string, or blank | absent |
| `status` | not `open`, `fixed` or `accepted` | `open` |
| `file` | missing, empty or not a string | `PR description` |

**The cap.** At most 50 findings are taken (`MAX_FINDINGS`, unchanged). When there are more, the most severe are taken first, in the order high, decision, medium, low; inside one severity the earlier entry wins. The findings that are kept stay in the order the reviewer wrote them.

**Repeated id.** The first entry with an id is kept; later ones are dropped.

**Counting.** `dropped` = entries that failed the three rules + repeated ids + entries over the cap. **Planner:** an entry whose id is one the factory computes (`findings-dropped`, `criteria-unverified`, `criteria-unmet`, and as today `e2e-none-ran`) is put aside and **not** counted. Otherwise a reviewer that copies such a finding forward from the previous record would keep `findings-dropped` open for ever.

**The factory-computed finding.** When `dropped` is above 0, trusted code adds:

- `id`: `findings-dropped`; `severity`: `high`; `file`: `PR description`
- `title`: `Findings from the reviewer could not be read` (**Planner:** fixed text, the number is in the body. The decision asked for the number in the title; a title that changes each round changes the fingerprint, and then the pause and the comment threads no longer see it as the same finding.)
- `body` for one: `1 finding from the reviewer could not be read (an invalid id or severity, an empty title, a repeated id, or more than 50 findings) and was left out, so this round is not green. The next review round clears this when every finding can be read. A person can add the label factory:ai-review-override to accept the review as it is.` For more: `<N> findings from the reviewer could not be read (...) and were left out, ...`

The record stores `dropped` (a number, only when above 0). The finding is posted like any other.

**Merging in one round.** Two new entries merge only when `file`, `title` **and** `line` are the same; the more severe one is kept and the other is not counted as dropped. A carried id is never merged (review follow-up F2): merged away, its status claim was lost and it was carried again as recorded, so a new open finding could vanish into a carried fixed one, and two carried ones at one place could never both be closed. Two findings with the same title at lines 3 and 30 are both kept. `fingerprint()` stays `file` + `title`.

## D2. Carried findings are held to their record (G4, G2)

For an entry whose `id` is in the previous round:

- `file` and `title` are taken from the previous record. A `line` the reviewer sends is kept only when it named that same file; with no line sent, the recorded line is kept when it named the same file or no file. (O2 of the second review)
- `severity` is the more severe of the previous and the new one (order: high, decision, medium, low). It can be raised, never lowered.
- `body`, `suggestion` and `evidence` are the new ones, except: an empty or missing `body` keeps the recorded one (the skill asks only for id, severity, file and title; an outside finding's recorded body already starts with its path), and a decision that stays a decision keeps its recorded `body`, `evidence` and `suggestion`, answered or not, so the question under a posted thread never changes; to ask something else the reviewer raises a new id, and the earlier decision still needs its answer. A decision recorded with a blank `body` is not held: it takes the new text. (O2, R6; since the second audit, PO1, also before an answer; blank body since its review, finding 5)
- `fixed` counts only by this rule: when the previous status was `open`, the held severity is `high` or `medium`, and the finding is about a file, the round's CODE SIG must differ from the previous record's `codeSig`. If it does not, the status stays `open`.

"About a file" means `file` is not `PR description`, **or** the finding carries `outside: true`. **Planner:** a finding on a file outside the change is stored on `PR description` today, so the decided exemption would also have exempted it. Its fix changes a file, which moves the CODE SIG, so the rule should apply. Trusted code now stores `outside: true` on such a finding. A real description finding (fixed by rewriting `pr.md`, which the CODE SIG does not cover) stays exempt. Findings in records written before this change have no flag and stay exempt.

| Reviewer writes | Previous record | Result |
|---|---|---|
| a new id, any status | not there | `open` |
| `fixed` | `open`, high or medium, about a file, same CODE SIG | `open` |
| `fixed` | `open`, high or medium, about a file, other CODE SIG | `fixed` |
| `fixed` | a low, a decision, a description finding, or already `fixed` | `fixed` |
| `accepted` | held severity `low`, and the builder replied | `accepted` |
| `accepted` | anything else | `open` |
| `open` | `fixed` or `accepted` | `open` (reopened) |
| leaves it out | any | carried as it was; `fixed` when its file left the change |

Known effect: on unchanged code the reviewer can no longer take back a high or medium it now thinks was wrong. A person's override label is the way out, and since 2026-12-20 a person's `/dismiss <id> <reason>` closes one finding (design: `2026-12-20-ai-reviewer-dismiss-design.md`).

## D3. A verdict for every acceptance criterion, checked by trusted code (G3, P8)

**What the reviewer writes**, in the same `findings.json`:

```json
{ "findings": [ ... ],
  "criteria": [ { "criterion": 1, "verdict": "met", "evidence": "..." } ] }
```

`verdict` is `met`, `not-met` or `unverified`. `evidence` is one line of text: what the spec requires, what the code or the app does, and where (file:line, the request and its status, or the test name). It is cleaned like other agent text, made one line and cut at 600 characters. An entry with an invalid `criterion` or `verdict` is left out. At most 1000 entries are read.

**What trusted code checks.** n = `criteriaCount(spec.md)` of the evidence folder (the same count `evidence verify` uses for the `AC<n>` lines). For each number 1 to n:

| Entries for the number | Stored verdict | Counts as |
|---|---|---|
| none | `unverified`, no evidence | unverified |
| one or more, all with the same verdict, at least one with evidence | that verdict, the first evidence | that verdict |
| the verdict has no evidence | `unverified` | unverified |
| two entries that disagree | `unverified` | unverified |
| `unverified` | `unverified` | unverified |

Entries for a number above n are ignored. A bare-array `findings.json` has no criteria, so every number is unverified.

**Factory-computed findings** (both `high`, on `PR description`):

- `criteria-unverified`, title `Acceptance criteria without a verdict`, when any number is unverified. Body: `The spec lists <n> acceptance criteria. The reviewer gave no usable verdict for criteria 2, 3: each needs one entry in the criteria list of findings.json with the verdict met or not-met and its evidence. The next review round clears this when every criterion has a verdict. A person can add the label factory:ai-review-override to accept the review without them.` (`criterion 2` for one number; `1 acceptance criterion` when n is 1.) A number with an explicit `unverified` and evidence changes the body: right after the count comes `A criterion the reviewer could not check keeps the change from green until a person decides: a person checks it and adds the label factory:ai-review-override to accept the review, or makes it checkable and comments /factory to run the reviewer again.`, then the sentence for numbers with no usable verdict (if any), and the body ends `The reviewer could not check criterion 2:` then one line per number, `- Criterion 2: <evidence>` (cleaned again, one line, cut at 200 characters; the posted table keeps the full text). The instruction comes before the reasons so the 2000-character cap can never cut it (R1). The pause comment's first line then names those criteria (at most 5, then `and N more`), and the reasons follow on their own lines under `The reviewer's reasons, in its own words:`, each in double quotes with any double quote inside turned single, at most 5, then `- and N more (see the table in the review)` (R3, R4).
- `criteria-unmet`, title `Acceptance criteria not met, with no finding`, when a number is `not-met` and the round holds no finding that is `open`, `high` and has that `criterion` number (findings carried from the previous round count). Body: `The reviewer marked criteria 2, 3 as not met but raised no open high finding for them. What the reviewer saw:` then one line per number, `- Criterion 2: <evidence>`, then `The change is not green until the reviewer marks them met.`

**When the check does not run:**

- `spec.md` cannot be read: the check is held; an earlier criteria finding stays as it was.
- n is 0 (no list under "Acceptance criteria"): nothing is asked; an earlier open criteria finding is closed. An empty findings list is then still green. This is a known limit.
- **Planner:** this round's input holds an open high `e2e-app-start`, `e2e-port-in-use`, `e2e-install-failed` or `reviewer-changed-files`: the check is held. In those rounds the CI step that merges the app-start finding (`MERGE_FINDINGS`) writes only `{findings}` and so loses the `criteria` list, and the tamper replacement has none. The round is not green anyway. Only an open high counts: the factory's own are always open highs, while the reviewer could write the same id as a decision (which a person's answer then turns green) to switch the check off. The same rule applies to the app-start ids that stand in for `e2e-none-ran`. Passing `criteria` through that step would change `src/ci/script.ts` and the workflow hashes, so it is left for later.

The record stores `criteria`: the n resolved entries, only when the check ran with n above 0. The Review facts in the prompt say: `The spec lists 3 acceptance criteria; findings.json needs a criteria list with one entry for each number 1 to 3, with a verdict (met, not-met or unverified) and its evidence, or the round is not green. An unverified criterion keeps the round from green until a person decides, so use unverified only for a criterion you truly cannot check.` The posted review shows `Acceptance criteria: 2 of 3 met` and a table (number, verdict, evidence).

Local runs: `factory run` copies the reviewer's `criteria` list into `review-findings.json` unchanged; CI checks it with the same code.

## Lifecycle of the three new factory-computed findings

| This round | The id in the previous record | Result |
|---|---|---|
| the condition holds | anything | `open`, with this round's body |
| the condition does not hold | `open` | `fixed`, `closedBy: trusted` |
| the condition does not hold | `fixed`, or not there | nothing new |
| the check is held | anything | carried as it was |

The reviewer cannot write, change or close them. Their ids join `TRUSTED_FINDING_IDS`, so the prompt never lists them as findings to give a status.

## D4. Evidence on a finding (P3)

A finding may carry `evidence` (text, cleaned, at most 1000 characters). It is stored and posted under the body as `Evidence: <text>`. Nothing is gated on it in this batch. An open high or medium that has none, and is not factory-computed, is posted with the line `No evidence given.`

## D5. Outcome fields (M1)

Each finding in the record may carry three more fields. Trusted code sets them; they are never read from the reviewer.

| Field | Set when |
|---|---|
| `raisedRound` | the round a finding first appears. A finding carried from a record without it stays without it. |
| `closedRound` | the round its status leaves `open` |
| `closedBy` | `fix` (the reviewer's `fixed` was accepted), `reply` (an accepted low), `left-change` (its file left the change), `trusted` (a factory-computed finding, any id in `TRUSTED_FINDING_IDS`), `dismissed` (a person's `/dismiss`, added 2026-12-20; the finding also carries `dismissed: {login, at, reason, comment, url?}`) |

A finding that is open again loses `closedRound` and `closedBy`. `fix` means "the reviewer said fixed and the rule in D2 let it count", not "a person agreed".

## D6. The skill (`core/skills/factory-review/SKILL.md`)

- **Before you report** (P1): confirm each problem on the current code, in the file and its callers; give the evidence; do not report what was there before the change (unless the change exposes or breaks it), style a formatter or linter covers, "could be cleaner", or guesses about code not read; when unsure, check or leave it out; an empty findings list is a valid review.
- **Reading the change** (P6, C1): each changed file in full, the callers of changed exported names, the tests that cover the change, and the trusted test results `factory-evidence/<change-id>/test-output.txt` and `test-result.json` when they exist (the factory writes them after every build and verify run, so they are on the branch at ai-review time).
- **Acceptance criteria** (D3): for each criterion, say what it requires, say what the code or app does, compare, then give the verdict. Do not start from the verdict.
- **Previous findings** (P10): list only those still open, plus any closed this round.
- **Unchanged files** (P5): a finding there only when the change causes or exposes the problem.
- **Output** (review follow-up): at most 50 findings; over 50, previous findings that are still open are left out first (the factory carries them open), never a new finding or one being closed (R2); `unverified` only for a criterion that truly cannot be checked (it stops the change for a person), never `met` unchecked. `e2e-app-start`, `e2e-port-in-use`, `e2e-install-failed` and `reviewer-changed-files` are added by the factory but closed only by the reviewer's `fixed` (nothing in trusted code closes them), so the skill tells the reviewer to mark them `fixed` once the problem is gone rather than leave them out.
- **Guardrail 4** (P9): **Planner:** the Guardrails block must be word for word the same in all seven skills (`test/skills-lint.test.ts`), so it cannot be reworded for this skill alone. The skill keeps its sentence that overrides it and gains a clear line under "Never".

`factory-build` and `factory-verify` do not describe the findings shape in a way that becomes wrong; they do not change.

## D7. Documents

`docs/cli.md` (`review record`, `review facts`, `review post`), `docs/workflow.md` (AI review: "Findings and green", "Posting", the local-run paragraph), `docs/status.md`, and an "Amendments 2026-12-20" section at the end of the 2026-12-16 design.

## A way out when only the reviewer's output is at fault (Planner's proposal, needs a yes)

A not-green round goes to `ai-fix`. The builder cannot fix `findings-dropped` or `criteria-unverified`: they are the reviewer's own omissions. With only those open, the factory would pay for a builder run that changes nothing, pause, and then `/factory` would ask the builder again. Nothing would run the reviewer again on the same code. (`e2e-none-ran` already behaves this way.)

Proposal, in trusted code only: when every finding that blocks green (decisions aside) is `findings-dropped` or `criteria-unverified`, the stage is `await-ai-review-help` at once, the pause comment says why, and a person's `/factory` runs the **reviewer** again (stage `ai-review`). It touches the stage rule in `src/gates/gates.ts`, so it is its own task in the plan and can be left out. If it is left out, the documents must say that only a push or the override label gets such a change moving.

An honest `unverified` (the reviewer could not check a criterion) ends the same way in both cases: a person looks and uses the override label.

## Backward compatibility

- Every new record field is optional. A record written before this change parses as before and is not rewritten until the next round.
- A finding from an old record gets no `raisedRound` and no `outside`.
- `review record` takes the same flags. A bare-array `findings.json` is still read.
- No change to `src/ci/`, `src/harness/` or the generated workflow: the sha256 hashes in `test/workflow.test.ts` and the pinned reviewer command lines in `test/__snapshots__/` must not move.
- A change in flight: its next review round is checked by the new rules. With a spec that lists criteria, a reviewer that writes no `criteria` list is not green. The skill and the CLI are installed together, so the reviewer is told.
- The status app reads the record through the same schema; unknown or missing optional fields do not break it.

## Known limits (accepted)

Found in the review of this batch and left as they are on purpose:

- `fixed` on the reviewer's word still closes a high or medium on `PR description`, including one written with no `file` (which defaults to `PR description`). The code-change rule applies only to findings about a file; a description finding can be fixed in `pr.md` alone, which the CODE SIG does not cover. (F5)
- A fix the reviewer notices one round late stays open until the next commit: `fixed` on a high or medium about a file counts only when the CODE SIG differs from the previous record's, so a second round on the same code cannot close it. (F6)
- A carried medium or low can be re-sent as a `decision`: `decision` ranks above `medium`, so it is a raise, and a person's answer then closes it whatever the code. It needs a person. Since the review of the second audit (finding 1) the decision gets a thread of its own that shows the question and how to answer it; a reply under the old medium or low thread is never its answer, and that old thread is resolved. (F7)
- An unclosed code fence in a finding's `evidence` (or `body`) swallows the rest of the posted review body into a code block. Matching of factory markers is not affected. (F10)
- ~~Zero-width text counts as text~~ (F9): closed by the second audit's PO6. Bidi controls and zero-width or invisible characters are removed from agent text before it is checked, so criteria evidence or a finding title of only `\u200b` is now empty. Removing U+200D splits emoji ZWJ sequences in review text (accepted); a suggestion changed this way is posted as text, not as a suggestion block.
- An id that was merged away in one round (two new findings at the same file, title and line keep only one id) and that the reviewer lists again in a later round is a new open finding, even when marked `fixed`: the record never held it, so there is nothing to close. It needs a reviewer that remembers an id the record never showed it, so it is unlikely. (R5)
- After a round in which the reviewer changed files (`reviewer-changed-files`), the stage is `ai-fix`, and at the pause `/factory` runs the builder again, not the reviewer. Only the reviewer's `fixed` closes that finding, and a review round starts only after a push, so it needs a push or the override label. Proposed next step: add `reviewer-changed-files` to the ids the reviewer owes (`REVIEWER_OWED_IDS` in `src/review/records.ts`), so the stage waits and `/factory` runs the reviewer. (O1)
- When posting, the factory cleans a record's evidence and suggestions again but posts its title and body as recorded, and it checks a finding's id against the id pattern only when it records the finding, not when it reads a record: a record edited to hold a mention, a marker or an odd id in those fields is posted so. Only CI writes the record, so this needs a tampered record. (review of the second audit, finding 7)

## Not in this batch, and why

Each of these changes cost, the gate, or what an agent may do, so the owner decides first.

| Item | Audit | Why not now |
|---|---|---|
| A second, sceptical verification run per finding | P2 | one more paid run per round |
| A different model for the reviewer by default | A3 | changes cost; an owner setting |
| A cap on rounds or spend | G7 | changes the owner's "no cap" decision |
| `/dismiss <id>` by a person | G6 | built 2026-12-20, see `2026-12-20-ai-reviewer-dismiss-design.md` (it was: a new command and a new way to close a blocking finding) |
| The builder disputing a high or medium | G5 | gives the builder a new way to close a finding |
| Lows that never block | P4 | changes design goal 5 (lows must be answered) |
| A seeded-bug set to measure the reviewer | M2 | needs a budget and its own design |
| Evidence required for green; checking that a quoted line exists | P3 | measure first (D5 gives the data) |
| Passing `criteria` through CI's app-start merge; one automatic reviewer retry | D3 note | both change `src/ci/script.ts` |

## Second audit (2026-12-20)

A second audit of this branch ([2026-12-20-ai-reviewer-audit-part2.md](2026-12-20-ai-reviewer-audit-part2.md)) covered posting, the HTTP and screenshot wrappers, the status app's AI review cards and local runs. Fixed in this batch, none of it giving an agent a new right and none of it touching `src/ci/` or `src/harness/`:

- **PO1.** A carried decision keeps its recorded `body`, `evidence` and `suggestion` whether or not it is answered (`validateFindings` no longer takes `answered`), so a person's answer is always recorded against the question they saw. Consequence: the reviewer cannot improve an unanswered decision's text under the same id; it raises a new id for a new question (said in the skill's "Previous findings"). A carried finding of another severity that becomes a decision, and a decision raised to high, take the new text, as before, and (since the review below, finding 1) a thread of their own.
- **PO2 (a).** An inline or file-level decision comment carries a trusted line saying how to answer: the latest reply in its thread by a person with write access is recorded as the answer, a question back included, so reply only with the answer. What counts as an answer is unchanged. The line sits before the marker, so the first line (thread matching) is the same, and a decision comment posted before the change is still matched and not posted again. The line does not offer `/decide`: an issue comment `/decide <id>` counts only for a decision posted as an issue comment.
- **PO6.** Bidi controls (U+202A to U+202E, U+2066 to U+2069, U+200E, U+200F, U+061C) and zero-width or invisible characters (U+200B to U+200D, U+2060, U+FEFF) are removed from titles, bodies, evidence, criteria evidence, builder replies, decision answers and suggestions, before secrets are scrubbed and before the defang inserts its own zero-width spaces (cleaning twice leaves nothing live; below the length cap it also gives the same text). A run of more than 200 spaces or tabs in a suggestion is cut to 200, and a suggestion is made visible again when it is posted. A suggestion of only such characters is left out. The review below extended the set and stopped offering a changed suggestion as a block.

An independent review of those fixes (2026-12-20, verdict CONCERNS; its notes are not kept in the repository) led to these follow-ups, also in this batch:

- **Finding 1.** A decision's thread must open with the decision tag, and a thread opened with it belongs to a decision only. A medium or low re-sent as a decision gets a new thread with its question and the how-to-answer line, and a reply written under the old thread (for example "looking into it") is never read as its answer; the round stays not green until a reply in the new thread. A decision raised to high gets a new high thread; the replies under the old decision thread are read as nothing. In both directions the old thread is resolved. The issue-comment form already required the decision tag and counts `/decide` only after its own comment, so it had no such hole; a decision raised to high leaves its issue comment as it is (issue comments cannot be resolved), and `/decide` under it is read as nothing.
- **Finding 2.** A suggestion that cleaning changed (hidden or unusual characters, a white space run cut, a secret, the 4,000-character cap) is never posted as a suggestion block: it is posted as quoted, cleaned text under the factory's line "Suggested change, shown as text and not as a committable suggestion: ...". The record keeps the cleaned text (the builder reads it, so it must not carry hidden characters) and the trusted flag `suggestionAsText: true`; when posting, a suggestion that still changes when made visible (a record written before this) is treated the same. An unchanged suggestion stays a block, byte for byte.
- **Finding 3.** Also removed: Hangul fillers (U+3164, U+115F, U+1160, U+FFA0), tag characters (U+E0000 to U+E007F), the soft hyphen (U+00AD), U+180E, U+2061 to U+2064 and U+206A to U+206F. Variation selectors stay. The run cap in a suggestion covers every white space other than line ends (no-break and ideographic spaces too).
- **Finding 5.** A decision recorded with a blank body is not held.

Open for the next batch, in the audit's rank order:

1. SC1: trusted lifecycle for `e2e-app-start`, `e2e-port-in-use`, `e2e-install-failed` and `reviewer-changed-files` (reserve the ids; trusted code opens and closes them). Needs `src/ci/script.ts`. _(Note 2026-12-21: done in round 3, see `2026-12-21-ai-reviewer-round3-design.md`, part A.)_
2. PO2 (b): count a thread reply as an answer only when it starts with `/decide`. **PROPOSAL - needs the owner** (changes the documented way to answer).
3. PO3 + PO4: per-comment fallback when GitHub refuses an inline line; show the reply of a low without a thread.
4. PO5: name the commit in the approved comment.
5. PO7: compare the body of the factory's review; reopen a thread the record says is open.
6. ST1 to ST4: the status app reads `ai-review-posted.json`, a strict file-name pattern, the permission check for the override label, criteria and dropped counts and the override share.
7. LO1: in local mode, restore an AI review record the factory did not write.
8. HT1: the e2e log counts only real requests and a passing command.
9. SC2: check and cap screenshots.
