# One client-CI mechanism: keep `ci.enabled`, remove `clientCi`

Status: **built on branch `claude/project-thread-lqex47`, not merged; pending the owner's decision** (`docs/decisions.md`): on 2026-12-20 the owner approved the `clientCi` design as recommended (`2026-12-20-quality-batch-b.md`), and this plan drops it. Read against `main` at bcceb9f. No trial row was run before this plan was written; R2 to R4 were run on 2026-12-23 after the build (`acceptance/cloud-local.md`), and the gap R2 showed is fixed on this branch. Still to check before the trial repository is updated: its `factory.yaml` has no `clientCi` key.

## Recommendation

**(b): remove the unwired `clientCi` code and docs, keep `ci.enabled`.**

- `ci.enabled` does the job of Q3 (read the client's checks on the verified code, two fix rounds, stop for a person, refuse the deploy on red) and most of it was seen on real GitHub (`acceptance/cloud-local.md`, C1-1 to C1-7).
- `clientCi` is a config key and a read command. Setting it changes nothing at run time. Finishing it means Tasks 18 to 22 (a second record, two more stages, a label, a job, a trigger) beside stages that already exist.
- Two keys with nearly the same name are a trap for a client: the one that looks complete does nothing.
- What `clientCi` does better is small, and can be added to `ci.enabled` one piece at a time.

## What `clientCi` would add

| In the `clientCi` design | In `ci.enabled` today | Worth keeping? |
|---|---|---|
| Warns when the client's CI holds secrets, `id-token: write`, `secrets: inherit` or a self-hosted runner | warns only about report permissions | **Yes: port it (Task 1).** Built and tested already; agent-written code runs in that CI |
| `validate-config --remote` warns about a check name with no result on the default branch | no; a wrong name ends at `await-ci`, `not-started` | Later, if a client hits it |
| Reads in a job with no agent (D2), so the agent's token gains nothing | the `run` job's token has `checks: read` and `statuses: read` (no logs) | Later. A real but small difference; the owner approved D2, so say it when asking |
| A check is workflow file plus job | name, or name plus GitHub App; worst of all runs of a name counts | No. The app id does not tell two Actions workflows apart, but a forged success cannot hide a failed check run |
| A check that also fails on the default branch uses no fix round | uses up to two rounds; a round that changes no code stops it | Later, if fix rounds are wasted in practice |
| Label `factory:client-ci-override` for a failed or missing check | none; ways on are a fix, a new commit, or changing `ci.requiredChecks` | Later, only on the owner's wish: it lets a red check through |
| An approval given before CI was green must be given again | it counts once the checks are green | Owner's choice; not part of this plan |
| `reenter`: `workflow_run` wakes a waiting change | a poll of at most `waitMinutes`, then `/factory` | No: `workflow_run` is ruled out by a tested rule |
| The check's title and summary go to the builder | names, conclusions, annotations | Only if row R3 shows annotations are too thin |

`ci.enabled` also has what `clientCi` lacks: required names read from branch protection, commit statuses of other CI systems, the wait for running checks, and use with a harness other than Claude Code.

## Rows C1 to C14

"Proven" means seen in a `ci.enabled` run; the source row is in `acceptance/cloud-local.md`.

| Row | State | Owner's click? |
|---|---|---|
| C1 waiting run, button, expiry | Partly proven (C1-3): the run is `action_required`, with no jobs. The button and the expiry time were not recorded | yes, for the button (R7) |
| C2 checks after approval | Partly proven (C1-3): an approved run (through the REST API) put a `test` check run on the commit; it failed there. A required check turning green by approval was not seen | yes (R7) |
| C3 the same on a session's pull request | Not proven. Adds nothing to R7 | yes; drop |
| C4 a person's push starts CI, readable | Proven (C1-1: a person's empty commit got a green `test`, and the factory counted it) | no |
| C5 job token reads checks and annotations | Proven on the public trial repository (C1-5, C1-6). Private: not run (R5) | no |
| C6 required names | Partly proven (C1-6): classic protection is read through `GET branches/<b>`. A ruleset: not run (R5) | no |
| C7 dispatch | Cut from the start | no |
| C8 `workflow_run` | Not needed: no `reenter` | yes; drop |
| C9 what annotations hold | Partly proven (C1-4: an annotation reached the builder and was acted on). File and line of a lint error: not seen (R3) | no, if the session pushes |
| C10 `skipped` | Not proven, and `ci.enabled` counts it as a pass (`src/checks/state.ts`) (R2) | no |
| C11 push while a run waits | Not needed: the factory never reads a held run | yes; drop |
| C12 a report posted by agent code | Not proven; the defence is offline-tested only (R4) | no, if the session pushes |
| C13 head commit or merge commit | Head commit: proven (C1-2, counted on the verified commit). The tested tree: GitHub's docs only, changes nothing | yes; drop |
| C14 runs and jobs calls, large job outputs | Not needed: `ci.enabled` uses neither | no; drop |
| AC1 wait, then deploy approval | Proven in substance (C1-1, C1-2) | no |
| AC2 red check, fix round, green | Partly proven: the automatic rounds ran but fixed nothing (C1-5); a fix went green through a person's `/factory fix` in a local run (C1-4) (R6) | no |
| AC3 override label | No such label | no; drop |

## Trial rows worth running later

