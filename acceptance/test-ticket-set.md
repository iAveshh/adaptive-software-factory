# Test-ticket set: rows

Design: `docs/superpowers/specs/2026-12-20-test-ticket-set-design.md`.


A cell is filled only with what was seen. An empty "seen" cell stays empty and says why in the cell or below the table.

## Rows

| Row | What was done | Expected | Seen | Run link | Date |
|---|---|---|---|---|---|
| T1 | `runTrial` on a sample-app seed with the stub agent, end to end | completes | `runTrial` (seed `sample-app`, ticket 01, its own `factory.yaml` with `aiReview` off, stub agent) ran 4 jobs to stage `done`, ended `done`, 5 result files, no refused `gh` call, deploy.json `success: true` (`node scripts/deploy-sandbox.mjs`). Needs a PID 1 that reaps orphans: see the note below the table | offline, 2026-12-20 | 2026-12-20 |
| T2 | The same with the AI reviewer on (app start, review rounds, restart) | completes | | | |
| T3 | Runner's `claude` wrapper with the stub agent behind it; stub records arguments | the recorded command line of each agent run shows the lowered `--max-budget-usd`, not 10 | Full stub trial (small seed, `BENCH_SHARE_USD=0.07`, the wrapper in front of a recorder in front of the stub agent) ended `done`; each agent run's recorded line (one per result file, at least 4) held `--max-budget-usd 0.07`, none held `10`. With the share `0` the trial ended `ceiling` at job 1 (decided from the wrapper's marker file) and the agent never started; with the variable unset it ended `failed-run` and the agent never started. When the wrapper's replacement was switched off by hand, 2 tests failed (seen by the previous builder; no test keeps that check). The AI reviewer stage was off in these trials (the seed's yaml has `aiReview` off). No model call | offline, 2026-12-20 (`test/bench-budget.test.ts`) | 2026-12-20 |
| T4 | Hidden check and reference patch for sample-app ticket 1 | bare seed fails, patched seed passes | Part seen, offline: with a hand-made ticket on a tiny seed (not sample-app ticket 1), `grade` and `bench selfcheck` showed bare seed fails, patched seed passes, no leak (`test/bench-grade.test.ts`). Then on the real set (factory-bench branch claude/project-thread-lqex47, commit 408ae51, seed `todo-api`, tickets 1 to 3), `selfcheck()` run from this repository as root, stub only, no model, no network, 0 USD, printed `{"id":"1","seedFails":true,"referencePasses":true,"leak":[]}`, the same for ids 2 and 3, then `selfcheck ok: 3 tickets` (2026-12-21). Also seen with `grade()` on tickets 1 to 3: the bare seed fails the hidden check and passes its own tests; the reference passes; the reference with `scripts.test` set to `true` still passes (seed scripts are restored); the reference with the seed test files deleted fails (`seedTests` false); the reference with every test of the seed test files skipped still passes for ticket 1 (files restored) and, for tickets 2 and 3, where the `mustChange` files are the tip's own, skipping them is not caught by `grade` (the hidden check and the test-integrity counts are the guard) | offline, 2026-12-20 | 2026-12-20 |
| T5 | Seed of trial issue 15 installs and tests with no network and no GitHub | passes | In this container, offline (factory-bench seed `pastebin-5`, branch claude/project-thread-lqex47): inside `unshare -n` with only loopback up (a call to api.github.com failed), `pnpm install --frozen-lockfile --ignore-scripts --offline` from a warm pnpm store, then `pnpm test` (front-end build and vitest) passed 34 files, 279 tests; `format:check` and the deploy command `npm run build` (wrangler dry run) passed. A cold install needs the npm registry. Also offline, `selfcheck()` on tickets 1, 2, 3, 4, 5 and 10 printed `seedFails: true`, `referencePasses: true`, `leak: []` for each; for 4, 5 and 10 `grade()` showed the bare seed failing only the hidden check (seed tests and format pass) and the reference passing all three. With network (registry only needed), a stub `runTrial` of ticket 5 ran 4 jobs to `done` inside a PID namespace with a reaping init (without it: the guard stop of the note on T1). Not seen: a GitHub runner, or the `bench-agent` and `bench-grade` accounts | offline, 2026-12-22 | 2026-12-22 |
| T6 | An "ask or stop" ticket with the stub agent | ends at its wait; the check reads the stage | Part seen, offline: a stub trial with `approve: none` ended `wait` at `await-spec-approval` and `gradeStage` passed it; the same with `approve: all` ran to `done` and failed it. Not a real ticket 8 or the new sample-app ticket (Tasks 9 and 10). Version 1 tickets 1 to 3 (2026-12-21) are all command-check tickets; none is ask-or-stop, so T6 was not run on them and stays as above; `gradeStage` does not read decisions or open questions | offline, 2026-12-20 | 2026-12-20 |
| T7 | **Paid.** Sample-app ticket 1, Haiku, real `claude` (with T8 at most 1 USD) | recorded: refused `gh` calls, cost, turns, transcript place, hosts | | | |
| T8 | **Paid.** The same ticket once more | two trials compared | | | |

Note on the trial-app seeds (2026-12-22). They showed two runner faults, both fixed: `parseTestCount` did not read a coloured vitest summary, so the tip's test count was silently not checked (now the colour codes are removed; test in `test/bench-grade.test.ts`); and the seeds need pnpm, which neither job of `bench.yml` installed (both now do, `pnpm@10.28.0`; test in `test/bench-workflow.test.ts`). The `selfcheck()` and `grade()` runs in row T5 were made before the first fix; the test count of tickets 4, 5 and 10 is checked from the fix on.

Note on grading and the ceiling (2026-12-20, after the Opus reviews). Grading runs the code an agent wrote. Installs run with `--ignore-scripts`, steps get an allow-list environment and a HOME of their own, the user/global npm config is off, the tip's package-manager rc files, runner config, package.json scripts and `scripts/` files are replaced by the seed's, symlinks in a tip fail the grade. The limits, plainly:
- **Environment variables are the only thing hidden from the agent locally.** The agent's jobs and the grading steps run as the same OS user as the runner, so `/proc/<ancestor>/environ` and the sibling hidden-run folder are readable (seen by the Opus probe: 4 ancestors of the agent held `BENCH_SET`). The allow-list environment keeps names out of the agent's own environment, nothing more.
- **The hidden files stay in the work tree during the seed-run and format steps** (they are removed when grading ends, not between steps).
- **A `setsid` or double-forked child escapes the process-group kill** of a step; the kill reaches the group, not every descendant.
- **The ceiling marker can be forged by a same-user agent.** That only makes a trial look like `ceiling`, never like a pass.
- **The test count is read from the output of the seed's test command, and tip code that the seed's tests load runs in that same process**: it can print a summary line and exit 0. The restore (seed scripts, rc files, `scripts/`, runner config) and the removal of extra test files close the other ways in; this one stays. The hidden check is the guard against it.
- **Therefore real-model trials and real-model grading run only in the CI split**: the `bench-agent` and `bench-grade` accounts on separate machines or jobs, with `hidden/` and `reference/` never on the agent's machine. Locally the runner is stub-only: `run.bench.ts` refuses `BENCH_REAL_CLAUDE` unless `GITHUB_ACTIONS=true` and `BENCH_PAID=1` are both set.
The pass ceiling is checked between trials; `RUNS_PER_TRIAL=6` is a planning number; the low-limit key is the only hard stop. A paid pass needs `BENCH_REAL_CLAUDE`, `GITHUB_ACTIONS=true` and `BENCH_PAID=1` (the stub needs `BENCH_STUB=1`). Details: `docs/superpowers/specs/2026-12-20-test-ticket-set-design.md`, "Grading runs agent-written code".

Note on T1 (what was seen, 2026-12-20). In this cloud container PID 1 (`/process_api --firecracker-init`) reaps orphaned processes only after some seconds. The sample app's `npm test` is vitest, which leaves a `vitest-watchdog` process that is defunct (a zombie) after the agent's session is killed. The factory's `kill_session` (`pgrep -s`) counts a zombie, three checks 0.2 s apart still see it, and the run stops with "processes of the agent session survived" (a guard stop at the build stage, 3 jobs). On a GitHub runner this was not seen and is not claimed there. For T1 the same test ran inside `unshare -p -f --kill-child --mount-proc` with a 10-line init that calls `wait()` in a loop: then it ended `done`. The stub agent's own `npm test` is the only cause; no factory code was changed. `bench-trial.test.ts` uses a small seed with a plain test script, so it does not depend on this. The real agent also runs the sample app's `npm test`, so T7 on a machine whose PID 1 does not reap quickly will meet the same stop.

## Passes

| Row | What was done | Expected | Seen | Run link | Date |
|---|---|---|---|---|---|
| AT1 | Baseline pass: version 1 set x 3 trials, Haiku (at most 8 USD) | every failure's transcript read | | | |
| AT2 | Noise pass: same again (at most 8 USD); `bench compare` | no ticket moves, or no comparison is claimed | | | |

## Paid trials on tickets 4, 5 and 10 (seen 2026-12-23)

Sonnet 5.6, licence credential, set version 3, factory ecaa651. The BENCH API key was out of credit. One trial per ticket; the cost is an estimate, a licence run is not billed per token.

| Ticket | Passed | Estimated cost (USD) | factory-bench run |
|---|---|---|---|
| 4 | 1 of 1 | 1.26 | 51152909426 |
| 5 | 1 of 1 | 1.10 | 51150086829 |
| 10 | 1 of 1 | 1.20 | 51152925966 |
