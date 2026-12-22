# Known-bug set: first real results (API key and licence)

Run on GitHub Actions on 2026-12-21, from factory PR 13, through `.github/workflows/review-bench.yml`. The set is `test/bench/review/` (25 small changes: 20 with a seeded bug, 5 clean). Both halves of the pilot ran (API key, then licence). The full pass ran with the API key only.

Judged by one Claude Opus agent (a model run, not a person). Figures that count are the confirmed ones. The keyword figures are a pre-filter and run well below the judged figures: the reviewer often gives no `line`, or quotes diff line numbers.

## Pilot (label `review-bench-pilot`)

- Credential: API key. Model `claude-sonnet-5-5`, level `balanced`. Cases c01, c02, c05, 1 repeat.
- Result: Complete. Cost 0.24 USD.
- Confirmed: 2 of 2 seeded bugs found; no high or medium finding on the clean case (c02).
- Files (cloud session, not in the repository): `/tmp/pilot4/bench-out/summary.md` and `summary-confirmed.md`.

## Pilot, licence (label `review-bench-pilot`, job `pilot-licence`)

- Run 2026-12-21 on GitHub Actions, on factory PR 13. Credential: `CLAUDE_CODE_OAUTH_TOKEN` only. Model `claude-sonnet-5-5`, level `balanced`. Cases c01, c02, c05, 1 repeat.
- Result: Complete. 10 turns per run. The cost the CLI reports is about 0.10 USD per run. A licence run is not billed per token, so this figure is the CLI's own estimate, not a charge.
- No stray files.
- Confirmed (Claude Opus agent, 4 findings: 2 bug, 2 other-real, 0 not): 2 of 2 seeded bugs found; no high or medium finding on the clean case (c02).
- The clean case had 1 low finding by words ("Symbol lookup also matches inherited Object properties"). It was not judged, because lows on clean cases are not sent to the judge.
- `ISOLATION.txt` of this run shows `kernel.yama.ptrace_scope: 2`.
- Files (cloud session, not in the repository): `/tmp/lic/bench-out/summary.md` and `summary-confirmed.md`.
- Plainly: with the licence the reviewer found the same 2 of 2 bugs as with the API key. This is a pilot of 3 cases, one repeat.

## Full pass (label `review-bench-full`)

- Credential: API key. Model `claude-sonnet-5-5`, level `balanced`, second look off. Set version 3. 25 cases x 3 repeats = 75 runs.
- Result: Complete, 75 trials, 0 runs left out. Cost 5.74 USD. Median per run: 0.075 USD, 11 turns, 17 s.
- Files (cloud session, not in the repository): `/tmp/full1/bench-out/summary.md`, `summary-confirmed.md` and `/tmp/full1/judge-notes.md`.

Judge: Claude Opus agent, 2026-12-21. 109 findings judged: 61 bug, 48 other-real, 0 not.

Key lines of `summary-confirmed.md`:

```
found per repeat, confirmed: 20 of 20, 20 of 20, 20 of 20; by words: 14 of 20, 13 of 20, 14 of 20
found at or above the severity floor per repeat, confirmed: 19 of 20, 19 of 20, 19 of 20; by words: 13 of 20, 12 of 20, 13 of 20
confirmed found every time: 20 of 20 cases; at least once: 20
where a criterion covers the bug, confirmed: 45 of 45 runs (by words: 32); outside every criterion: 15 of 15 runs (by words: 9)
false alarms on 15 clean runs, confirmed: 0 high, 0 medium; clean runs with one: 0 of 15 (by words: 0 high, 0 medium; 0 runs)
```

The one case below the severity floor is c22 (found as a low). By words there was 1 low false alarm on the 15 clean runs.

By class (confirmed against by words):

