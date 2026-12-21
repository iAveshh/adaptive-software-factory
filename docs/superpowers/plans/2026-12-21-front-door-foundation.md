# Front Door Batch 1 (Foundation) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A model change is one line in `factory.yaml`, and a re-install needs no remembered flags and no factory checkout.

**Architecture:** The CI model leaves the rendered workflow and its fingerprint; the trusted shell asks the trusted CLI for it before every agent run. `cost.json` gains a list of runs with the model each one used. The install reads its answers from `factory.yaml` and `.factory/MANIFEST.json`, and takes the action SHAs from a reviewed file shipped with the factory. `npm pack` gives one file that can install.

**Tech Stack:** TypeScript (Node 22), zod, vitest, bash inside the rendered GitHub workflow.

**Spec:** `docs/superpowers/specs/2026-12-21-front-door-design.md`, section 4.1, F1 to F4. F5 and the commands are later batches with their own plans.

**Review.** A separate Opus 5.6 agent checked this plan against the code on 2026-12-21 (CONCERNS); its points are worked in and were not checked again.

**Before starting.** The portability work and the `.github` install fixes must be merged; start the branch from that `main`. They change `src/install/install.ts`, so names and lines below (read on `25fe3a9`) may have moved. Two facts about them:
- The portability work leaves the CI model to Task 1. It later adds one optional top-level `model`, filled into `agents[0].model` when the config is loaded, so Task 1 reads `agents[0].model` either way.
- The `.github` work keeps existing action pins on a re-install. Task 4 builds on its function and does not write a second one. That function is not on any pushed branch yet: put its name into Task 4 before that task starts. Tasks 3 and 5 depend on neither.

## Global Constraints

- Builders use Sonnet 5.6, each task is reviewed by a different agent on Opus 5.6. No Fable.
- Trusted config comes only from the copy `extract_trusted` makes from the default branch, never from `$RUNNER_TEMP/factory.yaml` and never from the pull request.
- `harness`, `auth`, `version`, `baseUrl` and the secret's name stay in the sign-in fingerprint. For `copilot` the model stays in it too.
- Old evidence still verifies. An existing `factory.yaml` is never changed by the install.
- Any stop is before the agent starts and says what to do. No secret value is printed.
- `WORKFLOW_MAX_BYTES` is not raised.
- Simple English in every message and document.
- Pinned hashes and rendered-text tests change on purpose: update them in the same commit, and say so in its message.

## Review Focus

1. A model is changed while a change is in the middle of its stages: the next run uses the new one and `cost.json` names both (Task 2).
2. `factory.yaml` has no `model`: no `--model` flag at all, not an empty one (Task 1).
3. `CODEOWNERS` has a factory block with two different owners, or a broken block: the install stops, and writes nothing (Task 4).
4. An old install with its own pins is re-installed without flags: its pins stay and are listed, never turned back into tags (Task 4).
5. A release changes a shipped action SHA: the next re-install takes it, unless the team chose its own (Task 4).
6. The packed factory runs in a folder with no `node_modules` and no factory checkout (Task 5).

## Files

| File | Change |
|---|---|
| `src/cli/agent-model.ts` (new) | prints the CI agent's model |
| `src/review/level.ts` | `runModel`: the one place that says which model a run gets |
| `src/ci/sign-in.ts`, `src/cli/sign-in-check.ts` | fingerprint and its message |
| `src/ci/script.ts`, `src/ci/workflow.ts` | model at run time, `cost record --stage`, `cost.json` protected |
| `src/evidence/cost.ts` | the shape of `cost.json`: read, add a run |
| `src/cli/facts.ts`, `src/local/run-steps.ts`, `src/local/run.ts` | the two writers use it |
| `src/install/remembered.ts` (new) | the answers of the last install |
| `src/install/install.ts`, `src/cli/install.ts` | advisor model, optional flags, pins |
| `core/action-pins.json` (new) | reviewed SHAs of the workflow's actions |
| `package.json` | `files` |

---

### Task 1: The CI model is read when a run starts

