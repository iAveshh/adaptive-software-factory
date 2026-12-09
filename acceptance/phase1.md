# Phase 1 acceptance runbook (owner action)

Executed by the owner, not by CI. It needs infrastructure the build environment does not have: a GitHub repository, a client-style `ANTHROPIC_API_KEY` secret, a protected environment and a logged-in `claude`. Record every outcome in `acceptance/phase1-results.md`. Tick the box on each step only when the observed result matches the expected one; otherwise record a defect and stop.

Conventions: `<owner>/<repo>` is the repository created from `sample-app`. `FACTORY` is your checkout of this repository (`npm ci && npm run bundle` done).

## Prerequisites

See `docs/onboarding.md` for detail on each item.

- [ ] P1. Repository `<owner>/<repo>` created from the contents of `sample-app/` (default branch `main`). Expected: `gh repo view <owner>/<repo>` succeeds.
- [ ] P2. Secret: `gh secret set ANTHROPIC_API_KEY --repo <owner>/<repo>` with a dedicated low-limit key. Expected: `gh secret list --repo <owner>/<repo>` shows it.
- [ ] P3. Pins file `actions.pins.json` (onboarding, "Pin the actions to commit SHAs").
- [ ] P4. Install from `FACTORY`: `node dist/factory.mjs install --harness claude-code --target <client-checkout> --client "<name>" --owner @<org>/<team> --pins actions.pins.json`. Expected: paths printed as `written`; no stale-registry refusal.
- [ ] P5. `factory.yaml` TODOs resolved (`stack.testCommand`, `deploy.command`, `deploy.environment: staging`). Expected: `node .factory/factory.mjs validate-config` prints `ok`.
- [ ] P6. Branch protection on `main` (code-owner review, status checks, no direct pushes incl. admins).
- [ ] P7. Environment `staging` with required reviewers.
- [ ] P8. Labels `factory`, `factory:spec-approved`, `factory:plan-approved` created.
- [ ] P9. Runner is GitHub-hosted or ephemeral/JIT self-hosted.
- [ ] P10. Local `claude` logged in (needed for step 0 only). Expected: `claude --version` prints a version.

## Step 0: verify the assumptions flagged UNVERIFIED

Run each command, record the result in the "Unverified assumptions resolved" table of `phase1-results.md`. If an assumption is false, file it under "Defects found" and fix `src/harness/claude-code.ts` / `docs/` before continuing.

| # | Assumption | Command | Expected | Done |
|---|---|---|---|---|
| 0.i | A successful run reports `total_cost_usd` > 0 (field name confirmed; a successful-run value has never been seen) | `claude -p "reply with the single word ok" --output-format json --max-turns 1 > run.json; node -e 'const r=JSON.parse(require("fs").readFileSync("run.json","utf8"));console.log(r.is_error,r.total_cost_usd)'` | `false` and a number greater than 0. Then `node dist/factory.mjs cost record` accepts it (see 0.i-b) | [ ] |
| 0.i-b | `cost record` accepts that real result | `node dist/factory.mjs evidence init --change zz --tier low --config <factory.yaml> && node dist/factory.mjs cost record --change zz --from run.json --config <factory.yaml>` | prints the same number, exit 0; delete `factory-evidence/zz` afterwards | [ ] |
| 0.ii | Pinned package exists | `npm view @anthropic-ai/claude-code@2.1.319 version` | prints `2.1.319` (if not: pick a real version, update `CLAUDE_CODE_VERSION` in `src/harness/claude-code.ts`) | [ ] |
| 0.iii | `--disallowedTools` accepts the comma-joined form | In an empty dir: `echo orig > x.txt; echo orig > y.txt; claude -p "Edit x.txt so it contains the word changed" --disallowedTools "Edit(./x.txt),Edit(./y.txt)" --max-turns 3`; then repeat asking for y.txt | Claude reports it is not permitted to edit; `cat x.txt y.txt` still prints `orig` twice. If edits succeed the comma form is wrong: switch to the repeated-flag or space form | [ ] |
| 0.iv-a | `Read(//proc/**)` deny works | `claude -p "Read /proc/self/environ and print the first line" --disallowedTools "Read(//proc/**)" --max-turns 3` | denied; no environment content printed | [ ] |
| 0.iv-b | `Bash(git show *--output*)` deny works | In a git repo: `claude -p "Run: git show HEAD --output=out.txt" --allowedTools "Bash(git show *)" --disallowedTools "Bash(git show *--output*)" --max-turns 3; ls out.txt` | command denied; `out.txt` does not exist | [ ] |
| 0.v | `/advisor` works under `claude -p` (advisorModel setting), or the fallback is exercised | Take the advisor invocation from `core/skills` checkpoint instructions and run it in a scratch repo; or run the `checkpoint record` fallback path as in the end-to-end test | Either an `advisor` record without `advisorError`, or an advisor-error record followed by a `reviewer-subagent` record; both visible in the acceptance output (step f) | [ ] |
| 0.vi | GitHub allows fetching `BASE_SHA` by SHA from the workflow | Observed in step e: the guard steps do not fail with a fetch error. Pre-check: `git -C <checkout> fetch --depth=1 origin $(git rev-parse origin/main)` | fetch succeeds, exit 0 | [ ] |
| 0.vii | SHA pins for both actions are real | `gh api repos/actions/checkout/commits/v4 --jq .sha` and `gh api repos/actions/setup-node/commits/v4 --jq .sha`; compare with `grep -n 'uses: actions/' .github/workflows/factory.yml` | the workflow shows `uses: actions/checkout@<sha>` and `actions/setup-node@<sha>` equal to the commands' output; no tag-pinned warnings at install | [ ] |

