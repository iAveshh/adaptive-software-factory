# OpenCode adapter (step 2 of 4) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A team can set `harness: opencode` in `factory.yaml` and run the factory's CI with an Anthropic key, an OpenRouter key or any OpenAI-compatible endpoint, under the same permission limits as the Claude Code and Copilot adapters.

**Architecture:** A third `HarnessAdapter` (`src/harness/opencode.ts`). OpenCode takes its limits from a config file, not flags, so one function renders a deny-everything-first `opencode.json` (permissions plus policies). It is installed in the repo as a protected file and, in CI, also written by the trusted setup step to `/etc/opencode/`, which OpenCode documents as overriding project config. Run output is parsed defensively and fails closed.

**Tech Stack:** TypeScript ESM (NodeNext), zod, vitest, bash inside the rendered workflow, esbuild bundle. `export PATH=$HOME/.local/node/bin:$PATH` before any npm command.

**Spec:** `docs/superpowers/specs/2026-12-10-any-provider-any-harness-design.md`, section "OpenCode adapter". Facts about OpenCode: `docs/harness-research/opencode.md` (official docs, read 2026-12-11; the docs describe V2).

**Later plans:** 3 local runs and credential-free CI verification; 4 fallback between entries and `secondPerson`.

## Global Constraints

- A step holds only the one agent credential it needs; the config file holds only `{env:NAME}` references, never a value.
- Existing guarantees stay: trusted CLI and config from the default branch, protected paths, human gates, verified-code check. Every check fails closed.
- No `${{ }}` inside any `run:` block. No new runtime dependency. Tests first.
- Every OpenCode behaviour not seen on a real system is tagged `UNVERIFIED(oc-<name>)` in `src/**/*.ts` and has a row `oc-<name>` in `acceptance/phase1c.md` step 0; `test/acceptance-runbook.test.ts` enforces it.
- Harness id `opencode`. Supported sign-ins for it: `anthropic-key`, `openrouter-key`, `openai-compatible`. The CLI is installed with `npm install -g @opencode/cli@<version>`; `version` (exact semver) and `model` are required in the entry.
- `agents` still accepts one entry (plan 4 lifts that).

**Deviations from the spec:** `opencode-key` and `copilot-licence` on OpenCode are refused: the docs name no credential variable for either, and nothing may be guessed into a credential path. Both arrive when `phase1c.md` records the variable. No advisor (reviewer-subagent fallback), as the spec says.

## Review Focus

1. Model and sign-in disagree (`openai/gpt-x` with `anthropic-key`, a bare model id with `openrouter-key`): `validate-config` refuses (Task 2).
2. The agent edits `opencode.json`, `opencode.jsonc` or anything under `.opencode/`: the protected-path guard rewinds the run (Task 4).
3. `opencode run` prints no JSON, or an error object, or exits non-zero: the stage fails, no cost is invented (Task 3).
4. `sudo` or the write to `/etc/opencode` fails in setup: the job stops before any agent step (Task 4).
5. `opencode run` leaves a background server running: the existing session kill counts it as contained or the run is rewound as uncontained (runbook row `oc-service`, Task 5).

---

### Task 1: Shared groundwork

**Files:** Create `src/ci/prefixes.ts`, `src/harness/jsonl.ts`; Modify `src/ci/workflow.ts`, `src/harness/types.ts`, `src/harness/copilot.ts`; Test `test/harness-jsonl.test.ts` (new), existing suites unchanged.

**Interfaces:**
- Produces: `stackCommandPrefixes(config: FactoryConfig): string[]` moved to `src/ci/prefixes.ts` and still re-exported from `src/ci/workflow.ts`; `parseJsonLines(stdout: string): { objects: Record<string, unknown>[]; hasError: boolean }` in `src/harness/jsonl.ts` (the Copilot parse logic, moved unchanged); `HarnessAdapter.ciSetup` becomes `string[] | ((config: FactoryConfig, ctx: { shellPrefixes: string[] }) => string[])`, called by `workflow.ts` with `stackCommandPrefixes(config)`.