**Files:** Create `src/cli/agent-model.ts`. Modify `src/cli/main.ts`, `src/cli/subcommands.ts`, `src/ci/sign-in.ts`, `src/cli/sign-in-check.ts`, `src/ci/workflow.ts` (`harnessStep`), `src/ci/script.ts` (`harnessCommand`, `run_harness`). Test `test/workflow.test.ts`, `test/cli-support.test.ts`, `test/workflow-exec-scripts-1.test.ts`, `test/helpers/workflow-exec.ts`.

**Interfaces:**
- Produces: `factory agent-model --config <path>` prints one line, `model=<id>`, or `model=` when there is none; with `agents: []` it is an error, exit 1. The prefix is there because an empty or broken CLI file also prints nothing and exits 0. `export const MODEL_PLACEHOLDER = '__FACTORY_MODEL__'` in `src/ci/script.ts`. Shell variable `AGENT_MODEL` (not exported) in `run_harness`.

- [ ] **Step 1: Write the failing tests**

`test/workflow.test.ts`. Move `withAgent` (about line 196) and the three-argument `runOf` (about line 1395) to the top of the file first, because they live in different `describe` blocks:

```ts
const cc = (model?: string) => withAgent({ harness: 'claude-code', auth: 'anthropic-key', ...(model ? { model } : {}) });
it('the CI model is not in the rendered workflow or its fingerprint (claude-code)', () => {
  expect(signInFingerprint(cc('claude-a'))).toBe(signInFingerprint(cc('claude-b')));
  expect(signInFingerprint(cc('claude-a'))).toBe(signInFingerprint(cc()));
  expect(render(cc('claude-a'))).toEqual(render(cc('claude-b')));
  for (const job of ['run', 'deploy']) {
    const run = runOf(render(cc('claude-a')), job, 'harness');
    expect(run).toContain('${AGENT_MODEL:+--model "$AGENT_MODEL"}');
    expect(run).toContain('tcli agent-model --config "$FACTORY_CONFIG"');
    expect(run).not.toContain('claude-a');
  }
});
it('copilot keeps its model in the fingerprint and the rendered command', () => {
  const co = (model: string) => withAgent({ harness: 'copilot', auth: 'copilot-licence', model });
  expect(signInFingerprint(co('m-a'))).not.toBe(signInFingerprint(co('m-b')));
});
```

Change the existing `sign-in-check` test: the row with only `model: claude-x` added now passes (exit 0); a changed `auth`, `version`, `baseUrl` or `secret` is still refused. The test that expects `--model anthropic/...` in the rendered command (about line 271) now expects the expansion.

`test/workflow-exec-scripts-1.test.ts`, with the real CLI (`'real'`) and a stub agent that logs its arguments:
- `(MR1) the agent gets the model of the default branch`: `agents[0].model: claude-new` there gives `--model claude-new` in the log.
- `(MR2) no model set: no --model argument`.
- `(MR3) $RUNNER_TEMP/factory.yaml rewritten to another model before the harness step: the agent still gets the default branch's model`.
- `(MR4) a model that modelId refuses (`claude x; echo hi`): the step fails before the agent starts`.
- `(MR6) the trusted CLI file is empty or prints nothing: the step fails before the agent starts`.
- `(MR7) the baseline test run rewrites the extracted factory.yaml: the agent still gets the default branch's model`.
- `(MR5) factory/issue-1 changes the model in its own factory.yaml: it has no effect` (the protected-file stop is a pass too; the agent must never start with that model).

- [ ] **Step 2: Run them, see them fail**

Run: `npx vitest run test/workflow.test.ts test/workflow-exec-scripts-1.test.ts -t "CI model|copilot keeps|MR"`
Expected: FAIL (fingerprints differ, `agent-model` unknown).

- [ ] **Step 3: Implement**

