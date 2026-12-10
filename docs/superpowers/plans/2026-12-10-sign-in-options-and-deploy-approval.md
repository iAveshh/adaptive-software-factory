# Sign-in options and deploy approval (step 1 of 4) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A user can run the factory's CI with an Anthropic key, an OpenRouter key, a Claude licence or a Copilot licence, and every deploy needs a person's approval on any GitHub plan.

**Architecture:** `factory.yaml` gains an `agents` list (harness plus sign-in); each adapter turns an entry into the harness step's env and job permissions. `deploy.approval` is either `environment` (GitHub's gate, now checked to exist) or `label` (a factory gate in the existing stage machine).

**Tech Stack:** TypeScript ESM (NodeNext), zod, vitest, bash inside the rendered GitHub Actions workflow, esbuild bundle. `export PATH=$HOME/.local/node/bin:$PATH` before any npm command.

**Spec:** `docs/superpowers/specs/2026-12-10-any-provider-any-harness-design.md` (also binding: `2026-12-09-adaptive-software-factory-design.md`).

**Later plans:** 2 OpenCode adapter; 3 local runs and credential-free CI verification; 4 fallback between entries and `secondPerson`.

## Global Constraints

- A step holds only the one agent credential it needs; trusted tests and the deploy command never see it.
- Existing guarantees stay: trusted CLI and config from the default branch, protected paths, human gates, verified-code check. Every check fails closed.
- No `${{ }}` inside any `run:` block.
- No new runtime dependency. Tests first. Every provider or GitHub behaviour not seen on a real system is tagged `UNVERIFIED(<id>)` and gets a row in `acceptance/phase1.md` step 0 (`test/acceptance-runbook.test.ts` enforces it).
- Auth values, exactly: `anthropic-key`, `openrouter-key`, `openai-compatible`, `claude-licence`, `copilot-org`, `copilot-licence`. (`opencode-key` arrives with plan 2.)
- A config using today's `harness:` / `harnessVersion:` keys keeps working unchanged.

**Deviations from the spec in this step:** `agents` accepts one entry until plan 4. Copilot with `anthropic-key` is refused (its provider file format is not documented well enough).

## Review Focus

1. The configured secret does not exist: the run fails before the agent starts and names the secret (Task 3).
2. `openrouter-key` on Claude Code with a non-Claude or missing model: `validate-config` refuses (Task 1).
3. Both `harness` and `agents`, or neither: refused with a message naming both keys (Task 1).
4. `factory:deploy-approved` added before the code was verified, or by a bot: the change still waits (Tasks 4, 5).
5. The environment cannot be read (403, 404, no reviewer rule): nothing deploys and the comment says how to switch to `label` (Task 6).

---

### Task 1: Configuration

**Files:** Modify `src/config/schema.ts`; Test `test/config.test.ts`.

**Interfaces:**
- Produces: `type AuthKind` (the six values); `interface AgentEntry { harness: Harness; auth: AuthKind; model?: string; version?: string; baseUrl?: string; secret?: string }`; `FactoryConfig.agents: AgentEntry[]` (always length 1 after parsing); `FactoryConfig.harness` and `.harnessVersion` still populated from `agents[0]`; `FactoryConfig.deploy.approval: 'environment' | 'label'` (default `environment`).

- [ ] **Step 1: Failing tests** in `test/config.test.ts` (`base` = the valid object without `harness`):
  - `harness: claude-code` → `agents` equals `[{harness:'claude-code', auth:'anthropic-key'}]`.
  - `harness: copilot, harnessVersion: '1.2.3'` → `[{harness:'copilot', auth:'copilot-licence', version:'1.2.3'}]`.
  - `agents:[{harness:'claude-code', auth:'claude-licence'}]` → `harness === 'claude-code'`.
  - Rejected, with messages matching: both keys (`/harness.*agents/`); neither; two entries (`/one entry/`); claude-code with `copilot-org`; copilot with `claude-licence`; copilot with `anthropic-key` (`/not supported/`); claude-code `openrouter-key` without `model`, and with `model:'openai/gpt-x'` (`/Claude models/`); copilot without `version`; copilot `openrouter-key` without `model`; `openai-compatible` without `baseUrl`, `secret` or `model`; `baseUrl:'http://x'` (https only); `secret:'lower'` (must match `^[A-Z][A-Z0-9_]{0,63}$`); `baseUrl`/`secret` on any other auth.
  - `deploy.approval` defaults to `environment`; `'label'` accepted; `'none'` rejected.
- [ ] **Step 2:** `npx vitest run test/config.test.ts` → new tests FAIL.
- [ ] **Step 3:** Implement with `superRefine` then `transform` (normalisation). Allowed pairs: claude-code {anthropic-key, claude-licence, openrouter-key}; copilot {copilot-licence, copilot-org, openrouter-key, openai-compatible}. Claude models on OpenRouter start with `anthropic/`. `model` matches `^[A-Za-z0-9._:/-]{1,128}$`; `baseUrl` matches `^https://[A-Za-z0-9._:/-]+$` (both are interpolated into the workflow).
- [ ] **Step 4:** Tests pass; `npx tsc --noEmit` clean.
- [ ] **Step 5:** Commit `feat(config): agents list with sign-in options and deploy.approval`.

