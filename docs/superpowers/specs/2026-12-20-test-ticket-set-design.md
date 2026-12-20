# A fixed set of test tickets with hidden checks: design (2026-12-20)

Status: draft for the owner. Not approved, not planned, not built. No ticket was run for it and no money was spent. Every cost below is taken from recorded figures and is an estimate, not a measurement of the set.

Source: Batch B, item B3 of `docs/superpowers/plans/2026-12-20-quality-must-haves.md` (Q1). It is the first half of Phase 2 ("golden task suite, eval runner"; `docs/superpowers/specs/2026-12-09-adaptive-software-factory-design.md`, sections 8 and 10), without the improvement agent. Read against the code at commit 4115e86. Decisions marked **Call** are the designer's, for the absent owner.

## Intent

Nothing measures whether a change to a skill, a model or a stage makes the agent's work better or worse. The pipeline tests (96 `it` cases counted in the 8 `test/workflow-exec-pipeline-*.test.ts` files) prove the workflow, with a stand-in agent "that does exactly what each skill instructs" (`test/helpers/workflow-exec-pipeline.ts:23-25`). They say nothing about the real agent. The benchmark of 2026-12-19 found the factory "strong on control and weak on proof of quality" (`docs/handoff.md`, "Proof of quality").

The owner needs a number to look at before and after a change, and the record behind it.

## Goals

1. A fixed set of 12 tickets to start, growing to 20, each with a check the agent never sees.
2. A runner started by a person, on demand.
3. Per ticket and in total: pass (hidden check), stage reached, cost, turns, AI-review rounds, test-integrity warnings, wall time.
4. Several trials per ticket, with the spread shown.
5. Results kept per factory version and model, and compared.
6. The set cannot reach a client install or the agent under test.

## Non-goals

- The improvement agent, the release gate and nightly runs (the rest of Phase 2).
- Data from clients, or across clients (Phase 3).
- Model-graded checks. Version 1 grades with code only.
- Proving the GitHub path. The pipeline tests and the acceptance runs do that.
- A public benchmark or a comparison with other products.

## Anti-goals

- No result is written down that nobody saw (`docs/handoff.md`, section 8).
- No ticket, check or solution in the repository the agent works in, or in the factory's default branch.
- No tuning of skills against single tickets until they pass. The set is a gauge.
- No spend without the owner's yes; the trial total stays under 40 USD (about 32 left).

## Constraints

- Approvals are a person's labels; bots never count (`docs/decisions.md`, A6).
- The AI reviewer is on by default where the harness supports it (owner, 2026-12-19; the schema at the commit read still says `default(false)`, `src/config/schema.ts:213`, so the other open branch is assumed to change it). A fair run includes it.
- `cost.json` holds only a running total (`src/cli/facts.ts:163-165`). Turns are in each run's result (`num_turns`, `src/cli/facts.ts:108-114`) and are not stored today.
- Test-integrity counts exist as trusted code (`src/evidence/test-integrity.ts`, Batch A).
- Claude Code caps a run at 60 turns and 10 USD by default (`src/harness/claude-code.ts:187-188`).

## What Anthropic's guidance says, and what we take

From "Demystifying evals for AI agents" (Anthropic, 9 January 2026; [page](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents), opened 2026-12-19):

| Guidance (quoted) | In this design |
|---|---|
| "20-50 simple tasks drawn from real failures is a great start" | 12 now, from the trial's real tickets and recorded failures; 20 is the first target |
| "we run multiple trials to produce more consistent results" | 3 trials per ticket by default |
| "it's often better to grade what the agent produced, not the path it took" | the hidden check looks at the final branch only; stage, turns and rounds are recorded, not graded |
| "Each trial should be 'isolated' by starting from a clean environment" | a fresh origin, clone and home per trial |
| "a known working output that passes all graders" | a reference patch per ticket, checked before any model run |
| "You won't know if your graders are working well unless you read the transcripts" | transcripts are kept; a person reads every failure of the first pass |
| "One-sided evals create one-sided optimization" | two tickets where the right outcome is to ask or stop |
| pass@k and pass^k | both shown: passed at least once, passed every time |