None is needed before the removal. All on the trial repository. "Free" means no model money. R2 to R4 use a scratch pull request pushed by the session, so CI starts by itself; the result is read with the factory's own read-only command, `node dist/factory.mjs ci results --repo <r> --commits <sha> --out <dir> --config <f>`, where `<f>` is a scratch copy of `factory.yaml` with that row's `requiredChecks`.

| Row | From | What to do | Expected | Cost | Needs the owner |
|---|---|---|---|---|---|
| R1 | C1-1 | On the next ticket that runs anyway: an empty commit while the log shows `ci wait` | the same run goes on when the check turns green | no extra | no |
| R2 | C10 | Two jobs: one with `if: false`; one that `needs` a job that fails. Require each name in turn | Both report `skipped`. **If the second reads as green, a failed CI can pass**: then decide whether `skipped` still counts, or document "use `if: always()`" | free | no |
| R3 | C9 | A commit with an eslint error, a second with a failing test | `ci-results.md` names file and line for both. If it holds only "Process completed with exit code 1", add the check's summary | free | no |
| R4 | C12 | A job posts a `success` check run named `test` on a commit where `test` failed: once with `contents: read`, once with `checks: write` | refused the first time; the second time it appears and the state stays `failed` | free | no |
| R5 | C5, C6, C1-6 | `requiredChecks` unset, once with a ruleset and once on a private repository | the names are read, or the comment says `unreadable`; never green by accident | free to read; a full run costs a ticket | yes: a ruleset or a private repository to use |
| R6 | AC2 | CI agent on, one small ticket, a lint rule only the client's CI runs | one `ci-fix` round fixes it and `test` turns green | at most 1 USD | yes: the spend |
| R7 | C1, C2 | The owner presses "Approve workflows to run" on a held run of a good commit | `test` is green and the merge box accepts it; then the guide can offer the button beside the empty commit | free | **yes: the click.** The session never approves, by button or REST |

Order: R2, R4, R3 (one sitting), then R1 with the next ticket. R5 to R7 when the owner wants them.

## Tasks

One pull request; Sonnet builds, a different Opus agent reviews.

### Task 1: Keep the secret warnings, under `ci.enabled`

- [ ] In `test/client-ci-config.test.ts`, change the cases of "secrets in a named workflow file" to `ci: { enabled: true }`. Add: `ci.enabled: false` says nothing; a workflow with no `pull_request` trigger says nothing; the factory's own file is skipped. Run them; they fail.
- [ ] In `src/cli/stage.ts`, turn `clientCiSecretWarnings` into `ciSecretWarnings(cfg, workflows)`, with the input of `ciWorkflowPermissionWarnings` and the prefix `ci.enabled:`. It looks at files whose text names `pull_request`. The patterns stay.

### Task 2: Remove `clientCi`

- [ ] Delete `src/client-ci/`, `src/cli/client-ci.ts`, `test/client-ci-read.test.ts`.
- [ ] Remove `clientCi` from `src/config/schema.ts`, `src/ci/sign-in.ts` (fingerprint), `src/cli/sign-in-check.ts` (message), `src/settings/catalog.ts`; `clientCiProblems` and the `--remote` block from `src/cli/stage.ts`; `client-ci read` from `src/cli/main.ts` and `src/cli/subcommands.ts`; `workflowRuns`, `runJobs`, `checkOutput` from `src/github/client.ts`, with any helper nothing else uses.
- [ ] Take `client-ci` out of `FACTORY_JOB_NAMES` (`src/ci/workflow.ts`): no such job exists, and a client may have one of that name. Keep the rest: `ci.requiredChecks` uses the list.
- [ ] Rename `test/client-ci-config.test.ts` to `test/ci-config.test.ts`; **keep** its `ci.enabled`, `ci.requiredChecks`, job-name and `environments` cases. Update `test/cli-support.test.ts`, `test/settings.test.ts`, `test/workflow.test.ts`.
- [ ] Add one test: a `factory.yaml` with `clientCi` is refused and the message names the key. A config that sets it stops parsing after an update, so the release note says: delete `clientCi`, use `ci.enabled` and `ci.requiredChecks`. Look at the trial's `factory.yaml` before it is updated.
- [ ] Check: no pinned render hash and no fingerprint of a config without `clientCi` moves. `npm run typecheck`, `npm run bundle`, the tests above, and `test/checks-state.test.ts test/checks-results.test.ts test/cli-ci.test.ts test/gate-ci.test.ts`.

### Task 3: Docs

- [ ] Remove the `clientCi` section and pointer from `docs/onboarding.md`, its rows from `docs/settings.md`, its row from `docs/cli.md`.
- [ ] Delete `acceptance/client-ci.md` and `acceptance/scratch/{bot-push,reader,wfrun}.yml`; add R1 to R7 to `acceptance/cloud-local.md` with empty "seen" cells.
- [ ] Mark the CI design and Phase 4 of the batch B plan "superseded by this plan". Keep them as history.
- [ ] Correct Q3 and the "C1 to C14" lines in the master plan, `docs/handoff.md` and `docs/status.md`; record the owner's answer in `docs/decisions.md`.
- [ ] Check: `git grep -nE 'clientCi|client-ci'` finds only this plan, the superseded design and plans, the decision, the release note and the refusal test.