### Task 2: Adapter sign-in

**Files:** Modify `src/harness/types.ts`, `claude-code.ts`, `copilot.ts`; Test `test/harness-claude.test.ts`, `test/harness-copilot.test.ts`, `test/conformance.test.ts`.

**Interfaces:**
- Consumes: `AgentEntry` (Task 1).
- Produces: `ciAuth(entry: AgentEntry): { env: Record<string,string>; secretName: string | null; permissions: Record<string,string>; advisor: boolean }` on `HarnessAdapter`, replacing `ciSecretName`.

- [ ] **Step 1: Failing tests**, one per row (`S(x)` = `${{ secrets.x }}`):

| harness / auth | env | secretName | permissions | advisor |
|---|---|---|---|---|
| claude / anthropic-key | `ANTHROPIC_API_KEY: S(ANTHROPIC_API_KEY)` | `ANTHROPIC_API_KEY` | `{}` | true |
| claude / claude-licence | `CLAUDE_CODE_OAUTH_TOKEN: S(CLAUDE_CODE_OAUTH_TOKEN)` | same | `{}` | true |
| claude / openrouter-key | `ANTHROPIC_BASE_URL: https://openrouter.ai/api`, `ANTHROPIC_AUTH_TOKEN: S(OPENROUTER_API_KEY)`, `ANTHROPIC_API_KEY: ''` | `OPENROUTER_API_KEY` | `{}` | false |
| copilot / copilot-licence | `COPILOT_GITHUB_TOKEN: S(COPILOT_GITHUB_TOKEN)` | same | `{}` | false |
| copilot / copilot-org | `{}` | null | `{'copilot-requests':'write'}` | false |
| copilot / openrouter-key | `COPILOT_PROVIDER_BASE_URL: https://openrouter.ai/api/v1`, `COPILOT_PROVIDER_API_KEY: S(OPENROUTER_API_KEY)`, `COPILOT_MODEL: <model>` | `OPENROUTER_API_KEY` | `{}` | false |
| copilot / openai-compatible | same three with `<baseUrl>`, `S(<secret>)` | `<secret>` | `{}` | false |

  Also: `secretValuesFrom` returns the value for each env name that holds a secret above.
- [ ] **Step 2:** Run the three test files → FAIL.
- [ ] **Step 3:** Implement. Tag in comments: `UNVERIFIED(cc-openrouter)`, `UNVERIFIED(cc-oauth-ci)`, `UNVERIFIED(cp-byok)`, `UNVERIFIED(cp-org-token)`; add the runbook rows (claude ids in `phase1.md`, copilot ids in `phase1b.md`).
- [ ] **Step 4:** Tests pass.
- [ ] **Step 5:** Commit `feat(harness): sign-in options per adapter`.

### Task 3: Workflow, install and evidence use the entry

**Files:** Modify `src/ci/workflow.ts`, `src/install/install.ts`, `src/cli/install.ts`, `src/cli/evidence.ts`; Test `test/workflow.test.ts`, `test/install.test.ts`, `test/workflow-exec.test.ts`.

**Interfaces:**
- Consumes: `config.agents[0]`, `adapter.ciAuth`.
- Produces: `install` accepts `--auth <kind>` and `--model <id>` (defaults: claude-code→`anthropic-key`, copilot→`copilot-licence`); `meta.json` gains `auth` and, when set, `model`.

