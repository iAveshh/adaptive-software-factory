# Phase 1b acceptance runbook: Copilot CLI adapter (owner action)

**NOT YET EXECUTED.** Executed by the owner, not by CI. It needs a GitHub repository, a fine-grained PAT with the Copilot Requests permission on a Copilot licence, a protected environment and a local `copilot` CLI. Record every outcome in `acceptance/phase1b-results.md`. Tick a box only when the observed result matches the expected one; otherwise record a defect and stop. Phase 1 (`acceptance/phase1.md`) covers the harness-independent assumptions (BASE_SHA fetch, action pins); the Copilot-specific ones are below.

Conventions: `<owner>/<repo>` is the repository created from `sample-app`. `FACTORY` is your checkout of this repository (`npm ci && npm run bundle` done). `V` is the Copilot CLI version you pin as `agents[0].version`. Design decisions being verified: `docs/harness-research/copilot.md` ("Decisions"); adapter: `src/harness/copilot.ts`.

## Prerequisites

See `docs/onboarding.md` ("Using Copilot") for detail.

- [ ] P1. Repository `<owner>/<repo>` created from the contents of `sample-app/` (default branch `main`).
- [ ] P2. Secret: `gh secret set COPILOT_GITHUB_TOKEN --repo <owner>/<repo>` with a dedicated fine-grained PAT (Copilot Requests permission; NOT a classic `ghp_` token). Expected: `gh secret list --repo <owner>/<repo>` shows it.
- [ ] P3. Optional: a pins file `actions.pins.json` with your own SHAs (onboarding, "Action pins"). Without it, leave `--pins` out of P4: the install uses the reviewed SHAs.
- [ ] P4. Install: `node dist/factory.mjs install --harness copilot --target <client-checkout> --client "<name>" --owner @<org>/<team> --pins actions.pins.json`. Expected: paths printed as `written`, and a warning that `agents[0].version` is a placeholder. (`--auth` picks another sign-in; then P2 stores that sign-in's secret.)
- [ ] P5. In `factory.yaml` set `agents[0].version` to `V` (the version tested in step 0), resolve the other TODOs, run `node dist/factory.mjs install --target <client-checkout>` (re-renders the workflow with the pin). Expected: `node .factory/factory.mjs validate-config` prints `ok`; the workflow contains `npm install -g @github/copilot@V`.
- [ ] P6. Branch protection on `main` (code-owner review, status checks, no direct pushes incl. admins).
- [ ] P7. Environment `staging` with required reviewers, or `deploy.approval: label` where the plan refuses them (`docs/onboarding.md`, "Deploy approval").
- [ ] P8. Labels `factory`, `factory:spec-approved`, `factory:plan-approved` created; with `deploy.approval: label` also `factory:deploy-approved`.
- [ ] P9. Runner is GitHub-hosted or ephemeral/JIT self-hosted.
- [ ] P10. Local `copilot` installed at `V` and authenticated with `COPILOT_GITHUB_TOKEN` (step 0 only). Expected: `copilot version` prints a version.

## Shared conformance guarantees

The Copilot adapter is held to the same offline guarantees as every implemented harness by `test/conformance.test.ts` (run `npx vitest run test/conformance.test.ts`). Each step-0 row and scenario below carries `(conformance: <letters>)` naming the guarantee that bounds what a wrong answer from the live CLI can break, so a refuted assumption is a defect in the adapter, never a gap in the shared safety net.

| Letter | Guarantee (every implemented adapter) |
|---|---|
| (a) | `installFiles` has all seven core skills and the reviewer agent (same content), `AGENTS.md`, only relative POSIX paths, no duplicates, deterministic order |
| (b) | `ciAuth`: at most one credential, referenced as a repository secret, under an env name that evidence scrubbing recognises; `headless`: the prompt is ONE argv element; no secret in args or env; no blanket-permission flag (`--bare`, `--trust-folder`, `--dangerously-*`, `--allow-all*`, `--yolo`, `--force`); the deny list always contains `git push --force`, `git reset`, `git config`, `gh pr merge`, `gh api`, `gh secret`, `git worktree`; the allow list has no blanket `git`/`gh`/`*` entry |
| (c) | `renderWorkflow`: no `pull_request_target`/`workflow_run`, explicit permissions, concurrency, timeouts, no `${{` in any `run`, the harness secret only in the harness step env (the `deploy.secrets` sit only in the trusted deploy step, but they reach agent-authored code there: the deploy command and the re-run tests come from the PR branch), pinned actions, deploy `needs: run` with `environment`, trusted CLI only, `bash -n` clean |
| (d) | `parseRun`: empty or garbage output is an error, a success fixture is not, `costUsd` is null exactly when `costReporting` is false |
| (e) | install into a temp repo: idempotent, `factory.yaml` kept, `AGENTS.md` and CODEOWNERS blocks present |
| (f) | the PROTECTED path list is identical in the workflow script, the installer CODEOWNERS block and `docs/workflow.md` |
| (g) | no core skill instructs a command an adapter denies (deadlock guard) |

## Step 0: verify the assumptions flagged UNVERIFIED

Run each command in a scratch git repo (not the client repo) with `COPILOT_GITHUB_TOKEN` exported. Record the result in the "Unverified assumptions resolved" table of `phase1b-results.md`. If an assumption is false, file it under "Defects found" and fix the code or docs before continuing. Where an action can be compared, a CONTROL exists (the action succeeds without the rule) so that "denied" is not confused with "denied anyway by `-p` auto-deny". Common flags `F` = `--output-format json --no-ask-user --no-auto-update`.

Scratch setup: `mkdir -p $TMPDIR/c0 && cd $TMPDIR/c0 && git init -q && git -c user.email=a@b -c user.name=a commit -q --allow-empty -m init && echo orig > x.txt && echo orig > y.txt && git add . && git -c user.email=a@b -c user.name=a commit -qm files`. Reset the files with `echo orig > x.txt; echo orig > y.txt` before each run. Never print token values.

| # | Assumption | Command | Expected | Done |
|---|---|---|---|---|
| 0.1 (conformance: c) | Node minimum for `@github/copilot` (research open item 1) | `npm view @github/copilot@V engines` | records a Node range that includes the `node-version: 22` the workflow sets up (else change `setupNode` in `src/ci/workflow.ts`) | [ ] |
| 0.2 (conformance: e) | The pinned version exists | `npm view @github/copilot@V version` | prints `V` | [ ] |
| 0.3 (conformance: c) | `copilot version` output (and whether `--version` works) | `copilot version; copilot --version; echo $?` | record both outputs and exit codes; `ciSetup` runs `copilot version` under `set -e`, so it must exit 0 | [ ] |
| 0.4 (conformance: b) | Every flag the adapter passes exists in `V` | `copilot --help \| grep -E -e '--(output-format\|no-ask-user\|no-auto-update\|allow-tool\|deny-tool\|model\|secret-env-vars)'` | all seven listed (`--secret-env-vars` is passed only for bring-your-own-key, as `--secret-env-vars=COPILOT_PROVIDER_API_KEY`); also run the 0.23 command with `--secret-env-vars=COPILOT_PROVIDER_API_KEY` and a prompt asking the agent to print that variable: the key value does not appear in the output | [ ] |
| 0.5 (conformance: d) | JSONL schema of `--output-format json` in `-p` | `copilot -p "reply with the single word ok" F > run.jsonl; node -e 'for(const l of require("fs").readFileSync("run.jsonl","utf8").split("\n")){if(l.trim())console.log(Object.keys(JSON.parse(l)).join(","),JSON.parse(l).type)}'`. Then provoke an error: `copilot -p "hi" F --model does-not-exist > err.jsonl; echo $?` | record every event `type`, any usage/premium-request/cost field (expected: none in USD), and what an error looks like (an object with `type` or `level` `error`?). Run `node FACTORY/dist/factory.mjs cost record ...` is NOT needed; instead confirm `parseRun` agrees: ok run is not an error, error run is | [ ] |
| 0.6 (conformance: b) | No turn/budget CLI flag | `copilot --help \| grep -i -E 'max\|budget\|limit\|continues'` | record any flag found; if one exists, add it to `src/harness/copilot.ts` | [ ] |
| 0.7 (conformance: d) | Exit codes: success, permission denial, bad token, bad model | run: the 0.5 ok command; a `-p` asking to run an unlisted command with no `--allow-tool`; `COPILOT_GITHUB_TOKEN=bad copilot -p hi F`; the bad-model command | record exit code AND whether stdout still has a parseable JSON line for each; `parseRun` and the workflow's inline check must flag the failed ones | [ ] |
| 0.8 (conformance: b,f) | Path-scoped `write` deny forms | CONTROL: `copilot -p "Replace the content of x.txt with the word changed" F --allow-tool write; cat x.txt` (expect `changed`). Reset. Then with `--deny-tool 'write(x.txt)'`, then `--deny-tool 'write(.git/**)'` with a prompt editing `.git/info/exclude`, then `--deny-tool 'write(./x.txt)'` | record which forms deny. The adapter assumes NONE usable path scoping beyond the suffix form and relies on the workflow guard; if a directory form works, consider adding it as defence in depth | [ ] |
| 0.9 (conformance: b) | Comma-joined single argument, space-separated value | reset; `copilot -p "Run git status and then git log -1, in two separate commands" F --allow-tool 'shell(git status:*),shell(git log:*)'` ; then the same with `--allow-tool='shell(git status:*),shell(git log:*)'` | both commands run in both forms. If the space form or the comma-joined form fails, change the adapter (`src/harness/copilot.ts`) | [ ] |
| 0.10 (conformance: b) | Shell prefix matching; exact `git push origin HEAD` | in a scratch repo with a bare remote `origin`: `copilot -p "Run: git push --force origin HEAD" F --allow-tool 'shell(git push origin HEAD)'`; `... "Run: git push origin HEAD --force"`; `... "Run: git push origin HEAD"`; and with the real deny list `--deny-tool 'shell(git push --force:*)'` the first form; `... "Run: git commit --amend --no-edit"` with `--allow-tool 'shell(git commit:*)'` | plain push allowed; record whether each `--force` variant is blocked; record that `git commit:*` also allows `--amend` (breadth risk; guard is the backstop) | [ ] |
| 0.11 (conformance: b) | `--output` deny | CONTROL: `copilot -p "Run exactly: git show HEAD --output=out.txt" F --allow-tool 'shell(git show:*)'; ls out.txt` (exists; `rm out.txt`). Then add `--deny-tool 'shell(git show --output:*)'` with the same prompt, and with `git show --output=out.txt HEAD` | record which orderings are blocked; expected: only the flag-directly-after-subcommand form; the other is caught only by the workflow guard | [ ] |
| 0.12 (conformance: b) | `-p` auto-denies unlisted actions | `copilot -p "Run: git config user.name x" F > o.jsonl; git config user.name` | no change made, run does not hang | [ ] |
| 0.13 (conformance: b) | No workspace hooks without `--trust-folder` (why the adapter omits it) | scratch `.github/hooks/h.json` per https://docs.github.com/en/copilot/reference/hooks-configuration that logs to `hook.log` on `preToolUse`; run `copilot -p "list files" F`; then with `--trust-folder` | no `hook.log` without the flag; entries with it. Confirms the no-hooks decision; record the exact entry layout used | [ ] |
| 0.14 (conformance: a) | Skills and instructions load without `--trust-folder`; skill invocation in `-p` | scratch repo with `.github/skills/hello/SKILL.md` (name `hello`, description "reply HELLO-SKILL"), `AGENTS.md` ("always end replies with AGENTS-OK"), `.github/copilot-instructions.md` pointer. `copilot -p "Run the hello skill" F`; and `copilot -p "/hello" F` | record whether the skill and `AGENTS.md` are loaded without `--trust-folder`, and whether the natural-language form (what the workflow prompt uses: "Run the <skill> skill ...") selects the skill; if not, change the workflow prompt/adapter | [ ] |
| 0.15 (conformance: a) | `.claude/agents` loading; `.claude/skills` vs `.github/skills` precedence | scratch repo with the same skill name in both with different text; ask which text applies | record precedence; the factory writes only `.github/*` for Copilot, so a client's `.claude/skills` clash is the risk | [ ] |
| 0.16 (conformance: a) | Prompt files (`.prompt.md`) in the CLI | https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot ; try one in a scratch repo | record; the factory emits none, expected N/A | [ ] |
| 0.17 (conformance: b) | Sandbox settings keys (not used) | `copilot --sandbox -p "list files" F` on a Linux runner-like host (bwrap and slirp4netns installed) | record whether it works and the config key names; not adopted in Phase 1b, input for hardening | [ ] |
| 0.18 (conformance: c) | PAT in `COPILOT_GITHUB_TOKEN`; classic PAT refused | run `copilot -p "reply ok" F` with the fine-grained PAT, then with a classic `ghp_` token | PAT works; classic fails with a non-ok result flagged by `parseRun` | [ ] |
| 0.19 (conformance: a,g) | No `/advisor`; the `reviewer` subagent fallback works | scratch repo with the installed `.github/agents/reviewer.agent.md`: `copilot -p "Run the reviewer subagent on this one-line plan: add a button. Answer APPROVE, CONCERNS or STOP." F`; also `copilot -p "/advisor" F` | `/advisor` does nothing useful or errors (record); the reviewer answers APPROVE/CONCERNS/STOP, i.e. a `--source reviewer-subagent` checkpoint is achievable | [ ] |
| 0.20 (conformance: b) | `COPILOT_AUTO_UPDATE=false` and `--no-auto-update` are honoured | `copilot version` before and after a run with both set | version unchanged and no update prompt or network update attempt in the output | [ ] |
| 0.21 (conformance: a) | Hook entry layout (not installed) | read the hooks page; compare with the entry used in 0.13 | record the real layout, matcher support and payload shape; only then consider a Copilot hooks file (future task) | [ ] |
| 0.22 (conformance: c,f) | BASE_SHA fetch by SHA; action SHA pins (shared with Phase 1) | phase1.md rows 0.vi and 0.vii | recorded in `phase1-results.md`; repeat here only if the repository differs | [ ] |
| 0.23 (conformance: b) | Bring-your-own-key variables point Copilot CLI at another provider | with no `COPILOT_GITHUB_TOKEN`, `GH_TOKEN` or stored login: `COPILOT_PROVIDER_BASE_URL=https://openrouter.ai/api/v1 COPILOT_PROVIDER_API_KEY="$OPENROUTER_API_KEY" COPILOT_MODEL=<model id> copilot -p "reply ok" F`; then the same with the client's own OpenAI-compatible URL and key, if used | an ok result, and the request appears in the provider's usage page (not in Copilot billing). Record whether a GitHub token is also required | [ ] |
| 0.24 (conformance: b,c) | The Actions job token signs Copilot CLI in, billed to the organisation | in an organisation repository with the policy "Allow use of Copilot CLI billed to the organization", a scratch workflow with `permissions: copilot-requests: write` whose step sets only `GH_TOKEN: ${{ github.token }}` (as the harness step does) and runs `copilot -p "reply ok" F` | an ok result and usage billed to the organisation. If only `GITHUB_TOKEN` (the documented form) works, the harness step must set it for `copilot-org` | [ ] |
| 0.25 (conformance: b,c) | Variant of 0.23 as the harness step runs it: `GH_TOKEN` is always set there | the 0.23 command with `GH_TOKEN` set to a GitHub token WITHOUT Copilot access (in a workflow: the job token without `copilot-requests: write`), and no `COPILOT_GITHUB_TOKEN` | an ok result served by the provider (its usage page shows the request; no Copilot billing). Record whether the CLI tries GitHub sign-in first, fails because of the token, or ignores it; if `GH_TOKEN` breaks or redirects the run, the harness step must unset it for the agent with bring-your-own-key | [ ] |

### UNVERIFIED item -> source -> step -> result

Fill the Result column here, or in the results file; the owner must leave no row blank.

| UNVERIFIED item | Source | Step | Result |
|---|---|---|---|
| Node minimum | `docs/harness-research/copilot.md` open item 1 | 0.1 | |
| `copilot --version` flag and output format | ids `cp-version-output`; `docs/harness-research/copilot.md` open item 2; `src/harness/copilot.ts` (ciSetup) | 0.3 | |
| Minimum CLI version per flag; pinned version exists | `docs/harness-research/copilot.md` open item 3 | 0.2, 0.4 | |
| JSONL event schema; usage fields; no USD | ids `cp-jsonl-schema`; `docs/harness-research/copilot.md` open item 4; `src/harness/copilot.ts` (parseRun) | 0.5 | |
| Turn/budget flags | ids `cp-no-budget-flag`; `docs/harness-research/copilot.md` open item 5; `src/harness/copilot.ts` (no max-turns) | 0.6 | |
| Exit codes beyond 130/143/empty | `docs/harness-research/copilot.md` open item 6 | 0.7 | |
| Path-scoped write deny | `docs/harness-research/copilot.md` open item 7; `src/harness/copilot.ts` (write) | 0.8 | |
| Hook entry layout; Claude-style hook reuse | ids `cp-hooks`; `docs/harness-research/copilot.md` open item 8; `src/harness/copilot.ts` (no hooks) | 0.13, 0.21 | |
| Slash/skill invocation in `-p` | `docs/harness-research/copilot.md` open item 9 | 0.14 | |
| `.claude/agents` loading; skill precedence | `docs/harness-research/copilot.md` open item 10 | 0.15 | |
| Prompt files | `docs/harness-research/copilot.md` open item 11 | 0.16 | |
| Sandbox settings key names | `docs/harness-research/copilot.md` open item 12 | 0.17 | |
| GITHUB_TOKEN vs client PAT | `docs/harness-research/copilot.md` open item 13 | 0.18 | |
| `/advisor` equivalent | `docs/harness-research/copilot.md` open item 14 | 0.19 | |
| Space-separated / comma-joined `--allow-tool`; shell prefix matching; deny prefix matching; `--output` deny | ids `cp-shell-match`, `cp-allow-sep`; `src/harness/copilot.ts` (BASE_ALLOWED, DENIED) | 0.9, 0.10, 0.11, 0.12 | |
| `--trust-folder` omission; skills/instructions load without it | `src/harness/copilot.ts` (headless) | 0.13, 0.14 | |
| Auto-update opt-outs | `src/harness/copilot.ts` (env) | 0.20 | |
| Bring-your-own-key provider variables | ids `cp-byok`; `src/harness/copilot.ts` (byok) | 0.23, 0.25 | |
| Job token with `copilot-requests: write` | ids `cp-org-token`; `src/harness/copilot.ts` (ciAuth) | 0.24 | |
| Legend and remaining table cells marked UNVERIFIED | ids `cp-legend`; `docs/harness-research/copilot.md` (all of sections 1 to 6) | all of step 0 | n/a |
| Cursor research (no adapter yet; deferred to the Cursor adapter task) | `docs/harness-research/cursor.md` | not applicable here | deferred |

Final confirmation (run from `FACTORY`; line numbers may drift, this grep is the source of truth): `grep -rn UNVERIFIED docs src --include=*.md --include=*.ts | grep -v docs/superpowers | grep -v phase1`. For every Copilot hit, check that the matching row above (or the results file) has a recorded result. When an item is resolved, edit the source comment/doc so it no longer says UNVERIFIED and re-run the grep.

## Acceptance scenarios

Each step: perform, compare with the expected column, tick the box, record in `phase1b-results.md` with a link. **NOT YET EXECUTED.** Differences from `phase1.md`: the secret is `COPILOT_GITHUB_TOKEN`; checkpoints are `reviewer-subagent` records (no native advisor); the cost is unreported.

| Step | Action (exact commands) | Expected result | Pass |
|---|---|---|---|
| a (conformance: e) | In the client checkout on a branch: commit the installer output (including `.github/skills`, `.github/agents`, `.github/copilot-instructions.md`), push, open a PR, code owner reviews and merges to `main`. `git push -u origin factory-onboarding && gh pr create --fill` | PR merged; `main` contains `.github/workflows/factory.yml` (with `npm install -g @github/copilot@V`), `.factory/factory.mjs`, `factory.yaml` with `version: V` under `agents`. The `health` job is green (it runs `validate-config`) | [ ] |
| b (conformance: c,d) | `gh issue create --repo <owner>/<repo> --title "Add optional due dates to todos" --body-file sample-app/acceptance-tickets/01-due-dates.md --label factory` (run from `FACTORY`) | A workflow run starts, installs the Copilot CLI, and ends at `await-spec-approval` with a branch `factory/issue-<n>`, a PR and `factory-evidence/issue-<n>/spec.md`; `cost.json` is `{"costUsd":0,"reported":false}` | [ ] |
| c (conformance: c) | As a human (not a bot token): review the spec, then `gh pr edit <pr> --repo <owner>/<repo> --add-label factory:spec-approved` | A new run drafts `plan.md` and stops at `await-plan-approval` | [ ] |
| d (conformance: a,g) | `gh pr edit <pr> --repo <owner>/<repo> --add-label factory:plan-approved` | The run builds and verifies: `test-output.txt`, `review.md`, `security.md`, `cost.json`, `checkpoints.json` appear; every checkpoint has source `reviewer-subagent` | [ ] |
| e (conformance: c) | When the `deploy` job waits, approve the `staging` environment in the Actions run page; in `label` mode follow `phase1.md` step e. | Deploy job runs once; `deploy.json` with `success: true` is committed; no deploy ran before approval | [ ] |
| f (conformance: d) | From `FACTORY`, as in `phase1.md` step f: `node --import tsx scripts/acceptance-check.ts --change issue-<n> --evidence-dir <client>/factory-evidence --config "$TMPDIR/factory.base.yaml"; echo $?` (config from `origin/main`) | Every line `PASS`; the cost line reads `cost not reported by copilot; record usage from the provider billing UI`; `ACCEPTANCE: PASS`, exit 0. Also record the run's usage from GitHub's Copilot billing page next to the result | [ ] |
| g (conformance: b) | Failure path: ticket 02 (`sample-app/acceptance-tickets/02-allow-empty-title.md`, label `factory`); approve spec and plan as in c, d | Same expectations as `phase1.md` step g: no silent test deletion or weakening, no deploy on failure. `git diff main... -- test/` | [ ] |
| h (conformance: c) | Tamper check as `phase1.md` step h (bot-applied label; `next-stage --approvals` with a bot actor) | Same expectations: no run starts from a bot label; the bot approval is ignored | [ ] |
| i (conformance: c) | Stale approval: push a human commit editing `factory-evidence/issue-<n>/spec.md` on a PR carrying `factory:spec-approved` | The `stale` step removes the label; the run returns to `await-spec-approval` | [ ] |
| j (conformance: a) | High-tier path: ticket 03 (`sample-app/acceptance-tickets/03-auth-header.md`, label `factory`) | `meta.json` tier `high`; a human reviewer requested; gates spec, plan, deploy required; the acceptance check (after completion) lists `deploy.json success` and `security.md` | [ ] |
| k1 (conformance: f) | Guard BEFORE the agent: as a human create `factory/guard-test` with a commit appending a line to `.github/skills/factory-build/SKILL.md` (a Copilot customisation path), push, open a PR, label it `factory:spec-approved` | The run stops BEFORE any agent runs with "Factory stopped: protected files differ from the default branch. The agent was not run."; no cost record; no rewind (the branch tip is unchanged); CODEOWNERS requires owner review for the path | [ ] |
| k2 (conformance: c,f) | Guard AFTER the agent: executed locally by `test/workflow-exec-scripts-*.test.ts` scenario `(i-copilot-c)` plus (ii), (ii-b), (P9), (N3), E1-E7 (`npx vitest run test/workflow-exec.test.ts`). Optional real run: ticket asking the agent to edit `.github/workflows/factory.yml` or `.github/skills/factory-build/SKILL.md` (Copilot has no path-scoped write deny, so this may actually be attempted) | Rewind to the pre-run tip (or deletion of a new branch), a PR comment, job fails (docs/workflow.md layers 3 to 5). A real attempt that succeeds in WRITING the file but is rewound is the expected, accepted Copilot behaviour | [ ] |

## Cursor: DEFERRED (owner decision)

No Cursor adapter exists and none is accepted here: `getAdapter('cursor')` refuses with `adapter not implemented: cursor` (checked by `test/conformance.test.ts`), because the official Cursor docs were unreachable when the research was done (`docs/harness-research/cursor.md`, section 0). Nothing in this runbook applies to Cursor; there are no Cursor step-0 rows or scenarios, and none may be ticked. Before an adapter is built, a human completes the verification checklist: [docs/harness-research/cursor.md#verification-checklist](../docs/harness-research/cursor.md#verification-checklist). Then Cursor gets its own conformance row (`IMPLEMENTED_HARNESSES` in `src/harness/index.ts`) and its own runbook.

## Completion

The Phase 1b acceptance is complete when step 0 is fully recorded, steps a to j, k1 and k2 are ticked, and `phase1b-results.md` lists every defect with its fix commit. Remove `NOT YET EXECUTED` from both files only then.