- [ ] **Step 1: Failing test** `test/harness-jsonl.test.ts`: `parseJsonLines('{"a":1}\nnot json\n{"type":"error"}')` has 2 objects and `hasError` true; `''` gives 0 objects; one pretty-printed multi-line object parses to 1; arrays and scalars are ignored; `{"error":""}` is not an error, `{"error":{"m":1}}` is.
- [ ] **Step 2:** `npx vitest run test/harness-jsonl.test.ts` fails (module missing).
- [ ] **Step 3:** Create `jsonl.ts` by moving the object-collection and `isErr` logic out of `copilotAdapter.parseRun`; `parseRun` there becomes `{ costUsd: null, raw: stdout, isError: objects.length === 0 || hasError }`. Create `prefixes.ts` by moving `SHELL_META` and `stackCommandPrefixes` unchanged; `workflow.ts` imports and re-exports it. Change the `ciSetup` type and its one call site.
- [ ] **Step 4:** `npx vitest run` over `test/harness-copilot.test.ts test/workflow.test.ts test/conformance.test.ts test/harness-jsonl.test.ts` all pass; `npx tsc --noEmit` clean.
- [ ] **Step 5:** Commit `refactor: share the JSONL parser and the stack command prefixes`.

### Task 2: Configuration

**Files:** Modify `src/config/schema.ts`, `src/cli/install.ts`; Test `test/config.test.ts`, `test/cli-support.test.ts` (or the existing test that covers `--harness`).

**Interfaces:**
- Consumes: `AgentEntry`, `AUTH_BY_HARNESS` (existing).
- Produces: `Harness` gains `'opencode'`; `AUTH_BY_HARNESS.opencode = ['anthropic-key','openrouter-key','openai-compatible']`; the `factory install` command line accepts `--harness opencode` (the install itself works from Task 3 on).

- [ ] **Step 1: Failing tests** in `test/config.test.ts` (reuse its `base`): accepted `agents:[{harness:'opencode', auth:'anthropic-key', model:'anthropic/claude-haiku-5-5', version:'2.0.0'}]` and the same with `openrouter-key` and `model:'openrouter/anthropic/claude-sonnet-5.5'`, and `openai-compatible` with bare `model:'qwen3-coder'`, `baseUrl`, `secret`. Refused, messages matching: no `version` (`/version is required for opencode/`); no `model` (`/model is required for opencode/`); `anthropic-key` with a model not starting `anthropic/` (`/must start with anthropic\//`); `openrouter-key` with a model not starting `openrouter/`; `openai-compatible` with a model containing `/` or lacking baseUrl or secret; `auth: copilot-licence` and `auth: claude-licence` on opencode (`/not supported/`); the legacy `harness: opencode` key is refused (`/use agents/`), because it cannot carry a model. In the CLI test: `--harness opencode` is accepted by the argument check, and `--harness nope` still fails with a message listing `opencode`.
- [ ] **Step 2:** run both files; the new tests FAIL.
- [ ] **Step 3:** Implement in `superRefine` of the entry schema next to the existing Copilot rules; `agentSecretName` already covers all three sign-ins. 
- [ ] **Step 4:** both files pass; `npx tsc --noEmit` clean.
- [ ] **Step 5:** Commit `feat(config): opencode harness and its sign-ins`.

### Task 3: The adapter

**Files:** Create `src/harness/opencode.ts`, `test/harness-opencode.test.ts`; Modify `src/harness/index.ts` (add to `IMPLEMENTED_HARNESSES` and `getAdapter`).