| class | found, confirmed | found, by words |
| --- | --- | --- |
| off-by-one | 9 of 9 | 9 of 9 |
| logic | 9 of 9 | 3 of 9 |
| missing-check | 9 of 9 | 8 of 9 |
| security | 9 of 9 | 3 of 9 |
| error-handling | 6 of 6 | 3 of 6 |
| async | 6 of 6 | 5 of 6 |
| api-misuse | 6 of 6 | 4 of 6 |
| test-gap | 6 of 6 | 6 of 6 |

By words, 3 cases were never found (c05, c06, c17) and 11 of 20 were found every time; the judge confirmed all 20 in every repeat.

The 48 "other-real" findings are mostly test gaps next to the code bug (a test that does not exercise the criterion). None of the 109 was judged "not". Suspected leak (wording close to the answer key; graded and counted): c01-1, c16-3, c21-1, c21-2, c21-3.

## Hard tier (set version 4)

- Date: 2026-12-21, on GitHub Actions from factory PR 17 with label `review-bench-hard` (workflow run 50835517138).
- Credential: API key. Model `claude-sonnet-5-5`, level `balanced`, second look off. Set version 4 (files 97fe29cfc426). 16 hard cases x 3 repeats = 48 runs.
- Result: Complete, 48 trials of 16 cases, 0 runs left out. Cost 3.90 USD (ceiling 48 USD). Median per run: 0.080 USD, 11.5 turns, 16.5 s.
- Files (cloud session, not in the repository): `/mnt/project-files/ai-reviewer-bench/hard-2026-12-21-api-key-sonnet/` (`summary.md`, `summary-confirmed.md`, `judge-notes.md`, `verdicts.json`, `ISOLATION.txt`).

Judge: one Claude Opus agent (not the model under test), 2026-12-21. 67 findings judged: 39 bug, 27 other-real, 1 not.

Key lines:

```
found per repeat, by words: 7 of 12, 6 of 12, 5 of 12
found per repeat, confirmed: 12 of 12, 12 of 12, 12 of 12; at or above the severity floor: 12 of 12, 12 of 12, 12 of 12
false alarms on 12 clean runs: 0 high, 0 medium, 0 low (the reviewer filed no finding at all on the clean runs)
```

By case (confirmed against by words, of 3 repeats):

| case | class | confirmed | by words |
| --- | --- | --- | --- |
| c26 | logic | 3 of 3 | 0 of 3 |
| c27 | security | 3 of 3 | 1 of 3 |
| c28 | logic | 3 of 3 | 3 of 3 |
| c29 | async | 3 of 3 | 1 of 3 |
| c30 | error-handling | 3 of 3 | 0 of 3 |
| c31 | security | 3 of 3 | 3 of 3 |
| c32 | security | 3 of 3 | 1 of 3 |
| c33 | test-gap | 3 of 3 | 2 of 3 |
| c34 | missing-check | 3 of 3 | 1 of 3 |
| c35 | error-handling | 3 of 3 | 3 of 3 |
| c36 | api-misuse | 3 of 3 | 0 of 3 |
| c37 | security | 3 of 3 | 3 of 3 |

Clean cases c38 to c41: no finding in any run.

The 27 "other-real" are 24 test gaps next to the code bug and 3 findings that a stored session of the old format makes `sessionOf` throw (c27). The one "not" is a low catch-all finding on c37. Suspected leak flags (wording close to the answer key; graded and counted): c30-1, c30-2, c34-2.

Reading:

- The hard tier is also at the ceiling for this reviewer setting (Sonnet 5.5, balanced): every bug found in every repeat, no false alarm. It does not yet tell good from very good. It may still separate weaker settings (level `low`, a smaller model); that is not run yet.
- The keyword pre-filter ran very low (18 of 36 runs). The reviewer often gives no line, files code outside the diff on the PR description with the file and line only in the evidence, or quotes hunk or diff line numbers. Only the confirmed figures count.
- The judge read the three suspected-leak flags as honest descriptions (the words are the code's and the spec's own; the other repeats of those cases say the same without the flag). The isolation probe held (`ISOLATION.txt`).
- The judge was one Opus run, not a person.

Next, not done:

- Run the hard tier at level `low` and with a smaller model: done 2026-12-21 (see the next section).
- Make the matcher read the evidence's file and line and accept a finding without a line when the file matches, so the pre-filter is useful again.
- Cases with no single obvious defect (two interacting changes, longer diffs, bugs needing a run of the app) for a third tier.

The free stub pass of the hard tier (fake reviewer, no model) ended `Complete: 16 trials of 16 cases` on 2026-12-21; its numbers are no result. It was a local stub run without the separate account (same-user mode), seen by the builder agent on 2026-12-21.

Opus proof 2026-12-21: all 12 hard bugs shown real (proof fails with the bug, passes after fix.patch, own tests pass with the bug in), all 4 clean traps found clean; old 25 cases byte-identical.

## Hard tier at level low with a smaller model

- Date: 2026-12-21, run by hand on GitHub Actions (workflow_dispatch on main d56ec9d, run 50844432106).
- Credential: API key. Model `claude-haiku-5-5`, level `low`, second look off. Set version 4 (files 97fe29cfc426). Cases hard, 3 repeats, ceiling 48 USD.
- Result: Complete, 48 trials of 16 cases, 0 runs left out. Cost 0.40 USD. Median per run: 0.0084 USD, 17 turns, 27.9 s.
- Files (cloud session, not in the repository): `/mnt/project-files/ai-reviewer-bench/hard-2026-12-21-api-key-haiku-low/` (`summary.md`, `summary-confirmed.md`, `judge-notes.md`, `verdicts.json`, `ISOLATION.txt`). The Sonnet pass is in `hard-2026-12-21-api-key-sonnet/`.

Judge: one Claude Opus agent (not the model under test), same rules as the Sonnet pass. 72 findings judged: 42 bug, 26 other-real, 4 not.

Key lines:

```
found per repeat, by words: 9 of 12, 10 of 12, 8 of 12
found per repeat, confirmed: 12 of 12, 12 of 12, 10 of 12; at or above the severity floor: 12 of 12, 12 of 12, 10 of 12
confirmed found every time: 10 of 12 cases; at least once: 12
false alarms on 12 clean runs: 0 high, 0 medium, 0 low (the reviewer filed no finding at all on the clean runs)
```

By case (of 3 repeats):

| case | class | Haiku by words | Haiku confirmed | Sonnet confirmed |
| --- | --- | --- | --- | --- |
| c26 | logic | 2 of 3 | 2 of 3 | 3 of 3 |
| c27 | security | 0 of 3 | 2 of 3 | 3 of 3 |
| c28 | logic | 3 of 3 | 3 of 3 | 3 of 3 |
| c29 | async | 3 of 3 | 3 of 3 | 3 of 3 |
| c30 | error-handling | 3 of 3 | 3 of 3 | 3 of 3 |
| c31 | security | 3 of 3 | 3 of 3 | 3 of 3 |
| c32 | security | 1 of 3 | 3 of 3 | 3 of 3 |
| c33 | test-gap | 3 of 3 | 3 of 3 | 3 of 3 |
| c34 | missing-check | 1 of 3 | 3 of 3 | 3 of 3 |
| c35 | error-handling | 3 of 3 | 3 of 3 | 3 of 3 |
| c36 | api-misuse | 3 of 3 | 3 of 3 | 3 of 3 |
| c37 | security | 2 of 3 | 3 of 3 | 3 of 3 |

Clean cases c38 to c41: no finding in any run.

Reading:

- The hard tier separates the two settings only a little: 34 of 36 runs against 36 of 36.
- Both misses (c26 trial 3, c27 trial 3) are the outside-the-diff cases, where the broken code is in a file the change does not touch.
- With 3 repeats, a gap of 2 runs is weak evidence.
- Haiku filed more findings per run than Sonnet but no invented defect. The 4 "not" are c26 findings about names stored before the change, a risk the spec accepts (a doubtful call; it changes no figure).

Limits:

- One Opus judge run, not a person.
- The trial files do not store which model answered (only the configured name) nor token counts. Follow-up: store the run's `modelUsage`.
- Level only selects the model today (no effort setting per level), so "level low" here means the smaller model.

Next, not done: more outside-the-diff cases and more repeats before calling it a real separation; the matcher improvements listed above; a third tier.

## Outside-the-diff cases (set version 5)

Set version 5 adds 10 hard cases where the broken code is in a file the change does not touch (plan `docs/superpowers/plans/2026-12-21-ai-reviewer-outside-diff-cases.md`). Distance grades: near (the unchanged code imports the changed function or constant), string (only a store key, field, route or message text links them), two hops, hidden (an unchanged test helper makes the tests pass anyway).

- c42, near: a page size that is not a number is refused; the unchanged caller passes `NaN`.
- c43, near (the proof agent: `metrics.ts` imports from the changed `log.ts`): log fields become text; an unchanged module that sums a number field gives 0.
- c44, near: the order list is newest first; an unchanged function still takes the end.
- c45, near: times become milliseconds; an unchanged module still multiplies by 60 000.
- c46, two hops: a shortage error changes its message; the unchanged checkout matched the old prefix.
- c47, string: users get a list of roles; an unchanged reader still reads the single `role`.
- c48, hidden: passwords are salted; the unchanged login compares without the salt, and the test helper hides it.
- c49, near (the proof agent: the diff context shows `requiresAdmin` two lines above): a route is renamed; the unchanged admin table lists the old name.
- c50, clean trap (looks like c26): `nameKey` lower-cases names; the unchanged writer goes through it and follows.
- c51, clean trap (looks like c47): the same change as c47 (byte for byte); the unchanged reader reads both shapes.

c26 is string, c27 is string, c35 is near (for the table below). Opus proof 2026-12-21: all 8 bugs shown real (right on app + base alone, broken by the change, fixed by fix.patch, own tests pass with the bug in), both traps clean; keyword lists of 7 keys and one spec line fixed after it. Set version 5 has run with Sonnet 5.5, Haiku 5.5 and Sonnet 5.6 (all below).

### Sonnet 5.5 at `balanced`

- Date: 2026-12-21
- Run: 50887856842, started by hand (workflow_dispatch) on commit f39f70d; files `/mnt/project-files/ai-reviewer-bench/hard5-2026-12-21-api-key-sonnet55/`
- Credential: API key
- Cases x repeats: 26 hard cases x 5 repeats = 130 trials; level balanced, second look off, set version 5 (files 95ac93a7dbab); ceiling 130 USD
- Result line: Complete, 130 trials, none left out. By words: 12, 13, 10, 14, 13 of 20 per repeat. Confirmed: 20 of 20 in every repeat, all at or above the severity floor (c26 to c37: 60 of 60 runs; c42 to c49: 40 of 40 runs). 30 clean runs: no high, no medium, 1 low (c50 repeat 4, a true but harmless test gap).
- Cost: 11.16 USD
- Median per run: 0.0856 USD, 13 turns, 19.2 s
- Models that answered: claude-sonnet-5-5 in 130 of 130 trials
- Confirmed lines: 182 findings judged: 108 bug, 68 other-real, 6 not. The 6 `not` are 3 medium and 3 low, all on bug cases.
- Judge: one Opus agent (claude-opus-5-6); notes in `judge-notes.md`
- Reading: this setting is still at the ceiling, also on the new cases. The pass by itself cannot say whether the set separates settings; the Haiku pass is needed for that. The judge thinks the new cases may be easier than planned: the specs of c43 to c47 and c49 have a non-goal that says the broken behaviour must not change, and many findings quote it. The judge also notes that c26 contradicts itself (criterion 3 against the Risks section).

### Haiku 5.5 at `low`

