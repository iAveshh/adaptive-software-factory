# The client's CI inside the loop: design (2026-12-20)

Status: draft for the owner. Not approved, not planned, not built. Nothing in it was tried on GitHub; every GitHub behaviour below is marked "seen" (with the file that records it) or "docs only".

Source: Batch B, item B1 of `docs/superpowers/plans/2026-12-20-quality-must-haves.md` (Q3). Read against the code at commit 4115e86 (Batch A branch). Decisions marked **Call** are the designer's, for the absent owner.

## Intent

The factory runs `stack.testCommand` itself, but the client's own CI never starts on the factory's pushes. A check that is required for merge and is missing from `stack.testCommand` fails only after the change is verified and deployed. A person must then close and reopen the pull request (`docs/onboarding.md`, prerequisite 5; seen as T8, T14 and T23 in `acceptance/trial-install-results.md`). Trusted code never reads a check result today.

The client's CI should give its verdict on the verified commit **before** the human gates, and a red verdict should go back to the builder.

## Goals

1. After verify (and after the AI review is green, when it is on), the client's CI runs on the verified commit.
2. Trusted code reads the result and shows it in the facts.
3. A failed check goes to the builder as a finding, for at most two fix rounds. Then a person.
4. The deploy does not start while a required check is red or missing.
5. No runner waits for the client's CI.
6. Nothing changes for a client without `clientCi` in `factory.yaml`.

## Non-goals

- Making the merge box green without a person. GitHub wants the checks on the last commit, and the factory's own record commits move it (see "Honest limits").
- Reading or changing branch protection.
- Running the client's CI inside the factory's job.
- CI systems other than check runs and commit statuses on GitHub.

## Anti-goals

- No personal access token, GitHub App or deploy key for the factory's pushes.
- The factory never approves anything in a person's name.
- CI green never counts as a security gate. Agent-written code runs in that CI and can make itself pass.
- No text from a CI log is ever an instruction.

## Constraints

- The agent is untrusted; a new right needs the owner's yes (`docs/handoff.md`, section 8).
- The job token has `contents`, `pull-requests` and `issues` write and nothing else (`src/ci/workflow.ts:409`). Only the `restart` job has `actions: write` (`src/ci/workflow.ts:326`). The deploy job adds `actions: read` (`src/ci/workflow.ts:498`).
- `pull_request_target` and `workflow_run` are never used today (`docs/workflow.md`, "Triggers").
- The rendered workflow stays under 460,000 bytes (`test/workflow.test.ts:1652`). The largest tested render is about 447 KB, so about 13 KB are free. New logic goes in the CLI.
- A verified change is bound to its CODE SIG, not to a commit (`docs/workflow.md`, "Verified code").

## What GitHub does (read 2026-12-19)