**Interfaces:**
- Consumes: `oneSecret`, `FACTORY_CLI`, `AGENT_CLI_SUBCOMMANDS` from `claude-code.ts`; `parseJsonLines` (Task 1); `AgentEntry`.
- Produces: `opencodeConfig(entry: AgentEntry, shellPrefixes: string[]): Record<string, unknown>`; `renderOpencodeConfig(entry, shellPrefixes): string` (`JSON.stringify(cfg, null, 2) + '\n'`); `opencodeAdapter: HarnessAdapter` with `id: 'opencode'`, `advisor: 'fallback'`, `costReporting: false`, `minVersion: null`.

- [ ] **Step 1: Failing tests** in `test/harness-opencode.test.ts` (entry `anthropic-key`, model `anthropic/claude-haiku-5-5`, version `2.0.0`, prefixes `['npm test']`):
  - `opencodeConfig`: `model` equals the entry's; `update` is `'disable'` and `snapshots` is `false`; `permissions[0]` is `{action:'*',resource:'*',effect:'deny'}`; every `allow` rule that follows is one of: `read`/`glob`/`grep`/`skill`/`subagent` with resource `*`, `edit` with `*`, or `shell` with a prefix from the base list (the same git and gh commands as the other adapters, the four `node .factory/factory.mjs <sub> *` commands, plus `npm test *`); every deny the other adapters carry appears as a `shell` deny after the allows (`git push --force *`, `git reset *`, `git config *`, `gh pr merge *`, `gh api *`, `gh secret *`, `git worktree *`, `git commit --amend *`, branch deletion and creation forms, the `--output` forms); `edit` denies for the protected paths (`.git/**`, `.factory/**`, `.claude/**`, `.opencode/**`, `opencode.json`, `opencode.jsonc`, `.github/workflows/**`, `factory.yaml`, CODEOWNERS files, `.npmrc`, `.gitattributes`, `.gitmodules`) and for `~/.gitconfig`, `~/.config/git/**`, `~/.config/gh/**`, `~/.npmrc`, shell rc files; `read` denies for `~/.ssh/**`, `~/.config/gh/**`, `/proc/**`; `webfetch`, `websearch` and `question` denied for `*`; `policies` repeat every `shell` and `edit` deny as `{action:'tool.use', resource:'shell:<pattern>' | 'edit:<path>', effect:'deny'}`; no later rule re-allows what a deny names.
  - Providers: `anthropic-key` and `openrouter-key` produce no `providers` key; `openai-compatible` (`baseUrl:'https://llm.example/v1'`, `secret:'LLM_API_KEY'`, `model:'qwen3-coder'`) produces `providers.endpoint` with `package:'@opencode/ai/providers/openai-compatible'`, `settings.baseURL`, `settings.apiKey:'{env:LLM_API_KEY}'`, `env:['LLM_API_KEY']`, `models:{'qwen3-coder':{name:'qwen3-coder'}}`, and `model:'endpoint/qwen3-coder'`. The rendered text never contains a secret-looking value (the shared `SECRET_PATTERNS` of the conformance test).
  - `ciAuth`: `anthropic-key` → env `ANTHROPIC_API_KEY: '${{ secrets.ANTHROPIC_API_KEY }}'`, `secretName 'ANTHROPIC_API_KEY'`, `advisor false`; `openrouter-key` → `OPENROUTER_API_KEY`; `openai-compatible` → the entry's secret name as both; `claude-licence`, `copilot-licence`, `copilot-org` throw `/not supported for harness opencode/`.
  - `ciSetup(config, {shellPrefixes})` lines, in order: `npm install -g @opencode/cli@2.0.0`; `opencode --version`; `opencode service set disabled true`; `sudo mkdir -p /etc/opencode`; a quoted heredoc `sudo tee /etc/opencode/opencode.json >/dev/null <<'FACTORY_OPENCODE_EOF'` whose body equals `renderOpencodeConfig(entry, shellPrefixes)`, ended by `FACTORY_OPENCODE_EOF`; no line contains `${{`.
  - `headless(prompt, opts)`: `command 'opencode'`, `args` exactly `['run', '--format', 'json', prompt]`, `env` has no key that looks like a credential, and no argument matches the conformance `FORBIDDEN_FLAGS`; a prefix containing `,`, `(`, `)` or `*` throws `/invalid allowedShellPrefixes entry/`.
  - `parseRun`: JSON lines with a `{"type":"error"}` → `isError true`; plain text with no JSON → `isError true`; two ordinary JSON lines → `isError false`; `costUsd` is always `null`.
  - `installFiles(core, config)` returns exactly: `.opencode/skills/<name>/SKILL.md` for every core skill (same bytes), `.opencode/agents/reviewer.md` (core body, frontmatter `description` kept and `mode: subagent` added, `name` removed), `AGENTS.md` (core bytes), `opencode.json` (`renderOpencodeConfig(config.agents[0], stackCommandPrefixes(config))`), sorted by path.