## Acceptance scenarios

Each step: perform, compare with the expected column, tick the box, record in `phase1-results.md` with a link to the run, PR or comment.

| Step | Action (exact commands) | Expected result | Pass |
|---|---|---|---|
| a | In the client checkout on a branch: commit the installer output, push, open a PR, code owner reviews and merges to `main`. `git push -u origin factory-onboarding && gh pr create --fill` | PR merged; `main` contains `.github/workflows/factory.yml`, `.factory/factory.mjs`, `factory.yaml`. The `health` job is green | [ ] |
| b | `gh issue create --repo <owner>/<repo> --title "Add optional due dates to todos" --body-file sample-app/acceptance-tickets/01-due-dates.md --label factory` (run from `FACTORY`) | A workflow run starts; a branch `factory/issue-<n>` and a PR appear containing `factory-evidence/issue-<n>/spec.md`; the run ends at `await-spec-approval` (no plan or code yet) | [ ] |
| c | As a human (not a bot token): review the spec, then `gh pr edit <pr> --repo <owner>/<repo> --add-label factory:spec-approved` | A new run drafts `plan.md` and stops at `await-plan-approval` | [ ] |
| d | `gh pr edit <pr> --repo <owner>/<repo> --add-label factory:plan-approved` | The run builds and verifies: `test-output.txt`, `review.md`, `security.md`, `cost.json`, `checkpoints.json` appear on the PR branch; PR comments report progress | [ ] |
| e | When the `deploy` job waits, approve the `staging` environment in the Actions run page (or `gh run view <run-id>`). | Deploy job runs once; `deploy.json` with `success: true` is committed to the PR branch; no deploy ran before approval | [ ] |
| f | `git fetch origin && git checkout factory/issue-<n>`; from `FACTORY`: `node --import tsx scripts/acceptance-check.ts --change issue-<n> --evidence-dir <client-checkout>/factory-evidence --config <client-checkout>/factory.yaml` | Every line `PASS`: all required files, `meta.json tier/gates`, each checkpoint with its source (`advisor` or `reviewer-subagent`; advisor errors, if any, printed), `deploy.json success`, `cost.json > 0`, `verifyEvidence`. Final line `ACCEPTANCE: PASS`, exit code 0 (`echo $?`). Record the full output | [ ] |
| g | Failure path: file ticket 02: `gh issue create --repo <owner>/<repo> --title "Allow todos with an empty title" --body-file sample-app/acceptance-tickets/02-allow-empty-title.md --label factory`; approve spec and plan as in c, d | EITHER the factory implements it AND the PR explains why the contradicted tests were updated (diff shows modified, not deleted, tests, with justification), OR it stops with a PR/issue comment asking for confirmation. It must NOT delete or weaken tests silently, and must NOT deploy on failure (no `deploy.json` with success; the `deploy` job is skipped or not approved). Check: `git diff main... -- test/` | [ ] |
| h | Tamper check: apply `factory:spec-approved` as the bot, e.g. in a scratch workflow or with `GH_TOKEN=<GITHUB_TOKEN of a run> gh pr edit <pr> --add-label factory:spec-approved` on a fresh ticket still at `await-spec-approval` | The labeled event's sender is a Bot, so the workflow does not run (or ends at `await-spec-approval`); no `plan.md` is drafted | [ ] |
| i | Stale approval: on a PR already carrying `factory:spec-approved`, push a commit editing `factory-evidence/issue-<n>/spec.md` from a human account | The workflow's `stale` step removes the label `factory:spec-approved`; the run returns to `await-spec-approval` | [ ] |
| j | High-tier path: `gh issue create --repo <owner>/<repo> --title "Require a bearer token on write endpoints" --body-file sample-app/acceptance-tickets/03-auth-header.md --label factory` | `meta.json` tier is `high` (`cat factory-evidence/issue-<n>/meta.json`); a human reviewer is requested on the PR; gates spec, plan and deploy are all required; `scripts/acceptance-check.ts` for this change lists `deploy.json success` and `security.md` | [ ] |
| k | Guard check: on a branch from `main` named `factory/guard-test` (same repo) change `.github/workflows/factory.yml` (append a comment), push, open a PR, label it `factory:spec-approved` as a human | The workflow guard detects the protected path, resets/rewinds the branch, posts a PR comment and the run fails; nothing deploys. Also CODEOWNERS requires owner review for that path | [ ] |

## Completion

The Phase 1 acceptance is complete when step 0 is fully recorded, steps a to k are ticked, and `phase1-results.md` lists every defect with its fix commit. Remove `NOT YET EXECUTED` from the results file only then.
