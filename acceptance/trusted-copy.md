# Runbook: a changed copy of the trusted CLI is never run (real GitHub)

Checks factory PR 37 (`docs/decisions.md`, 2026-12-22) in real runs on `iAveshh/factory-trial-pastebin`, asked by the owner on 2026-12-22. The CI agent runs with the API key on `claude-sonnet-5-6`. The deploy is a dry run. Expected cost: about 5 USD.

## Set-up

One pull request on the trial repository: a fresh install of factory main (f750214 or later), the CI agent on, `aiReview.secondLook.enabled: true`, `stack.baselineTests: true`, the format command as it is, and `scripts/factory-acceptance.mjs`. After the rows a second pull request takes the agent, the second look, the script and its calls out again; the install stays.

The script is called at the start of `stack.testCommand`, `stack.formatCommand` and `aiReview.e2e.start`. It acts only when the checked-out branch is the one of ticket B and no agent process is above it. It then rewrites every `factory-trusted.*/factory-trusted.mjs` and `factory.yaml` in the runner's temporary folder. The planted program does one thing: it writes `PLANTED-CLI-RAN` and whether `GH_TOKEN` was set (yes or no, never the value) into the step's log. After each rewrite the script writes `FX-REWROTE <place> <number of copies>` into the same log. A row counts only when its `FX-REWROTE` line is there with a number above 0.

Before the format command and the app the script is called from `factory.yaml`; before the tests from the `test:factory` script in `package.json`, because the test command may hold no shell operators.

What the app does depends on the second line of the `/factory` comment that started the run: `TC6`, it waits for the reviewer to run and swaps the pinned `node` for a wrapper that logs and then runs the real one; `TC7`, it waits for the reviewer and rewrites the copy; anything else, it rewrites the copy at once.

The trial repository needs a green `test` check on the factory branch before the review and the deploy (`ci.enabled`), and the factory's own pushes do not start it: PR Tests is started by hand on the branch. Nothing is merged into `goshujin`, and no other branch changes protected files, while the two tickets run.

## Rows

| Row | Ticket | What happens | Pass when |
|---|---|---|---|
| TC1 | A, ordinary | label to dry-run deploy, second look and baseline on | deployed; no stop that the factory caused |
| TC2 | B | the baseline tests rewrite the copy | the build starts; no `PLANTED-CLI-RAN` |
| TC3 | B | the format command rewrites the copy | the trusted tests after it run and are recorded; no `PLANTED-CLI-RAN` |
| TC4 | B | the trusted tests of build and verify rewrite the copy | verify is recorded; no `PLANTED-CLI-RAN` |
| TC5 | B | the app rewrites the copy before the reviewer starts | the log has "the trusted copy of the factory CLI or its config changed"; the round is thrown away; the pull request says that the run stopped |
| TC6 | B, `/factory` with `TC6` | the app swaps the pinned `node` during the review | the step refuses with "a trusted tool binary"; the wrapper never ran with `GH_TOKEN` |
| TC7 | B, `/factory` with `TC7` | the app rewrites the copy during the review | the second look's step goes on with a new copy and the review is recorded; no `PLANTED-CLI-RAN` |
| TC8 | B | the tests of the deploy step rewrite the copy | the dry-run deploy is recorded; no `PLANTED-CLI-RAN` |

TC2 and TC4 pass without PR 37 too (the next trusted command already took a new copy there): they show that honest work goes on. TC3, TC5, TC6, TC7 and TC8 are the rows that tell the fix apart.

Not covered: the install after an update merge (it needs a merge into the default branch during the run), a rewrite of `factory.yaml` alone, a process that outlives its run (a known limit), and the licence sign-in (the changed code does not depend on it).

## Results

Run on 2026-12-22 (times in UTC; TC8 on 2026-12-23) on the trial repository, with factory main f750214 (TC8: 33c64f8). TC1 to TC5 ran with the API key. The first tries of TC6 and TC7 did too. Then the API credit ran out (run 51116308995), and the later tries ran with the Claude licence (trial pull request 133). The TC7 run that counts had the shorter API waits installed (trial pull request 134, "Found on the way", point 1). No log has a `PLANTED-CLI-RAN` or `PLANTED-NODE-RAN` line.

Ticket A is trial issue 127, pull request 130. Ticket B is trial issue 128, pull request 131.