- `signInFingerprint`: leave `model` out of `parts` unless `a.harness === 'copilot'`.
- `harnessStep`: for `claude-code` pass `model: MODEL_PLACEHOLDER` to `adapter.headless`, always. `harnessCommand` turns the two arguments `--model`, `MODEL_PLACEHOLDER` into `${AGENT_MODEL:+--model "$AGENT_MODEL"}`, and throws when the placeholder stands anywhere else.
- `run_harness`: after its `LOCAL_MODE` check and before `guard_before`, call `extract_trusted` again and then read the model. Repository code (the baseline tests, an install) can run between the loop's own extract and this point as the same user. The function is called under `if !`, where `set -e` is off, so each step needs its own check: `extract_trusted || return 1`, a test that the CLI file and the config are not empty, and a `case` that accepts only a line starting with `model=`. `extract_trusted` itself also needs `|| return 1` on its steps. On any failure print `::error::the agent's model could not be read from factory.yaml on the default branch` and `return 1`.
- Render that read only when the command holds the expansion, so `copilot` and `agents: []` do not get it.
- `agentModelCmd(argv: string[]): Promise<number>` reads the config with `config(v)`, so `modelId` checks the value.
- `sign-in-check`: the message no longer names `model` for `claude-code`.
- The stub CLI in `test/helpers/workflow-exec.ts` answers `agent-model` with `model=`.

- [ ] **Step 4: Run the changed files' tests and the type check**

Run: `npx vitest run test/workflow.test.ts test/cli-support.test.ts test/workflow-exec-scripts-1.test.ts test/conformance.test.ts && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Update `docs/onboarding.md`** ("Sign-in options", "Updating"): a changed model needs no re-install with Claude Code; the other sign-in fields and Copilot's model do. Commit: `CI model is read from the default branch when a run starts`.

---

### Task 2: Each run's model is recorded

**Files:** Modify `src/evidence/cost.ts`, `src/review/level.ts`, `src/cli/harness-args.ts`, `src/cli/facts.ts` (`costRecord`), `src/local/run-steps.ts` (`recordRun`), `src/local/run.ts`, `src/ci/script.ts`. Test `test/cli-facts-cost.test.ts`, `test/local-run.test.ts`, `test/verify.test.ts`, `test/workflow.test.ts`, `test/workflow-exec-scripts-1.test.ts` (it compares whole `cost.json` objects), `test/workflow-exec-pipeline-d1-1.test.ts`.

**Interfaces:**
- Consumes: Task 1's run-time model.
- Produces, in `src/evidence/cost.ts`:
  ```ts
  export interface RunCost { stage: string; model: string | null; costUsd: number | null }
  export interface CostRecord { costUsd: number; reported?: false; runs?: RunCost[] }
  /** Throws Error('cost.json is corrupt') on any other shape. A file without `runs` is valid. */
  export function parseCost(text: string): CostRecord;
  /** Adds the runs to the total and to the list. `prior` null: the first record. */
  export function addRuns(prior: CostRecord | null, runs: RunCost[], reports: boolean): CostRecord;
  ```
  In `src/review/level.ts`: `export function runModel(cfg: FactoryConfig, harness: string, stage: string, tier?: Tier): string | undefined`, used by `reviewerCommand` and `cost record`. `cost record` takes `--stage <stage>` and `--tier <tier>`; without `--stage` it writes what it writes today, and keeps a list that is there.

- [ ] **Step 1: Write the failing tests**

```ts
it('cost record --stage adds the run and its model, and a second run keeps the first', () => {
  init('r1');
  const yaml = readFileSync(join(dir, 'factory.yaml'), 'utf8');
  const withModel = (m: string) => writeFileSync(join(dir, 'factory.yaml'), yaml.replace(/^harness: claude-code$/m, `agents:\n  - harness: claude-code\n    auth: anthropic-key\n    model: ${m}`));
  withModel('claude-a');
  expect(run(['cost', 'record', '--change', 'r1', '--from', OK_RUN, '--stage', 'build']).code).toBe(0);
  withModel('claude-b');
  expect(run(['cost', 'record', '--change', 'r1', '--from', OK_RUN, '--stage', 'verify']).code).toBe(0);
  const c = JSON.parse(readFileSync(ev('r1', 'cost.json'), 'utf8'));
  expect(c.runs.map((r: { stage: string; model: string }) => [r.stage, r.model])).toEqual([['build', 'claude-a'], ['verify', 'claude-b']]);
});
```

