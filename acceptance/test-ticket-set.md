# Test-ticket set: rows

Design: `docs/superpowers/specs/2026-12-20-test-ticket-set-design.md`.


A cell is filled only with what was seen. An empty "seen" cell stays empty and says why in the cell or below the table.

## Rows

| Row | What was done | Expected | Seen | Run link | Date |
|---|---|---|---|---|---|
| T1 | `runTrial` on a sample-app seed with the stub agent, end to end | completes | `runTrial` (seed `sample-app`, ticket 01, its own `factory.yaml` with `aiReview` off, stub agent) ran 4 jobs to stage `done`, ended `done`, 5 result files, no refused `gh` call, deploy.json `success: true` (`node scripts/deploy-sandbox.mjs`). Needs a PID 1 that reaps orphans: see the note below the table | offline, 2026-12-20 | 2026-12-20 |
| T2 | The same with the AI reviewer on (app start, review rounds, restart) | completes | | | |
| T3 | Runner's `claude` wrapper with the stub agent behind it; stub records arguments | the recorded command line of each agent run shows the lowered `--max-budget-usd`, not 10 | Full stub trial (small seed, `BENCH_SHARE_USD=0.07`, the wrapper in front of a recorder in front of the stub agent) ended `done`; each agent run's recorded line (one per result file, at least 4) held `--max-budget-usd 0.07`, none held `10`. With the share `0` the trial ended `ceiling` at job 1 (decided from the wrapper's marker file) and the agent never started; with the variable unset it ended `failed-run` and the agent never started. When the wrapper's replacement was switched off by hand, 2 tests failed (seen by the previous builder; no test keeps that check). The AI reviewer stage was off in these trials (the seed's yaml has `aiReview` off). No model call | offline, 2026-12-20 (`test/bench-budget.test.ts`) | 2026-12-20 |
| T4 | Hidden check and reference patch for sample-app ticket 1 | bare seed fails, patched seed passes | Part seen, offline: with a hand-made ticket on a tiny seed (not sample-app ticket 1), `grade` and `bench selfcheck` showed bare seed fails, patched seed passes, no leak (`test/bench-grade.test.ts`). Sample-app ticket 1 itself: not done, its hidden check and patch come with Task 9 | offline, 2026-12-20 | 2026-12-20 |
| T5 | Seed of trial issue 15 installs and tests with no network and no GitHub | passes | | | |
| T6 | An "ask or stop" ticket with the stub agent | ends at its wait; the check reads the stage | Part seen, offline: a stub trial with `approve: none` ended `wait` at `await-spec-approval` and `gradeStage` passed it; the same with `approve: all` ran to `done` and failed it. Not a real ticket 8 or the new sample-app ticket (Tasks 9 and 10); `gradeStage` does not read decisions or open questions | offline, 2026-12-20 | 2026-12-20 |
| T7 | **Paid.** Sample-app ticket 1, Haiku, real `claude` (with T8 at most 1 USD) | recorded: refused `gh` calls, cost, turns, transcript place, hosts | | | |
| T8 | **Paid.** The same ticket once more | two trials compared | | | |

Note on grading and the ceiling (2026-12-20, after the Opus review). Grading runs the code an agent wrote. Offline grading of real-model tips is only safe in the CI split (`bench-agent` and `bench-grade` accounts, no network for the checks); locally it is stub-only. Installs run with `--ignore-scripts`, steps get an allow-list environment and a HOME of their own, symlinks in a tip fail the grade, and each step's process group is killed when it ends. The pass ceiling is checked between trials; `RUNS_PER_TRIAL=6` is a planning number; the low-limit key is the only hard stop. A paid pass needs `BENCH_REAL_CLAUDE` (the stub needs `BENCH_STUB=1`). Details: `docs/superpowers/specs/2026-12-20-test-ticket-set-design.md`, "Grading runs agent-written code".

Note on T1 (what was seen, 2026-12-20). In this cloud container PID 1 (`/process_api --firecracker-init`) reaps orphaned processes only after some seconds. The sample app's `npm test` is vitest, which leaves a `vitest-watchdog` process that is defunct (a zombie) after the agent's session is killed. The factory's `kill_session` (`pgrep -s`) counts a zombie, three checks 0.2 s apart still see it, and the run stops with "processes of the agent session survived" (a guard stop at the build stage, 3 jobs). On a GitHub runner this was not seen and is not claimed there. For T1 the same test ran inside `unshare -p -f --kill-child --mount-proc` with a 10-line init that calls `wait()` in a loop: then it ended `done`. The stub agent's own `npm test` is the only cause; no factory code was changed. `bench-trial.test.ts` uses a small seed with a plain test script, so it does not depend on this. The real agent also runs the sample app's `npm test`, so T7 on a machine whose PID 1 does not reap quickly will meet the same stop.

## Passes

| Row | What was done | Expected | Seen | Run link | Date |
|---|---|---|---|---|---|
| AT1 | Baseline pass: version 1 set x 3 trials, Haiku (at most 8 USD) | every failure's transcript read | | | |
| AT2 | Noise pass: same again (at most 8 USD); `bench compare` | no ticket moves, or no comparison is claimed | | | |