- [ ] **Step 2:** `npx vitest run test/harness-opencode.test.ts` fails (module missing).
- [ ] **Step 3: Implement** the signatures above. Rule order is fixed: deny-all, allows, `allowedShellPrefixes` extras (validated like Copilot's), denies. Tag, each with `UNVERIFIED(...)` and a one-line reason: `oc-v2-schema` (rule and key names are V2's), `oc-base-rule` (our rules come after the built-in allow-all), `oc-run-flags` (`--format json` and the positional prompt), `oc-npm-pkg` (`@opencode/cli`), `oc-service` (`opencode service set disabled true` keeps the run's server inside the session), `oc-managed-dir` (`/etc/opencode`, `sudo`, and that it overrides project config), `oc-provider-env` (the two key variables are read without a providers block), `oc-compat-provider` (the custom provider shape), `oc-policy-syntax` (`shell:`/`edit:` resources), `oc-output-schema` (the parse is defensive).
- [ ] **Step 4:** the new test file passes; `npx tsc --noEmit` clean.
- [ ] **Step 5:** Commit `feat(harness): OpenCode adapter`.

### Task 4: Protection, conformance and workflow

**Files:** Modify `src/ci/script.ts` (`PROTECTED`, `PROTECTED_RE`), `src/install/install.ts` (`PROTECTED_OWNED_PATHS`), `docs/workflow.md` (layer 3 list), `test/conformance.test.ts`; Test `test/conformance.test.ts`, `test/workflow.test.ts`, `test/workflow-exec.test.ts`.

**Interfaces:**
- Consumes: `opencodeAdapter` (Task 3).
- Produces: protected paths `.opencode`, `opencode.json`, `opencode.jsonc` in all three lists, identical.

- [ ] **Step 1: Failing tests.** In `conformance.test.ts`: `configFor('opencode')` returns a config with `agents:[{harness:'opencode', auth:'anthropic-key', model:'anthropic/claude-haiku-5-5', version:'2.0.0'}]`; `SYNTAX.opencode` is added with a `rulesFrom` function that reads allow and deny commands from the rendered `opencode.json` (the `shell` rules) instead of from flags, and the guarantee blocks (b)-headless and (g) use `rulesFrom` when a row has it, so every shared guarantee (dangerous commands denied, skills never instruct a denied command, no forbidden flag, no credential in args or env) holds for OpenCode. The (e) install-flow test also runs for `opencode`. Add: the (f) list test sees `.opencode`, `opencode.json`, `opencode.jsonc` in the script, the installer and `docs/workflow.md`. In `workflow.test.ts`: a rendered opencode workflow has a `harness-setup` step whose run block contains the heredoc and `set -euo pipefail`, holds no secret in its env, and the `harness` step's env holds exactly one secret reference.
- [ ] **Step 2:** the new tests FAIL.
- [ ] **Step 3:** Add the three paths to `PROTECTED` (and the matching alternation in `PROTECTED_RE`), to `PROTECTED_OWNED_PATHS` (`/.opencode/`, `/opencode.json`, `/opencode.jsonc`), and to the `docs/workflow.md` layer-3 list; `workflow.ts` already passes `ctx` (Task 1).
- [ ] **Step 4:** `npx vitest run test/conformance.test.ts test/workflow.test.ts test/workflow-exec.test.ts` pass; add one exec test in `workflow-exec.test.ts`: with a fake `opencode` on `PATH` that rewrites `opencode.json` in the work tree, the run is rewound as a protected-path change.
- [ ] **Step 5:** Commit `feat(ci): protect OpenCode configuration and run the shared guarantees over it`.

### Task 5: Install flow, docs and the acceptance runbook

**Files:** Create `acceptance/phase1c.md`, `acceptance/phase1c-results.md`; Modify `src/install/install.ts` (`DEFAULT_AUTH.opencode = 'anthropic-key'`; scaffold: `opencode` gets the version placeholder like `copilot` and requires `model`; next-step text), `docs/harness-research/opencode.md` (a closing "Open items" section listing the `oc-*` ids), `test/acceptance-runbook.test.ts`, `docs/onboarding.md` (sign-in table), `docs/workflow.md`, `docs/status.md`, `README.md` is NOT touched (it has uncommitted edits by someone else); Test `test/install.test.ts`, `test/acceptance-runbook.test.ts`.

**Interfaces:**
- Consumes: the `oc-*` ids tagged in Task 3.
- Produces: `acceptance/phase1c.md` with a mapping table under the heading `### UNVERIFIED item`, one row per `oc-*` id (`oc-v2-schema`, `oc-base-rule`, `oc-run-flags`, `oc-npm-pkg`, `oc-service`, `oc-managed-dir`, `oc-provider-env`, `oc-compat-provider`, `oc-policy-syntax`, `oc-output-schema`, plus `oc-merge` for whether `permissions` arrays merge or replace across files and `oc-credential-vars` for the `opencode-key` and `copilot-licence` variables), a step-0 table, and the end-to-end steps a-e copied in shape from `acceptance/phase1b.md`; `phase1c-results.md` with an empty template marked `NOT YET EXECUTED`.

- [ ] **Step 1: Failing tests.** `acceptance-runbook.test.ts`: the tag-id rule accepts `oc-*` ids and looks them up in `phase1c.md`; the mapping-table test covers `phase1c.md`; every `oc-*` id in `src/` has a row; the ids listed in the "Open items" section of `docs/harness-research/opencode.md` are exactly the ids in the `phase1c.md` mapping table; `phase1c.md` and `phase1c-results.md` contain `NOT YET EXECUTED` and the results rows stay empty; `docs/status.md` names every `oc-` id. `install.test.ts`: installing `--harness opencode` writes `.opencode/skills/*`, `.opencode/agents/reviewer.md`, `opencode.json`, `AGENTS.md` and `.github/workflows/factory.yml` with the secret hint `set the repository secret ANTHROPIC_API_KEY`; a second install is all `unchanged`; the scaffold of `factory.yaml` for `opencode` has the placeholder `version: "TODO-pin-the-version"` and a warning naming the OpenCode CLI version, and without `model` the install throws naming `--model`.
- [ ] **Step 2:** the new tests FAIL.
- [ ] **Step 3:** Write the runbook and results files, the doc sections (what OpenCode does and does not get: no advisor, no hooks so checkpoints rest on the skills' `checkpoint check` calls and the workflow guard like Copilot, no cost figure, V2 only, the two deferred sign-ins and why), and the `status.md` rows. State plainly that nothing in this plan has run against a real OpenCode.
- [ ] **Step 4:** run the **full** suite once (`npm test`, about 45 minutes) plus `npx tsc --noEmit`, `npm run build`, `npm run bundle`; all pass.
- [ ] **Step 5:** Commit `docs(acceptance): OpenCode runbook and results template`.