More, in the same style:
- `ai-review` with `aiReview.levels.max.model` set and `level: max` records that model, and `second-look` its own level's model.
- A run that failed but stated its cost is in the list; no model set gives `model: null`.
- `{"costUsd":1}` still reads, and verifies; `runs` that is not a list of such entries is `cost.json is corrupt`.
- Local (`test/local-run.test.ts`): after a CI-written list, a local run keeps it and adds its own entry; a review round with a second look adds two entries.
- Pipeline (`d1-1`): a stub agent that rewrites `cost.json` during its run does not change the record. The branch then holds the total and list of the trusted steps only.
- `test/workflow.test.ts`: the two `TRUSTED_RECORDS` lines expect `ticket.md baseline.json cost.json`.

- [ ] **Step 2: Run them, see them fail**

Run: `npx vitest run test/cli-facts-cost.test.ts test/verify.test.ts -t "cost"`
Expected: FAIL (`--stage` unknown).

- [ ] **Step 3: Implement**

- `costRecord` and `recordRun` both go through `parseCost` and `addRuns`. `recordRun` takes `runs: RunCost[]` in place of its cost argument. Rounding stays at six decimals; `reported` keeps today's rules.
- `run_harness` calls `tcli cost record ... --stage "$stage"`, and the second look's call `--stage second-look`. Both add `--tier` where the review commands get it today (`aiReview.levelByTier`).
- `trustedRecords` adds `cost.json`. It is restored before `cost record` runs, so the agent's own write is dropped. `evidence write --name cost.json` stays allowed, because older tests and skills name it; its write does not survive an agent run.
- A fix for the client's CI runs as `ai-fix`, so the list names it `ai-fix`. That is accepted.
- `meta.json` keeps the model at the change's start. Say so in the comment of `harnessFields`.

- [ ] **Step 4: Run the tests of the changed files**

Run in one call, side by side: `npx vitest run test/cli-facts-cost.test.ts test/verify.test.ts test/workflow.test.ts test/review-level.test.ts test/harness-reviewer.test.ts` and `npx vitest run test/local-run.test.ts` and `npx vitest run test/workflow-exec-scripts-1.test.ts test/workflow-exec-pipeline-d1-1.test.ts`
Expected: PASS.

- [ ] **Step 5: Update `docs/cli.md`** if it lists `cost record`, else the page that does. Commit: `cost.json lists each run with its stage and model`.

---

### Task 3: A changed advisor model is applied

**Files:** Modify `src/install/install.ts` (`mergeSettings`). Test `test/install.test.ts`.

**Interfaces:** Produces nothing new. `mergeSettings` gets `advisorModel` only when `factory.yaml` has the advisor on and a model set (`src/harness/claude-code.ts`).

- [ ] **Step 1: Write the failing tests** in `test/install.test.ts`:
- `advisor.model in factory.yaml replaces the one in settings.json, and the change is listed`: install with `advisor: { enabled: true, model: opus }`, change it to `sonnet`, install again. `advisorModel` is `sonnet`, and `warnings` has `.claude/settings.json: advisorModel changed from "opus" to "sonnet" (advisor.model in factory.yaml)`.
- The same install a third time changes nothing and has no such warning.
- The existing test with `client-model` stays as it is and passes: its `factory.yaml` sets no `advisor.model`.