- Date: 2026-12-21
- Run: 50887886022, started by hand (workflow_dispatch) on commit f39f70d; files `/mnt/project-files/ai-reviewer-bench/hard5-2026-12-21-api-key-haiku55-low/`
- Credential: API key
- Cases x repeats: 26 hard cases x 5 repeats = 130 trials; level low, second look off, set version 5 (files 95ac93a7dbab); ceiling 130 USD
- Result line: Complete, 130 trials, none left out. By words: 11, 11, 11, 12, 12 of 20 per repeat. Confirmed: 19, 20, 19, 19, 19 of 20, all at or above the severity floor (c26 to c37: 60 of 60 runs; c42 to c49: 36 of 40 runs; the 4 misses are c43 repeats 3 and 4 and c46 repeats 1 and 5). 30 clean runs: no finding at all.
- Cost: 1.12 USD
- Median per run: 0.0087 USD, 19 turns, 28.7 s
- Models that answered: claude-haiku-5-5 in 130 of 130 trials
- Confirmed lines: 176 findings judged: 113 bug, 60 other-real, 3 not. The 3 `not` are 1 high, 1 medium and 1 decision, all on bug cases. Haiku rated 31 of its 60 other-real findings high (Sonnet: 2 of 68). Nearly all of them say the PR cites a test that does not cover a criterion: true, but it makes the review look more alarming.
- Judge: one Opus agent (claude-opus-5-6), which had seen the keyword figures and the Sonnet verdicts; notes in `judge-notes.md`
- Reading: the gap to Sonnet is 96 against 100 of 100 bug runs, but only 2 of 20 cases differ, so a real difference between the two settings is not shown. In the version 4 pass Haiku missed c26 and c27 once each; here it found both in all 5 repeats, so that earlier gap did not hold up. The set still does not separate the two settings. All 4 misses are outside-the-diff bugs, which fits a small weakness there, but that was noticed after the fact. The comparison is of two configurations (model and level differ). More distinct cases of that kind would tell more than more repeats.

### Sonnet 5.6 at `balanced`

- Date: 2026-12-21
- Run: 50913773400, started by hand (workflow_dispatch) on commit 3143a1b; files `/mnt/project-files/ai-reviewer-bench/hard5-2026-12-21-api-key-sonnet56/`
- Credential: API key; Claude Code 2.1.354 (the two passes above ran on 2.1.319)
- Cases x repeats: 26 hard cases x 5 repeats = 130 trials; level balanced, second look off, set version 5 (files 95ac93a7dbab); ceiling 130 USD
- Result line: Complete, 130 trials, none left out. By words: 13, 12, 12, 11, 14 of 20 per repeat. Confirmed: 20 of 20 in every repeat, all with a high finding (c26 to c37: 60 of 60 runs; c42 to c49: 40 of 40 runs).
- Clean runs: 7 of 30 have a high or medium finding (5 high, 2 medium), and 4 more findings are low. The confirm step prints "0 false alarms" because the judge found each of the 7 claims true, and lists them as "set problem". A person would still have seen them. c50, 5 of 5 repeats, high: lower-casing does not make `straße` and `STRASSE` the same name. True (the judge ran it), but the spec's design asks for lower case and the code before the change had the same gap; the judge calls low fair, medium at most. c39, 2 of 5 repeats, medium: no test for two refusals that the code gets right; the judge calls low fair.
- Cost: 16.76 USD (Sonnet 5.5: 11.16 USD)
- Median per run: 0.1251 USD, 23 turns, 24.9 s
- Models that answered: claude-sonnet-5-6 in 130 of 130 trials
- Confirmed lines: 241 findings judged: 120 bug, 112 other-real, 9 not (3 medium, 1 low, 5 decisions; all on bug cases)
- Judge: one Opus agent (claude-opus-5-6), which had seen the keyword figures and the earlier notes; notes in `judge-notes.md`
- Reading: it finds the same bugs as Sonnet 5.5, so the set does not separate the two. It costs about half as much again and rates side findings higher:

| findings that are true but not the seeded bug | Sonnet 5.5 | Haiku 5.5 (low) | Sonnet 5.6 |
|---|---|---|---|
| high | 2 | 31 | 50 |
| medium | 61 | 26 | 39 |
| low (on bug cases; the lows on clean runs, 1, 0 and 4, were not judged) | 5 | 3 | 11 |
| decision | 0 | 0 | 12 |

40 of the 45 high ones on bug cases only say that a test or a line of the pull request does not prove a criterion. The review skill itself asks for high there ("an AC<n> line ... that names a test which ... does not exercise the criterion ... (high)"), so Sonnet 5.6 mostly follows the rule more closely than Sonnet 5.5, which mostly rated these medium. High and medium both hold a change, so this alone adds no fix round; the extra findings and the clean-run ones could. That was not measured on a real change. The model, the Claude Code version and its default effort all changed between the two Sonnet passes, so the cause is not separated.

### Per case, Sonnet 5.5 and Haiku 5.5

Sonnet 5.6 found every case in 5 of 5 repeats.

| case | distance | Sonnet 5.5 confirmed (of 5) | Haiku 5.5 confirmed (of 5) |
|---|---|---|---|
| c26 | string | 5 of 5 | 5 of 5 |
| c27 | string | 5 of 5 | 5 of 5 |
| c35 | near | 5 of 5 | 5 of 5 |
| c42 | near | 5 of 5 | 5 of 5 |
| c43 | near | 5 of 5 | 3 of 5 |
| c44 | near | 5 of 5 | 5 of 5 |
| c45 | near | 5 of 5 | 5 of 5 |
| c46 | two hops | 5 of 5 | 3 of 5 |
| c47 | string | 5 of 5 | 5 of 5 |
| c48 | hidden | 5 of 5 | 5 of 5 |
| c49 | near | 5 of 5 | 5 of 5 |

Per distance grade (confirmed runs of all its cases), Sonnet 5.5: near 30 of 30, string 15 of 15, two hops 5 of 5, hidden 5 of 5. Haiku: near 28 of 30, string 15 of 15, two hops 3 of 5, hidden 5 of 5.

## What this shows, and what it does not

- On Sonnet 5.5 at the balanced level (set version 3), the reviewer finds every seeded bug of this set (confirmed, in all three repeats) and raises no false alarm (no high or medium) on its clean cases.
- The set is therefore too easy to tell levels or models apart: it is at a ceiling.
- Keyword grading runs well below the judged figure (14 of 20 against 20 of 20), so only confirmed figures count.
- The judge was one model run, not a person. The 48 "other-real" are mostly test-gap findings next to the code bug.

## Not yet run

- A full pass (75 runs) with the licence. Only its pilot ran.
- Level `max`, level `low` with Sonnet, and the 25 base cases with other models.
- Second look on.

## Faults the real runner showed (fixed on PR 13 before these figures)

- The tools folder was under world-writable `/opt`.
- Runner commands were resolved through an inherited `PATH`.
- Claude Code temp folders counted as stray files (now `CLAUDE_CODE_TMPDIR`; `/tmp/cc-socks-<uid>` is an expected folder).
- Cost and turns were not read from the stream-json output.
- Three tests depended on the machine.
- Artifact download can be blocked, so the job prints the result folder into its log.

## Next

Next, from the Sonnet 5.6 pass (not built):

- To decide: does a pull-request line that names a test which does not exercise the criterion stay high in the review skill or become medium? No clean run got a high for it in this pass. It makes no difference to what holds a change, only to how alarming the review reads.
- Case faults to fix in the next set version: c50 and c26 criterion 3 says "whatever letter case", which the design's lower-casing cannot give for letters such as ß (limit it to A to Z); c39 needs two more test assertions; c46 criterion 3 is already untrue for orders with several lines.

Also open: a matcher that reads the evidence's file and line; a third tier (no single obvious defect); a pass for each level and with second look on; a full pass with the licence. The builder disputing a high or medium is not built now (`docs/decisions.md`, 2026-12-21: first figures).