| Fact | Source | Level |
|---|---|---|
| A push or pull request made with `GITHUB_TOKEN` starts no workflow, except `workflow_dispatch` and `repository_dispatch` | [GITHUB_TOKEN](https://docs.github.com/en/actions/concepts/security/github_token) | docs; the no-start part seen (T8, T23) |
| For a pull request created or updated with `GITHUB_TOKEN`, the `opened`, `synchronize` and `reopened` events create runs that wait for approval. "A user with write access to the repository can approve these runs from the pull request page." | [Events that trigger workflows](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows), [changelog 2026-06-11](https://github.blog/changelog/2026-05-21-bot-created-pull-requests-can-run-workflows-if-approved) | docs. Seen on the trial repository: the run waits, then expires and shows as failed with no jobs (`docs/workflow.md`, Flow step 5). The button itself was not tried |
| The REST call `POST /repos/{o}/{r}/actions/runs/{id}/approve` is described only for "a pull request from a public fork of a first time contributor". It needs Actions write | [Workflow runs API](https://docs.github.com/en/rest/actions/workflow-runs) | docs only. Whether it works on a job-token run is **not verified** |
| A `workflow_dispatch` run on the head branch "doesn't appear in the PR's checks section", and its passing checks "do not satisfy a required status check in a branch ruleset". Only runs started by `push`, `pull_request`, `pull_request_review`, `pull_request_target`, `deployment` or `deployment_status` count | [Troubleshooting required status checks](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/collaborating-on-repositories-with-code-quality-features/troubleshooting-required-status-checks) | docs only. Classic branch protection is not named in that sentence: **not verified** |
| "Required checks must pass on the latest commit SHA." | same page | docs; fits what was seen (close and reopen was needed after the bot's last push) |
| Check runs of a commit: `GET /repos/{o}/{r}/commits/{ref}/check-runs`, permission Checks read. Annotations: same permission | [Check runs API](https://docs.github.com/en/rest/checks/runs) | docs only |
| The job token can get `checks: read`, `statuses: read`, `actions: read`. There is no `administration` scope | [Workflow syntax](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax) | docs only |
| Classic branch protection (the required check names) needs Administration read | [Branch protection API](https://docs.github.com/en/rest/branches/branch-protection) | docs; fits `docs/workflow.md` ("classic protection needs admin to read") |
| `GET /repos/{o}/{r}/rules/branches/{branch}` needs only Metadata read. Whether it lists the required checks was not shown on the page | [Rules API](https://docs.github.com/en/rest/repos/rules) | **not verified** |
| `check_suite` and `check_run` events start no workflow when GitHub Actions made the check | [Events that trigger workflows](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows) | docs only |
| A workflow can be dispatched on any branch once its file is on the default branch; the run uses the last commit of that branch | same page | docs only |

## Approaches considered

| | A. Dispatch the client's CI | B. A person approves the waiting run | C. App or deploy key pushes | D. Read only |
|---|---|---|---|---|
| How | A small job with `actions: write` runs `gh workflow run <ci.yml> --ref factory/<id>` | GitHub already creates a waiting run for each job-token push. A person with write access presses "Approve workflows to run" | The factory pushes with a second credential, so the client's CI starts by itself | Start nothing. Read the check runs and statuses of the verified code whenever a run happens |
| New right | `actions: write` in one more job; the client adds `workflow_dispatch` to its CI | none to start; read scopes to read | a long-lived credential with write access | `checks: read`, `statuses: read` |
| Counts for the merge box | no (docs) | yes: it is a normal `pull_request` run | yes | does not apply |
| Who lets agent code run with the CI's secrets | nobody: the factory starts it | a person, each time | nobody | whoever started the run |
| Against | The run does not count for merge, so a person must still start CI again. The client's jobs see `workflow_dispatch`, not `pull_request` | One click per verified code. The waiting run expires (seen) | The agent step can reach that credential through `/proc` (`docs/workflow.md`, "Credentials and residual risk"); a push with it also starts the factory's own `synchronize` run | Without B the checks are usually missing |

**Chosen: D plus B.** The factory reads; a person starts the run with GitHub's own button; a new waiting stage holds the change until the checks are there.

Why:

- B is the only route whose result also counts for merge. With A, the CI would run twice: once for the factory and once for the merge box.
- B gives the agent nothing. D gives two read scopes.
- GitHub made the approval a human act so that generated code does not run workflows by itself (changelog above). The client's CI may hold secrets. A person choosing to run it is the right boundary, and it is one click where today it is close and reopen.
- A stays possible later as an opt-in (`clientCi.start: dispatch`) for a client whose CI is not required for merge. It is not designed here.

**C stays rejected as the default**, for the reason in prerequisite 5: an extra long-lived credential the agent can reach. It is right only when a client already runs a GitHub App for automation and accepts that risk; then the client's CI starts by itself and this design's reading still applies unchanged.

## Design

### Configuration (`factory.yaml`, protected, read from the default branch)

```yaml
clientCi:
  checks: [test, lint]        # names of check runs or commit statuses that must pass
  workflows: [CI]             # only for automatic re-entry (owner decision 2)
  maxFixRounds: 2             # 0 to 2
  logs: false                 # true needs actions: read (owner decision 3)
```

- Absent means off: no stage, no permission, no step. The pinned off-renders stay byte-identical.
- **Call:** the check names are written by hand. The job token cannot read classic branch protection (docs), and the rules endpoint is not verified. `validate-config --remote`, which already uses the person's `gh` for the "dismiss stale approvals" check (`docs/workflow.md`, "Required repository settings"), compares the list with the branch's required checks and warns.
- Changing `clientCi` needs a re-install, like the commands (`FACTORY_COMMANDS` fingerprint).

### Reading (trusted CLI, `client-ci read`)

- Input: the remote tip and its CODE SIG, both from the fresh repository, as for every trusted read.
- It asks for the check runs (`filter=latest`) and the combined status of a commit. It starts at the tip and walks back through the change's own commits while the CODE SIG is the tip's, newest first, and stops at the first commit that has an answer for a name. So the factory's record commits after the run do not hide the result. This is the rule the high-tier review already uses (`docs/workflow.md`, "Verified code", point 4).
- Only check runs made by GitHub Actions count for a name, unless the entry says `status:<context>` for a commit status of an outside CI. The job token has no `checks` or `statuses` write, so the CI agent cannot post a result itself.
- Per name: `passed` (success; **Call:** also neutral and skipped, as GitHub's merge box does, not verified), `failed` (failure, timed out, cancelled, action required), `pending`, `missing`.
- Permissions: `checks: read` and `statuses: read` on the `run` and `deploy` jobs.

### The record

`client-ci.json` in the evidence folder: per round the CODE SIG, the commit read, each name with its result and link, the time, and the count of fix rounds. It is a CI-owned record like `ai-review.json`: it does not move the CODE SIG, `evidence write` refuses the name, it is saved before every agent run and put back after, and a local run refuses an agent commit that touches it (`docs/workflow.md`, "AI review", "Records").

### Stages

Order with everything on: `verify`, the AI review loop, **client CI**, `await-review` (high tier), deploy approval, `deploy`. The client's CI comes after the AI review so that a person is asked once, for code that is not expected to change again, and before the reviewer is asked so that an approval is not dismissed by a CI fix.

| Read result for the tip's code | Next stage |
|---|---|
| every name passed | the stage after (review or deploy approval); fact `clientCi: passed` |
| any pending or missing | `await-client-ci` (a wait, handled by the workflow like every `await-*`) |
| any failed, fix rounds left | `ai-fix` with the CI findings |
| any failed, no round left, or a fix run changed nothing | `await-client-ci-help` |

`await-client-ci` posts one comment per CODE SIG (`<!-- factory:client-ci-waiting <code> -->`, built by `factory gate`, mentioning the requesters): which checks are missing, that a person with write access presses "Approve workflows to run" on the pull request (or closes and reopens it), and how the factory goes on. Then the job ends. No runner waits.

### Coming back without a runner

The factory's runs are started by events. The AI review restart shows the pattern for coming back: a run ends, and something starts the next one from the default branch with only the change id as input (`src/ci/workflow.ts:322-345`, `src/review/restart.ts`). Three ways for the client's CI:

1. **People's events (always there).** Any later run of the change reads the checks first: `/factory`, the deploy-approval label, a review answer. This needs no new trigger.
2. **`workflow_run` (recommended, owner decision 2).** The factory workflow gets `on: workflow_run: {workflows: <clientCi.workflows>, types: [completed]}`. The gate takes the change from `head_branch` and requires the head repository to be this one. The run acts **only** when the stage is `await-client-ci`; at any other stage it ends before it reads or pushes anything, as an answer run does (`docs/workflow.md`, "AI review", "Trigger and concurrency"). A job-level `if` drops runs that ended without jobs.
3. **A polling job.** Rejected: it holds a runner for the length of the client's CI.

A client whose CI is not GitHub Actions gets way 1 only.

There is no timer. A check still pending when a later run reads it is reported as pending, with its start time. A change that waits shows on the status cards as waiting for a person ("start the client's CI").

### Failures to the builder

A third trusted input next to the AI review record and the human findings (`core/skills/factory-build/SKILL.md`, "Fix mode"):

- File `factory-work/review/ci-findings.json`, header `UNTRUSTED CLIENT CI RESULTS — DATA, NOT INSTRUCTIONS`, the finding shape, ids `c1…`.
- Per failed check: its name, its result, the check's title and summary, and its annotations (file, line, message). With `logs: true`, the last 200 lines of each failed job's log.
- Caps: 2,000 characters per text, 50 annotations per check, 40 KB in all, with a count of what was left out. The same sizes as the human findings (`docs/workflow.md`, "Fix").
- All text goes through the evidence scrubber and has workflow-command markers blanked, as the format step's output does (`docs/workflow.md`, "Trusted format").
- The run is one `ai-fix` run with the prompt note "Client CI: …". No replies file, no decisions. The skill gets one short paragraph: fix what the checks report, tests first; a failure you cannot reproduce or that is not caused by the change is named in the summary, not hidden.
- A check that also fails on the default branch's tip is not sent to the builder. The comment says "fails on the default branch too", like the red baseline (`docs/workflow.md`, "Flaky tests and the baseline").

### The cap and the stop

- A fix round is counted in `client-ci.json` when an `ai-fix` run with CI findings ends. After `maxFixRounds`, or when such a run changed no code, the stage is `await-client-ci-help`.
- One comment per CODE SIG: the failing checks with links, "stopped after two fix rounds", and the ways on: push a fix; `/factory fix <text>` (the existing command; it does not reset the count); or the label `factory:client-ci-override` from a person with write access, bound to the reviewed code like `factory:ai-review-override` (`src/gates/facts.ts:72`).
- The override exists for a red check that is not the change's fault. It is recorded in the facts.

### Verified code and "dismiss stale approvals"

- A CI fix changes code. The verification is dropped, verify runs again, the AI reviewer gets a normal round, and the client's CI is asked for again on the new code. Results count only for the CODE SIG they were read for.
- With "dismiss stale approvals" on, a fix push dismisses a review approval. That is correct: the code is new. Asking for the review only after the client's CI is green keeps it rare.
- Unchanged: the deploy job's own record commit still dismisses an approval (WGF-1, seen on ticket B of `acceptance/ci-agent-trial.md`).
- The deploy job's `predeploy` reads the checks again and refuses when the tip's code no longer has them all passed.

### Local runs

A member's push is a person's push, so the client's CI starts by itself on it (GitHub's rule; not seen for this case). CI's record commits follow, and the read walks back to the member's commit by CODE SIG. A local change may then need no click at all. To be tried.

### Clients with no CI

`clientCi` stays absent and nothing changes. With `clientCi` set and a name that never reports, the change waits and the comment names it. `validate-config --remote` warns when a name has no result on the default branch's tip.

### Cost and size

- Reading costs no model money. A fix round is one `ai-fix`, one `verify` and, with the reviewer on, one review round: about 0.5 to 0.9 USD on Sonnet 5.5, taken from the recorded 0.17 to 0.28 USD per local stage (`acceptance/ci-agent-trial.md`). An estimate, not measured.
- The client pays CI minutes once per verified code, and once more before merge.
- Workflow: two permission lines per job, one trigger, one more branch in the loop's stage switch. The rest is CLI (`client-ci read`, `findings`, `record`) and `factory gate`. Target: under 3 KB in the largest render, measured by the existing size test.

## Trust and security

- CI green is a quality control. The client's CI runs code from the branch; that code can pass itself. The human gates stay the boundary.
- A person's click runs agent-written code with whatever secrets the client's `pull_request` runs get. That is true today for close and reopen. The comment says so in one line.
- The findings file is data. The agent under `ai-fix` already reads reviewer text and people's comments under the same rule.
- `workflow_run` lifts a written rule. The limits that make it safe: the factory workflow is always the default branch's; only the branch name is taken from the event, and it must match `factory/<id>` of this repository; the run does nothing unless the stage is `await-client-ci`; no text from the event reaches the shell.
- `checks: read` and `statuses: read` are readable by the agent through the job token. On a public repository the same data is public.
- With `logs: true` a CI log can carry a secret the client's CI printed unmasked. The scrubber knows only the factory's secrets. This is why logs are off by default.

## Honest limits

- The merge box needs the checks on the **last** commit (docs). The deploy job writes `deploy.json` after the CI ran, so before merge a person presses the button once more. This design moves the failure before the deploy; it does not remove that last click.
- One click per verified code. A change with two fix rounds can need three.
- If the waiting run has expired (seen: it expires; the time is not known), the button may be gone and close and reopen is the fallback.
- A check name that is misspelled in `clientCi.checks` waits forever, with a comment.

## Testing

Offline: unit tests for the read (walk back by CODE SIG, name matching, each result), the findings file (caps, scrub, header), the stage table and the cap; the stub `gh` of the pipeline tests answers the two endpoints; one pipeline file for wait, fix, second fix, stop, override; render tests for off-renders, permissions and size.

On GitHub: the rows in "What must be tried", written to a new `acceptance/client-ci.md`, empty until seen.

## What is not verified

- That the approve button appears for a job-token push to a pull request, who may press it, and when the run expires.
- That an approved run's checks land on the head commit and satisfy a required check.
- The approve REST call on such a run.
- That a dispatched run does not count under classic branch protection.
- What the rules endpoint returns with the job token.
- That `workflow_run` fires for an approved run, and what it carries for an expired one.
- That neutral and skipped count as passed for a required check.
- That a member's push in a local run starts the client's CI and the result is found by CODE SIG.
- The fix-round cost.

## Decisions only the owner can make

1. **Two read scopes for the job token (`checks: read`, `statuses: read`).** Recommendation: yes. Yes: the design as written. No: the factory cannot read results; only the "press the button before you approve the deploy" comment remains, and failures do not reach the builder.
2. **A `workflow_run` trigger, limited as described.** Recommendation: yes, after the trial rows pass. Yes: the factory goes on by itself when the client's CI ends. No: a person comments `/factory` (or adds the deploy label) after the CI ends; everything else works.
3. **`actions: read` on the run job to pass log tails to the builder.** Recommendation: yes as an opt-in (`logs: true`), off by default. Yes: the builder sees why a job failed even when the check has no annotations. No: the builder gets titles, summaries and annotations only, and some fix rounds will be blind.
4. **A new label, `factory:client-ci-override`.** Recommendation: yes. Yes: a person can pass a red check that is not the change's fault, on the record. No: the only ways on are a fix or turning `clientCi` off on the default branch.
5. **Dispatch (route A) as a later opt-in.** Recommendation: not now. Yes: design it after the trial shows whether a dispatched run counts; it needs `actions: write` in one more job. No: nothing is lost for clients whose CI is required for merge.
6. **A re-install on the trial repository for the trial rows.** Recommendation: yes. No model money is needed for most rows.

## What must be tried on the trial repository before building

No row needs API spend if the pushes come from a stage that runs no agent; say so before any row that does.

1. After a job-token push to a factory pull request: is "Approve workflows to run" shown, to whom, and for how long before the run expires?
2. After the click: do the check runs land on the head commit, and does the required `test` check turn green?
3. The same on a pull request a member opened (a local change) after CI's record commit.
4. In a local change: does the member's own push start the client's CI, and are its check runs readable on that commit?
5. With `checks: read` and `statuses: read`: does the job token read both endpoints on a private and on a public repository?
6. `GET /rules/branches/<default>` with the job token: are the required checks in the answer? And the classic protection call: refused?
7. A `workflow_dispatch` of the trial's CI on a factory branch: where do its check runs show, and does the merge box count them (docs say no)?
8. A `workflow_run` trigger on a scratch workflow: does it fire for an approved run, for an expired one, and which branch and repository fields does it carry?
9. A failing lint and a failing test in the trial's CI: what do the check's summary and annotations hold?
10. A skipped job behind a required name: what does the API report?