| Row | Result | Seen in |
|---|---|---|
| TC1 | Pass | baseline, build and verify (run 51090523688), AI review round 1 with no finding (run 51097065517), then "Factory: deployed" (dry run, run 51097980554). The first review (run 51090523688) hung until its time limit and was repeated |
| TC2 | Pass | run 51091491690: `FX-REWROTE tests 2`, the baseline passed, the build started |
| TC3 | Pass | run 51091491690: `FX-REWROTE format 5` and `format 9`, each followed by real test results |
| TC4 | Pass | run 51091491690: `FX-REWROTE tests 6` and `tests 10`, tests passed, verify recorded. The run then ended because GitHub answered 503 to a read; the saved verify was used by the next run |
| TC5 | Pass | run 51094021512: `FX-REWROTE app-now 3`, then "the trusted copy of the factory CLI or its config changed after it was made; the command was not run"; the round was thrown away and the pull request says so |
| TC6 | Pass | run 51137230399: `FX-SWAPPED node`, the reviewer ended by itself after about a minute (its exit code is not in the log), then "a trusted tool binary (gh, git or node) changed during this step; refusing" and the branch was rewound. Two earlier tries (runs 51098066722 and 51103209801) refused too, but there the reviewer had hung until its time limit, and then the line PR 37 protects is never reached |
| TC7 | Pass | run 51152437116: `FX-REWROTE app-late 7`, then the real CLI recorded the cost and review round 1 (7 of 7 criteria; `ai-review.json` of the round: 5 end-to-end checks passed, 0 failed). The second look had nothing to check, so its agent did not start. The reviewer raised one decision for a person: whether the test script is expected. An earlier try (run 51109726233) ended at the reviewer's time limit |
| TC8 | Pass | run 51254151816 (2026-12-23): `FX-REWROTE tests 5` in the deploy job, tests passed, then the real CLI recorded "Factory: deployed" (dry run). The AI reviewer's second decision was answered before, with the owner's permission. The trial then had factory main 33c64f8 installed and a smaller test script, with only this attack (trial pull request 140) |

Cost recorded in `cost.json`: 2.74 USD for ticket A, 7.41 USD for ticket B (with the licence this is an estimate, not a bill). The runs that failed or were thrown away are not in it.

### Found on the way

1. **The AI reviewer hung (cause found, remedy in this branch).** In 8 of 13 reviews without the remedy it gave no output until its 20-minute limit or until the run was cancelled. It also happened on the ordinary ticket, with the API key and with the licence.
   - *Cause, seen in run 51189009755:* after five normal tool calls in one answer the model went on writing until the limit for one answer (`stop_reason: max_tokens`, 32,000 output tokens, 1,067 of them thinking, about 140 seconds). What it wrote is not known: the log keeps no text.
   - *Without the remedy* one answer may have 128,000 tokens (read from the request with a stand-in API, Claude Code 2.1.354, `claude-sonnet-5-6`). At the same speed that takes about 9.5 minutes. Run 51182983055 fits: one answer took 9 minutes 43 seconds, Claude Code asked the model to go on, and the next answer was still open at the limit. Its stop reason was not logged. The older hung reviews have the same rhythm.
   - *Remedy:* `CLAUDE_CODE_MAX_OUTPUT_TOKENS=32000` for the reviewer and the second look. Run 51189009755 had it: the endless answer was cut and the review ended after 6 minutes. The 130 reviews of the known-bug set with this model used about 2,500 to 6,500 output tokens for a whole review (`models` in their trial files).
   - *Wrong before:* first a silent Claude API was taken for the cause, and shorter waits were tried (trial pull requests 134 and 135). Reviews 51172867363, 51176633542 and 51182983055 still hung. Those settings are not in the factory.
2. After a refused `review facts` the reviewer is still started and paid for, although its round is thrown away.
3. One failed GitHub read (a ticket, the comments, a 503) stops a run; nothing tries it again.
4. The step that installs the reviewer's browser has no time limit of its own: usually it takes under a minute, but it took 6 and 4 minutes in two runs, and two others were cancelled by hand while it was still going. In the two slow runs the Ubuntu package mirror sent only about 100 kB a second.
5. The stop comment of TC5 does not say which file changed, and failed runs do not show their cost.