- [ ] **Step 2: Run** `npx vitest run test/install.test.ts -t advisor`. Expected: FAIL, the old model stays.
- [ ] **Step 3: Implement:** in the `advisorModel` branch write the factory's value, and add the warning when a different value was there.
- [ ] **Step 4: Run** `npx vitest run test/install.test.ts test/harness-claude.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit:** `A changed advisor.model reaches .claude/settings.json on a re-install`.

---

### Task 4: The install remembers its answers

**Files:** Create `src/install/remembered.ts`, `core/action-pins.json`. Modify `src/install/install.ts`, `src/cli/install.ts`, `docs/onboarding.md`. Test `test/install.test.ts`, `test/remembered.test.ts` (new), `test/third-party.test.ts`.

**Interfaces:**
- Consumes: from the `.github` work, its function that reads the pins of the existing workflow, and its choice of the `CODEOWNERS` file.
- Produces, in `src/install/remembered.ts`:
  ```ts
  export interface Remembered { owner?: string; pins?: Record<string, string> }
  /**
   * The owner in the manifest and in the managed CODEOWNERS block. `givenOwner` wins. Without it, throws when the block
   * is broken, names two owners, or names another owner than the manifest. `pins` is undefined only when the manifest has no `pins` key.
   */
  export function remembered(manifest: unknown, codeowners: string | undefined, givenOwner?: string): Remembered;
  /**
   * Per action the workflow uses: the given pin, else the team's own remembered one, else the shipped one. `existing`
   * (the pins in the workflow file) counts only when `remembered` is undefined: an install made before this.
   */
  export function choosePins(o: { given?: Record<string, string> | 'shipped'; remembered?: Record<string, string>; existing: Record<string, string>; shipped: Record<string, string> }): { pins: Record<string, string>; own: Record<string, string> };
  ```
  `own` holds the team's own pins: those that differ from the shipped ones, and those for a ref this release does not use. The manifest always stores it as `pins`, `{}` included, so shipped SHAs are never mistaken for the team's. `pins` in the result holds only refs of `PINNED_ACTIONS`, because `renderWorkflow` refuses others. `Manifest` gains `owner?: string` and `pins: Record<string, string>`. `InstallOptions.harness` and `.client` become optional, and `.pins` also takes `'shipped'`.
- `core/action-pins.json`: `{ "reviewedAt": "<date>", "pins": { "actions/checkout@v7": "<sha>", ... } }`.

- [ ] **Step 1: Write the failing tests**
- `a re-install with only --target keeps the owner, the client and the harness`: the first install gets all flags; the second gives `skipped: []`, no "no --owner given" warning, and every file unchanged.
- `the first install without --harness or --client is refused` with `--harness is required for a first install` (and the same for `--client`).
- `--harness` or `--client` that differs from `factory.yaml` is refused. For `--client` this is new: `existing factory.yaml has client <a> but --client is <b>; edit factory.yaml instead`.
- With `agents: []`, the harness is the manifest's, else the first of `localHarnesses`.
- `an install made before this keeps its owner`: a manifest without `owner` and a managed block naming `@acme/leads` gives `owner: "@acme/leads"` in the new manifest.
- A block with two owners, or a BEGIN without END: the install throws, the message names the file and `--owner`, and no file changed (compare the tree before and after).
- The block names `@b` and the manifest `@a`: the install throws, names both and says to pass `--owner`; no file changed. With `--owner @b` it goes on and the manifest says `@b`.
- `no owner anywhere`: today's warning, and no `CODEOWNERS`. (The design's "stops with a question" is for a block that cannot be read; no block means the team never set an owner.)
- With a remembered owner, the profile and client-pack warnings about a missing `--owner` do not appear.
- `a new shipped SHA is taken`: install with shipped SHA A, re-install with shipped SHA B and only `--target`: the workflow has B.
- `a pin for a ref this release does not use`: the manifest's `actions/checkout@v6` pin does not stop the install; it stays in the manifest and a warning names it.
- `the workflow is pinned without --pins`: every `uses:` of a new install has a 40-character SHA from `core/action-pins.json`, and there is no tag warning.
- `own pins stay and are listed`: the first install with another SHA for checkout, then one with only `--target`: the SHA stays, and a warning names it and says `--pins shipped takes the reviewed ones`. `--pins shipped` then replaces it and leaves `pins: {}` in the manifest.
- `core/action-pins.json has exactly the refs of PINNED_ACTIONS`, each value 40 lowercase hex characters.

- [ ] **Step 2: Run** `npx vitest run test/install.test.ts test/remembered.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Read the manifest before `factory.yaml` is handled, because `harness` can come from it. Check a remembered owner with the same pattern as `--owner`; an invalid one stops the install. Take the SHAs with `git ls-remote https://github.com/actions/<name> refs/tags/v7` for `checkout`, `setup-node` and `upload-artifact` at build time; the task's reviewer runs the same commands and compares. On 2026-12-21 they were the three in `docs/onboarding.md`. `src/cli/install.ts` requires only `--target`.
- [ ] **Step 4: Run** `npx vitest run test/install.test.ts test/remembered.test.ts test/conformance.test.ts test/final-fixes.test.ts test/third-party.test.ts && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Update `docs/onboarding.md`:** a re-install is `factory install --target <dir>`; the pins file is optional; how to take the shipped pins. Commit: `The install remembers the owner and pins, and ships reviewed action SHAs`.

---

### Task 5: One package that can install

**Files:** Modify `package.json` (`files`), `docs/onboarding.md`. Test `test/package.test.ts` (new).

**Interfaces:** Produces a `prepack` script that runs `npm run bundle`, so a pack never holds a missing or old bundle, and `npm pack` giving `adaptive-software-factory-<version>.tgz` with `dist/factory.mjs`, `core/`, `third-party.json`, `package.json` and `README.md`. Batch 2 publishes this file.

- [ ] **Step 1: Write the failing test** `test/package.test.ts`. Copy the repository without `.git`, `node_modules` and `dist` to a temporary folder, link `node_modules` there (other tests read this repository's `dist`), and in it run `npm pack --json --pack-destination <tmp>` and read its file list:
- every path is one of `package.json`, `README.md`, `third-party.json`, `dist/factory.mjs`, or starts with `core/`;
- no path contains `test/`, `docs/`, `src/`, `acceptance/`, `.env` or `node_modules`;
- the unpacked folder, moved outside the repository and with no `node_modules`, installs into a new git repository: `node package/dist/factory.mjs install --target <repo> --harness claude-code --client acme --owner @acme/leads` exits 0 and writes `.github/workflows/factory.yml`. A second run with only `--target` reports every file as unchanged.

- [ ] **Step 2: Run** `npx vitest run test/package.test.ts`. Expected: FAIL, the pack holds `src/`, `test/` and `docs/`.
- [ ] **Step 3: Implement:** `"files": ["dist/factory.mjs", "core", "third-party.json"]` and `"prepack": "npm run bundle"`. `private` stays `true`, so nobody publishes it to npm by accident.
- [ ] **Step 4: Run** `npx vitest run test/package.test.ts test/bundle.test.ts test/cli-support.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit:** `npm pack gives one file that can install the factory`.