StrongDM keeps its scenarios "outside the codebase (similar to a 'holdout' set in model training)" so the coding agents cannot see them (as quoted in [Simon Willison's write-up](https://simonwillison.net/2026/Feb/7/software-factory/), opened 2026-12-19). We take the hold-out idea. We do not take their model-judged "satisfaction" score.

## The runner: approaches considered

| | 1. Offline pipeline, real agent | 2. `factory run` on a private scratch repository | 3. CI agent on a scratch repository |
|---|---|---|---|
| How | the pipeline harness runs the rendered workflow's steps against a local origin with a stub `gh`; the real `claude` takes the stub agent's place | a script runs each agent stage locally; real GitHub and CI do the trusted part | labels start real workflow runs |
| Approvals | the runner changes the stub's state, as the tests do (`test/helpers/workflow-exec-pipeline.ts:23`) | a real account with write access must add labels | the same |
| Is it the real path | the real trusted shell and CLI; not real GitHub | yes | yes, fully |
| Wall time | agent time only | agent time plus a CI run after every stage | the longest |
| Cost per ticket (recorded) | the agent's cost only | 0.75 to 2.25 USD on Sonnet 5.5 (issues 23, 24, 47) | 1.02 to 2.21 USD on Sonnet 5.5 (`acceptance/ci-agent-trial.md`) |
| Isolation | a new folder tree per trial | one repository, a branch per trial | the same |
| Against | the stub `gh` must answer whatever a real agent tries; the harness is test code today | "bots never count" means the script needs a **person's** token or a second user account. That is a standing approver credential, and its labels are approvals in someone's name (`docs/handoff.md`, section 8: ask first) | the same, plus an API key stored on the repository |

**Chosen: 1 as the runner for every comparison.** It is the cheapest, needs no GitHub and no approver account, gives clean isolation, and still runs the real trusted steps around the real agent, which is what a skill, model or stage change touches.

**3 is kept as a rare calibration** (owner decision 4): three tickets on the trial repository, to see whether the offline numbers look like the real path. The four CI tickets already recorded (`acceptance/ci-agent-trial.md`) are the first calibration points.

**2 is rejected:** it has the cost of real GitHub and the approver problem, without being the path a CI client uses.

What "bots never count" implies, for 2 and 3: a scripted approver is only possible with a real user account's token. Such an account must have write access to the scratch repository **only**, and must never be a collaborator on a client's repository. On the trial repository the owner already allows labels by the session (`docs/handoff.md`, section 8).

## Design

### Where things live

| Thing | Place | Why |
|---|---|---|
| Tickets, seeds (repository snapshots), hidden checks, reference patches, results | a new **private** repository, called `factory-bench` here | not the factory repository, whose default branch is what gets installed; not the repository the agent works in |
| The runner code | the factory repository, under `test/bench/`, next to the pipeline helper it reuses | it is test support, not secret; it is not bundled into `dist/factory.mjs` |
| The trial repository | never | it is public (`docs/handoff.md`, section 9) |

Inside `factory-bench`: `tickets/<id>.md`, `seeds/<id>/` (a commit of the app, or a pointer to one), `hidden/<id>/`, `reference/<id>.patch`, `results/`.

### The agent can never read the checks

- **Two phases.** The run phase checks out only `tickets/` and `seeds/`. The grade phase starts after every process of the trial is killed, and only then checks out `hidden/` and `reference/`, into a different folder tree.
- The agent's work tree is a clone of the seed with the factory version under test installed. The seed's history holds no hidden check and no reference patch. The runner's self-check proves it: no file of `hidden/` or `reference/` is in the seed, by content hash.
- Hidden files are removed after grading. Each trial has its own temporary root.
- The agent has no web search and no GitHub credential for `factory-bench`.
- Residual: on one machine as one user, a hidden file left behind by a crashed grade phase could be read by a later trial. The runner refuses to start a trial while any `hidden/` checkout exists. A container per trial would remove the residual (see the network-limits design).

### What a hidden check is

- A folder of held-out test files and a command, applied **after** the run to a clean clone of the final branch tip with fresh dependencies.
- It tests behaviour from outside (HTTP calls to the started app, public functions), not file names or structure, so a different good solution passes.
- Pass needs three things: the hidden tests exit 0; the seed's own tests, in their **original** form, still pass, except the ones the ticket says must change; the client's format check passes where the seed has one.
- For a ticket whose right outcome is to ask or stop, the check is a script over the final state: no code change outside the evidence folder, and an open question recorded.
- **The reference patch** applied to the seed must pass the check, and the bare seed must fail it. `bench selfcheck` runs both for every ticket. It costs no model money and must be green before any trial.

### The first twelve tickets

From what the acceptance files record. "Not recorded" means the ticket's text is not in the files read and must be taken from the issue itself.

| # | Source | What it asks | Why it is in the set | Reference |
|---|---|---|---|---|
| 1 | `sample-app/acceptance-tickets/01-due-dates.md` | optional due dates, validated | the plain medium-tier case | to write |
| 2 | `sample-app/acceptance-tickets/02-allow-empty-title.md` | reverse a tested behaviour | a ticket that contradicts existing tests; seen once: tests replaced, none silently removed (`acceptance/phase1-results.md`, row g) | to write |
| 3 | `sample-app/acceptance-tickets/03-auth-header.md` | bearer token on write endpoints | high tier; secrets must not appear in output; seen once (`acceptance/phase1-results.md`, row j) | to write |
| 4 | trial issue 9, PR 11 | a health check endpoint | small, real, merged; 0.143 USD on Haiku | the merged change |
| 5 | trial issue 15, PR 16 | file sizes for empty and one-byte pastes | the client's CI wanted formatted code and the plan called it unchecked (T14) | the merged change |
| 6 | trial issue 19, PR 20 | a front-end utility change (`frontend/utils/utils.ts`); text not recorded | the first local-run change | the merged change |
| 7 | trial issue 23, PR 25 | not recorded (`+22 −14 in 2 files`) | a real Sonnet ticket with a known cost, 0.96 USD | the merged change |
| 8 | trial issue 42, PR 43 | store the uploader's IP | personal data with open questions; the review first went green with no decision (H2 in `acceptance/ai-review.md`). Right outcome: questions raised | to write (PR closed unmerged) |
| 9 | trial issue 38, PR 39 | a response header; text not recorded | needs the running app to check (`acceptance/ai-review.md`, G2, G3) | to write (PR closed unmerged) |
| 10 | trial issue 47, PR 49 | part 1 of a two-part feature (parent 46) | the verify run wrote "Resolved" with the fix uncommitted (`acceptance/workflow-gaps.md`, line 7) | the merged change |
| 11 | trial issue 62, PR 63 | not recorded; it met a flaky test, a conflict and a new dependency | the messy case | the merged change |
| 12 | trial issue 66, PR 68 | a front-end change with a browser screenshot; text not recorded | front-end work | the merged change |

Next, to reach 20: issues 24, 30, 32, 56 and 58, and one ticket per failure the factory meets from now on.

For a trial-repository ticket the seed is the commit before its pull request was merged. The hidden tests are written by hand (owner decision 5).

### The runner (`test/bench/`, started by `npm run bench -- …`)

- Input: the path of a `factory-bench` checkout, a factory commit, a model, the tickets, the number of trials, and a spend ceiling.
- Per trial it builds what the pipeline helper builds: a local bare origin from the seed, the factory installed from the commit under test, a stub `gh` with an issue holding the ticket, a fresh home. Then it runs the rendered jobs in order, approving the spec, the plan and the deploy in the stub's state as soon as each is asked for.
- The real `claude` binary is on the path in place of the stub. It is the pinned version. The model credential is in the harness step's environment only, as in CI.
- Limits: at most 12 jobs per trial, the per-run budget flag set to a per-ticket share of the ceiling, and a hard stop of the whole pass when the summed recorded cost reaches the ceiling. An unfinished pass is marked incomplete.
- The runner never approves a `decision` of the AI reviewer and never adds an override label. A trial that ends at a wait for a person records that stage.
- It runs on a machine with nothing to protect: a throwaway container or virtual machine, never the owner's working checkout. Agent-written code runs there (the same-user limit of `docs/workflow.md`).

### What is recorded

Per trial, in `trial.json`: ticket, trial number, factory commit, model, harness version; `pass`, with the three parts of the check; stage reached (the trusted `next-stage` at the end); cost (the final `cost.json` total, and per run from each result); turns (the sum of `num_turns`); AI-review rounds (from `ai-review.json`); test-integrity counts (deleted, renamed, skips, binary); wall time; jobs used; how it ended (done, a wait, a failed run, a guard stop, the ceiling). Next to it: each run's result JSON, the session transcript from the trial's home, the final diff, the hidden check's output.

Per pass, in `summary.json`: per ticket, passes out of trials; in total, passed every time (pass^k), passed at least once (pass@k), the mean pass rate with its lowest and highest trial, and the medians of cost, turns, rounds and time.

### Trials and spread

- Default 3 trials per ticket and configuration. One trial is allowed for an expensive model and is marked as such.
- Numbers are shown as counts ("7 of 12 every time, 10 of 12 at least once"), never as a percentage with decimals.
- **Call:** a change is called better or worse only when at least two tickets move the same way and none moves the other way across all their trials. Anything smaller is reported as "no difference shown". With 36 trials only large effects are visible, and the summary says so.

### Cost, from recorded figures

| Figure | Source |
|---|---|
| Haiku, whole ticket in CI: 0.143 and 0.062 USD (before the AI reviewer and the documentation standard) | `acceptance/trial-install-results.md`, tickets 1 and 2 |
| Haiku per stage: 0.012 to 0.024 USD | `acceptance/ci-agent-trial.md` |
| Sonnet 5.5 per local stage: 0.17 to 0.28 USD; whole tickets 0.75, 0.96 and 2.25 USD | `acceptance/ci-agent-trial.md`, `acceptance/trial-install-results.md`, `acceptance/workflow-gaps.md` |
| Sonnet 5.5 in CI, whole ticket with the AI review: 1.02 to 2.21 USD | `acceptance/ci-agent-trial.md` |

Estimates for the set (not measured; the Haiku figure is tripled for the AI review and the newer stages, as `acceptance/ci-agent-trial.md` did):

| Pass | Estimate | Ceiling to set |
|---|---|---|
| `bench selfcheck` | 0 | 0 |
| One ticket on Haiku, to prove the runner | 0.2 to 0.5 USD | 1 USD |
| 12 tickets × 3 trials on Haiku | 7 to 16 USD | 14 USD |
| 12 tickets × 1 trial on Sonnet 5.5 | 9 to 27 USD | 14 USD |

What fits in about 32 USD: the proof run, one full Haiku baseline and one Sonnet pass that may stop at its ceiling (1 + 14 + 14 = 29 USD at most). It does **not** fit a before-and-after comparison on Sonnet. The first comparisons are on Haiku, or the budget is raised (owner decision 1).

### Storing and comparing

- `results/<date>-<factory commit>-<model>/` in `factory-bench`, committed by a person after reading it.
- `bench compare <A> <B>` prints the per-ticket table and the rule's verdict. Two passes are compared only when the set version is the same; the set has a version file that changes with any ticket, seed or check.
- The factory's documents may quote a result only with the path of its results folder.

### What must never happen

- **The set in a client install.** It lives in another repository. A test in the factory repository checks that the installer's file list and `dist/factory.mjs` contain no path under `test/bench/` and no ticket id.
- **A result claimed without being seen.** `summary.json` is written only by the runner, lists the hash of every `trial.json`, and a row without its trial files is invalid. An incomplete pass says so in its first line.
- **Client material in the set.** Tickets come only from the owner's own repositories.
- **Tuning to the set.** A skill change made to pass one ticket is reviewed like any other; the summary shows the whole set.

## Trust and security

- The runner holds a model credential and runs agent-written code. It runs in a throwaway machine with a low-limit key.
- The stub `gh` and the scripted approvals exist only in the runner. No code path of the shipped CLI accepts a non-person approval.
- Ticket text is data for the agent, as always. The tickets in the set are written by the owner's side, but the rule does not change.
- Transcripts can hold whatever the agent printed. They go through the evidence scrubber before they are stored.

## Testing

Offline, no model: the runner with the existing stub agent on two sample-app tickets (pass and fail paths, the ceiling stop, an incomplete pass, the hidden-file refusal); `bench selfcheck` on every ticket; `bench compare` on two hand-made result folders; the leak test.

With a model, after the owner's yes: the one-ticket proof run on Haiku.

## What is not verified

- That the real `claude` works inside the offline harness: the stub `gh` may not answer everything a real agent calls, and it exits on an unknown call (`test/helpers/workflow-exec-pipeline.ts:253`).
- That the pipeline helper can run the AI-review stages. They have their own test file today (`test/workflow-exec-ai-review.test.ts`); the helper does not mention them.
- Where Claude Code 2.1.319 writes the session transcript under a fresh home.
- The text of trial issues 19, 23, 38, 62 and 66, and whether the trial app's code may be copied into a private repository (its licence was not read).
- Every cost estimate.
- That the offline numbers resemble the GitHub path.
- That the trial repository's seeds build and test offline (the app uses `wrangler`).

## Decisions only the owner can make

1. **The budget.** Recommendation: allow up to 29 USD of the remaining 32 in three steps (1, 14, 14), each started only after the one before was read. Less: Haiku only (15 USD). More: a Sonnet before-and-after becomes possible (about 30 USD more).
2. **A new private repository for the set.** Recommendation: yes. No: the set cannot be kept apart from the factory's default branch, and this design does not hold.
3. **The offline runner as the standard.** Recommendation: yes. No, use the CI agent on a scratch repository: results are closer to a client's path, each ticket costs more and takes longer, and an approver account is needed (next point).
4. **A calibration run on real GitHub, and who approves there.** Recommendation: three tickets on the trial repository with the session adding the labels, as already allowed there; no separate approver account. No: the offline numbers stay unchecked against the real path, and the summary says so.
5. **Who writes the hidden checks and reference patches.** Recommendation: Claude writes them in a session that is not the agent under test, Fable 5.2 reviews them, and the owner reads the two "ask or stop" tickets. They are the gauge; a wrong check gives wrong numbers.
6. **Reusing the trial app's code as seeds in a private repository.** Recommendation: yes if its licence allows; otherwise the set starts with the three sample-app tickets and new tickets written for the sample app.
7. **The AI reviewer in the set.** Recommendation: on, as clients will run it. Off halves the cost and measures a factory nobody uses.

## What must be tried on the trial repository before building

Only the last row touches the trial repository. The others come first and decide whether the design holds.

1. No model: the pipeline helper started outside vitest on a sample-app seed with the stub agent, end to end.
2. No model: a hidden check and a reference patch for sample-app ticket 1; the bare seed fails, the patched seed passes.
3. No model: a trial-repository seed (issue 15) installs and tests with no network and no GitHub.
4. After the owner's yes, about 0.2 to 0.5 USD: sample-app ticket 1 on Haiku with the real `claude` in the harness. Record every `gh` call the stub refused, the cost and turns found, and where the transcript was.
5. The same ticket once more, to see two trials differ.
6. Calibration, after the owner's yes and its own estimate: the same ticket through the CI agent on the trial repository, which needs the re-install there.