- [ ] **Step 1: Failing tests:** for each Task 2 row, the rendered harness steps of `run` and `deploy` carry exactly that env (plus today's non-credential keys) and no other `secrets.` reference appears anywhere except `deploy.secrets`; `copilot-org` adds `copilot-requests: write` to the `run` and `deploy` jobs and not to `health`; `model` reaches the command as `--model`; advisor false sets `CLAUDE_CODE_DISABLE_ADVISOR_TOOL: '1'`. Executed test: with the secret variable empty, the harness step exits non-zero before launching the stub agent and prints `secret OPENROUTER_API_KEY is empty`. Install: `--auth claude-licence` scaffolds an `agents:` block that validates, and warns `one person's licence pays for every run on this repository`; the next-step message names the secret to set (none for `copilot-org`).
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement. The empty-secret check is a trusted line at the top of the harness script, naming the env variable from `ciAuth`. The scaffold writes `agents:`; an existing `harness:` file is left alone.
- [ ] **Step 4:** `npx vitest run test/workflow.test.ts test/install.test.ts test/workflow-exec.test.ts` pass.
- [ ] **Step 5:** Commit `feat(ci): render the configured sign-in; install --auth`.

### Task 4: Deploy approval gate logic

**Files:** Modify `src/gates/gates.ts`, `src/github/client.ts`, `src/cli/facts.ts`, `src/cli/stage.ts`; Test `test/gates.test.ts`, `test/github.test.ts`, `test/cli-facts-cost.test.ts`.

**Interfaces:**
- Produces: `Approval.gate: 'spec'|'plan'|'deploy'`; label `factory:deploy-approved`; `RunFacts.deployUpdatedAt?: string`; stage `await-deploy-approval`; `nextStage(required, approvals, botActors, facts, tier?, deployApproval: 'environment'|'label' = 'environment')`; `facts --code-verified-at <ISO>`.

- [ ] **Step 1: Failing tests:** in label mode with everything verified: no deploy approval → `await-deploy-approval`; approval later than `deployUpdatedAt` → `deploy`; same second or earlier → wait; `deployUpdatedAt` absent → wait; bot actor → wait; a high tier still needs review first (`await-review`). In environment mode the approval is ignored and the stage is `deploy`. A gates list without `deploy` → `done`. `approvalsFromEvents` maps the label and honours a later `unlabeled`. `facts` sets `deployUpdatedAt` from `--code-verified-at`, raised to the newest revocation comment; invalid ISO is a usage error. `next-stage` reads the mode from config.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Pass.
- [ ] **Step 5:** Commit `feat(gates): label deploy approval`.

### Task 5: Deploy approval in the workflow

**Files:** Modify `src/ci/script.ts`; Test `test/workflow-exec-pipeline.test.ts` (existing `pipeline` harness; `p.approve` gains `'deploy'`).

**Interfaces:**
- Consumes: Task 4's flag and stage.
- Produces: shell function `verified_since <sig>`: walking `refs/remotes/tip` newest first over commits that carry a `Factory-Verified-Code` trailer, the committer date of the oldest one in the unbroken run equal to `<sig>`; empty when the newest differs. `compute_facts` passes it as `--code-verified-at`.

- [ ] **Step 1: Failing pipeline tests** (config `deploy.approval: label`): after verify the run stops at `await-deploy-approval`, outputs no `stage=deploy`, and comments once with `<!-- factory:await-deploy-approval -->` across two runs; label by `alice` → next run outputs `stage=deploy` and the deploy job deploys; a label added before verification does not count; a human code push after approval → re-verify → waits again; the deploy job refuses if the label is removed before it starts; the deploy agent's own evidence commit does not stale the approval; `revoke_approvals` also removes `factory:deploy-approved`.
- [ ] **Step 2:** `npx vitest run test/workflow-exec-pipeline.test.ts -t "deploy approval"` → FAIL.
- [ ] **Step 3:** Implement: new `case` arm beside `await-review`.
- [ ] **Step 4:** The whole pipeline file passes (about 5 minutes; run in the background).
- [ ] **Step 5:** Commit `feat(ci): wait for the factory deploy approval`.

### Task 6: Environment mode refuses without reviewers

**Files:** Create `src/cli/deploy-gate.ts`; Modify `src/github/client.ts`, `src/cli/main.ts`, `src/cli/subcommands.ts`, `src/ci/script.ts`, `src/ci/workflow.ts`; Test `test/github.test.ts`, `test/workflow.test.ts`, `test/workflow-exec-pipeline.test.ts` (gh stub answers the environment call).

**Interfaces:**
- Produces: `GithubClient.environmentHasReviewers(name: string): Promise<boolean>` via `gh api repos/<repo>/environments/<name>`, true only when some `protection_rules[]` has `type: 'required_reviewers'` and a non-empty `reviewers`; CLI `deploy-gate --repo <r> --config <f>` exits 0 in label mode or when true, otherwise blocked. Not an agent subcommand.

- [ ] **Step 1: Failing tests:** client true/false for rule present, empty `reviewers`, only `wait_timer`; API error → blocked. Pipeline: environment mode with no rule → predeploy fails, nothing deployed, comment contains `deploy.approval: label`; with a rule → deploys. Rendered `deploy` job has `actions: read`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement; call it in `predeploy` before the other checks; tag `UNVERIFIED(cc-env-rules)` and add its runbook row.
- [ ] **Step 4:** Pass.
- [ ] **Step 5:** Commit `feat(ci): refuse a deploy the environment does not gate`.

### Task 7: Documentation and full verification

**Files:** Modify `docs/onboarding.md`, `docs/workflow.md`, `docs/cli.md`, `docs/decisions.md`, `docs/status.md`, `README.md`, `sample-app/factory.yaml`, `acceptance/phase1.md`, `acceptance/phase1-results.md`.

- [ ] **Step 1:** Document: one table of sign-in options with the secret each needs and how to create it (`claude setup-token`, Copilot fine-grained token with only "Copilot Requests", organisation Copilot policy); the shared-licence warning; both deploy modes, `factory:deploy-approved` label creation, and why `label` is weaker (spec, "Deploy approval where GitHub has none").
- [ ] **Step 2:** `npm test`, `npx tsc --noEmit`, `npm run build`, `npm run bundle` all succeed; run the suite a second time.
- [ ] **Step 3:** Commit `docs: sign-in options and deploy approval`.

## After this plan: the real GitHub run

Update `iAveshh/factory-acceptance` with a re-install (`--auth` for the sign-in the owner has), create the `factory:deploy-approved` label, set `deploy.approval: label`, store the one secret, open ticket 01. Each of these changes GitHub: confirm with the owner first.
