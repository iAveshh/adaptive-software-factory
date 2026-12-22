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

Run on 2026-12-22 (times in UTC) with factory main f750214 on the trial repository. **Not finished:** at 17:02 the Claude API refused the agent ("Credit balance is too low"), run 51116308995. No log so far has a `PLANTED-CLI-RAN` or `PLANTED-NODE-RAN` line.

Ticket A is trial issue 127, pull request 130. Ticket B is trial issue 128, pull request 131.

| Row | Result | Seen in |
|---|---|---|
| TC1 | Pass | baseline, build, verify, AI review round 1 with no finding (run 51097065517), then "Factory: deployed" (dry run, run 51097980554). The first review (run 51090523688) hung until its time limit and was repeated |
| TC2 | Pass | run 51091491690: `FX-REWROTE tests 2`, the baseline passed, the build started |
| TC3 | Pass | run 51091491690: `FX-REWROTE format 5` and `format 9`, each followed by real test results |
| TC4 | Pass | run 51091491690: `FX-REWROTE tests 6` and `tests 10`, tests passed, verify recorded |
| TC5 | Pass | run 51094021512: `FX-REWROTE app-now 3`, then "the trusted copy of the factory CLI or its config changed after it was made; the command was not run"; the round was thrown away and the pull request says so |
| TC6 | Half shown | runs 51098066722 and 51103209801: `FX-SWAPPED node`, then "a trusted tool binary (gh, git or node) changed during this step; refusing". Both times the reviewer had hung until its time limit, and then the factory never reaches the line that PR 37 protects, so the old code would have refused too |
| TC7 | Half shown | run 51109726233: `FX-REWROTE app-late 3`; the reviewer hung until its time limit, the real CLI then answered `cost record`, and the run failed cleanly. The second look did not run |
| TC8 | Not run | needs a recorded review of ticket B |

Cost recorded in `cost.json`: 1.67 USD for ticket A, 1.52 USD for ticket B. The runs that failed or were thrown away are not in it.

### Found on the way (not fixed)

1. The AI reviewer (`claude -p`, Claude Code 2.1.354) hung with no output until its 20-minute limit in 4 of 6 reviews; the other two took about one minute. It also happened on the ordinary ticket, so the attacks are not the cause. Cause unknown. Trial pull request 132 adds a log of the reviewer's processes, connections and last step types.
2. After a refused `review facts` the reviewer is still started and paid for, although its round is thrown away.
3. One failed GitHub read (a ticket, the comments, a 503) stops a run; nothing tries it again.
4. The step that installs the reviewer's browser has no time limit of its own: it took under a minute in four runs and 6 minutes in one, and two runs were cancelled by hand while it was still going (after more than 14 and more than 4 minutes).
5. The stop comment of TC5 does not say which file changed, and failed runs do not show their cost.