---

### Task 6: Whole check and records

**Files:** Modify `docs/handoff.md`, `docs/status.md`, `docs/superpowers/plans/2026-12-13-close-decisions-and-real-system-checks.md`, `acceptance/front-door.md` (new).

- [ ] **Step 1:** Run the main suite and every pipeline test as a normal user (as root, permission tests fail; handoff, section 11), split into shards that run side by side without more shards than CPU cores. Put the label `full-tests` on the pull request for the same on CI. Expected: all pass. Record the numbers and the commit.
- [ ] **Step 2:** A different Opus 5.6 agent reviews the whole branch against the design and the Review Focus. Fix what it finds.
- [ ] **Step 3:** Write the rows for real GitHub in `acceptance/front-door.md`, then run them on the trial repository after the merge:

| Row | What | Passes when |
|---|---|---|
| FD1 | Re-install the trial with only `--target` | owner and pins unchanged, the pull request holds only the new version |
| FD2 | A change after its spec, then `model` changed by one line on the default branch, no re-install | the next run uses the new model, and `cost.json` names both |
| FD3 | A ticket to merge with the API key | done, each run has a model |
| FD4 | The same with the licence, in CI (`claude-licence`) and in a local run | done, a local run keeps the CI entries |
| FD5 | `auth` changed without a re-install | the run stops before the agent and says to re-install |

- [ ] **Step 4:** Update the master plan's batch 1 line, the handoff and the status page with what was seen, and what was not.
