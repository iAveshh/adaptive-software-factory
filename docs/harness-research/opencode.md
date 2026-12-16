# OpenCode: what the official documentation says

OpenCode support was removed on 2026-12-16 (docs/decisions.md).

Retrieved 2026-12-11 from opencode.ai/docs (pages: index, cli, config, permissions, policies, providers, rules, skills,
agents, github). Only what the pages state is recorded; "not documented" means the page read did not say. What a probe of
OpenCode 2.5.1 with a local mock model then showed (2026-12-13; no real model, no CI) is in "Observed on 2.5.1" below and
in `acceptance/phase1c-results.md`; where it contradicts the docs, the observation wins. The open items are rows in
`acceptance/phase1c.md` step 0, ids `oc-*`.

## Version warning

The docs now describe OpenCode V2. The GitHub page still says "These are the docs for OpenCode V1. The latest docs, for
OpenCode V2, are at https://opencode.ai/docs/llms.txt". The permissions page says V2 uses `permissions`, `shell` and
`subagent` where V1 used `permission`, `bash` and `task`. The V1 migration page was not read. The adapter targets V2 and
requires the owner to pin an exact version.

## Install

- npm: `npm install -g @opencode/cli`; a postinstall script selects the native binary. The package `opencode-ai` is not
  mentioned. Version pin syntax for npm: not documented (a Docker tag example `ghcr.io/anomalyco/opencode:2.0.0` exists).
- Also documented: a curl installer, Bun, pnpm, Yarn, Homebrew, standalone binaries, Docker. Windows package managers are
  not supported.

## CLI

- `opencode run` "submits a prompt without opening the interactive interface. It is designed for scripts, CI jobs, and
  other workflows". Example: `opencode run "Explain this repository"`.
- Not documented: any `run` flag, a model flag, a JSON output flag or event schema, a turn or budget limit, a working
  directory flag for `run`, how approval requests are answered when non-interactive (only: "Non-interactive clients must
  decide how to handle approval requests; configured `deny` rules always remain enforced"), how cost is printed.
- "By default, OpenCode discovers or starts one shared background server for your user account." `--standalone` runs a
  private server. `opencode service set disabled true` "stops the running service and makes private servers the default
  for CLI commands".

## Configuration

- Files: `opencode.json` or `opencode.jsonc` in the project, in `.opencode/`, or `~/.config/opencode/`. System
  (managed) config: `/etc/opencode` on Linux. "Managed settings have the highest precedence, so users and projects cannot
  override the values they set." The page lists the order as global, project, nested project, then `/etc/opencode`
  ("The system config overrides all of them"). Whether arrays such as `permissions` are merged or replaced across files:
  not documented. Observed on 2.5.1: merged, and /etc is probably the lowest precedence for `permissions` (below).
- `{env:NAME}` in a config is replaced by the variable, or by an empty string when it is not set.
- `update`: `"disable"` skips update checks (read from the global config only; "Project-level values are ignored").
  `snapshots: false` turns off filesystem snapshots. `model` is `provider/model`.
- Not documented on the pages read: `OPENCODE_CONFIG`, `OPENCODE_CONFIG_CONTENT`, `OPENCODE_PERMISSION`, any `share`
  setting, telemetry opt-out. Variables that are documented: `OPENCODE_DISABLE_PROJECT_CONFIG` (skip project AGENTS.md),
  `OPENCODE_DISABLE_CLAUDE_CODE_PROMPT` (skip CLAUDE.md), `OPENCODE_DISABLE_CLAUDE_CODE` (also skip `.claude` skills).

## Permissions and policies

- Rule shape: `{ "action": "shell", "resource": "git status *", "effect": "allow" }`; effects `allow`, `deny`, `ask`.
  "The last matching rule wins." "If no rule matches, OpenCode uses `ask`", yet the built-in base for every agent is
  `{ "action": "*", "resource": "*", "effect": "allow" }`; the page does not reconcile the two. "Agent rules are appended
  after global rules."
- `*` matches zero or more characters including `/`; `?` one character. "A shell pattern ending in ` *` also matches the
  command without arguments." Commands with `eval` or malformed syntax fail with a scanner error when a shell deny rule
  applies. "Directory inference from command text is best effort."
- Actions: `read`, `edit` (covers edit, write and patch; resource is the normalised path), `glob`, `grep`, `shell`,
  `subagent`, `skill`, `question`, `webfetch`, `websearch`, `external_directory` (default allowed), MCP tools.
- Policies ("binary, never prompt, and only ever tighten"): statements such as
  `{ "action": "tool.use", "resource": "shell:git push *", "effect": "deny" }`, last match wins, nothing matching is
  allowed, a denied check fails with "Blocked by configuration policy". A repository cannot re-enable what a global or
  system policy denies. Invalid statements are dropped with a warning in the server log.

## Providers

- Model ids are `provider/model` (for example `openrouter/anthropic/claude-sonnet-5.5`).
- OpenRouter: "Provide `OPENROUTER_API_KEY` to the OpenCode server". Anthropic: examples use `{env:ANTHROPIC_API_KEY}`
  and `ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}`; whether it is read by default is not stated. OpenAI: no
  variable named. OpenCode account or console key: "connect your OpenCode account" through `/connect`; no environment
  variable is named.
- Custom OpenAI-compatible provider: `"package": "@opencode/ai/providers/openai-compatible"`, `"settings": { "baseURL": ... }`,
  `"env": ["ACME_API_KEY"]` ("Ordered environment variable names that can provide the credential"), `"models": { id: { "name": ... } }`;
  the Ollama example sets `"apiKey": "{env:OLLAMA_API_KEY}"` under settings.

## Instructions, skills, agents

- `AGENTS.md` is loaded from the workspace toward the home directory; where a directory has none, `CLAUDE.md` is read.
- Skills are found in `.opencode/skills`, `.claude/skills`, `.agents/skills` (project) and the matching global
  directories. Frontmatter: `name`, `description`, `metadata`, `disable-model-invocation`.
- Agents: `.opencode/agents/<name>.md` with frontmatter `description`, `mode` (`primary`, `subagent`, `all`), `model`,
  `permissions`, `steps`, `hidden`. `steps` is "a positive maximum number of model steps" for that agent: the only turn
  limit documented. The Markdown body is the system prompt. `experimental.subagent_depth` defaults to 1.

## CI

The GitHub page documents an Action (`anomalyco/opencode/github@latest`) driven by comments, not a plain headless
command; it is not used by this factory.

## Observed on 2.5.1

A probe of `@opencode/cli` 2.5.1 on Linux (2026-12-13) with a local OpenAI-compatible mock model, a scratch repository,
a fresh HOME and the network cut to loopback (`acceptance/phase1c-results.md`, rows 0.1 to 0.16). No real model and no CI.

- Keys and rules: every key the adapter renders loads without a warning. 2.5.1 is not strict: an unknown key or action
  is ignored silently, a malformed effect or enum value is dropped with a WARN that only `--print-logs` shows. The schema
  has `share: manual|auto|disabled`; the adapter sets `disabled`.
- Rules: the built-in `{*,*,allow}` base comes before the config rules, so the leading deny-all wins (last match wins).
  An unlisted command is refused at once in `run` (no `ask` prompt). A shell line is split into commands (`;`, `&&`,
  pipes, `$( )`, newlines) that must each be allowed. Each command is matched by its RAW text, quotes and redirections
  included, and patterns know only `*` and `?`: so `git status *` also allowed `git status > factory.yaml`, which wrote
  past every edit deny (fixed: the adapter now refuses any command holding a `>` outside one quoted-text shape).
- The `edit` resource is the worktree-relative path even for an absolute input; `**/X` does not match a top-level `X`, so
  both forms are needed. Permissions expand `~`; policies do not (`read:~/.ssh/**` never matched; the adapter now writes
  `**/.ssh/**`).
- Policies (`tool.use` with `shell:<pattern>`, `edit:<path>`, `read:<path>`; `provider.use` with a provider id) refuse
  with "Blocked by configuration policy" and are the only layer a repository cannot loosen.
- Merging: `permissions` of all config files are concatenated, global before project, so a later file's rule wins. The
  shipped code orders the documents /etc, global, project, which probably makes /etc the LOWEST precedence for
  `permissions` and the highest for `policies` (not run: needs sudo). An agent file's own `permissions` (a repository
  `.opencode/agents/*.md`, or a `build.md` that replaces the default agent) come after all of them. So only policies
  bind against the repository; the workflow's protected-path guard is the control for the rest. A nested
  `sub/opencode.json` or `sub/.opencode/agents` is not loaded from the root, but discovery walks UP from the start
  directory, so an `opencode.json` in a parent of the checkout would be.
- Instructions: `AGENTS.md` is read, and skills load from `.opencode/skills`, `.claude/skills` and `.agents/skills`.
- CLI: `run` has `--format json`, `--model provider/model#variant`, `--standalone`, `--auto`, `--agent`. Without
  `--standalone` a `run` attaches to a shared background service if one exists (started for example by `debug config`)
  and runs with THAT service's environment; `opencode service set disabled true` or `--standalone` prevent it.
- Models: with the model only in the config, an unknown model or provider id silently fell back to another model, first
  OpenCode's free hosted models on opencode.ai (a real session was sent there once during the probe). A `provider.use`
  policy pair keeps the fallback inside the allowed provider; `--model` on the command line turns an unknown id into a
  failed run (exit 1, `provider.no-route`). A fresh HOME fetches the models catalog from `models.opencode.ai`;
  `OPENCODE_DISABLE_MODELS_FETCH=1` stops it (a catalog is bundled) and `OPENCODE_DISABLE_FREE_MODELS=1` hides the free
  hosted models.
- Output (`--format json`): JSON lines `step_start`, `tool_use`, `text`, `step_finish` (with `part.cost` in USD and
  `part.tokens`), `background_wait`, `retry` (one retried request, with an `error` object) and `error` (the failure,
  exit 1). A refused tool call is a `tool_use` with `part.state.status: "error"`, exit 0.

## Open items

Each is a step-0 row in `acceptance/phase1c.md` and a tag in `src/harness/opencode.ts`. The other items of the first
list were confirmed on 2.5.1 with a local mock model (above) and are closed.

1. `oc-managed-dir`: `/etc/opencode`, written with `sudo`: documented as the highest precedence, probably the lowest for
   `permissions` (not run).
2. `oc-update-scope`: `update: "disable"` is documented as read from the global config only; that 2.5.1 honours it is
   unproven (no update traffic was seen either way).
3. `oc-provider-env`: `ANTHROPIC_API_KEY` and `OPENROUTER_API_KEY` read without a `providers` block (needs a real key).
4. `oc-credential-vars`: the credential variables for `opencode-key` and `copilot-licence`, which the docs do not name.
5. `oc-config-content`: `OPENCODE_CONFIG_CONTENT` (inline config, undocumented) is read and its `git push` deny beats an
   allow in the installed `opencode.json`; used for local runs (not run).
6. `oc-selftest-output`: the output of `opencode debug config --standalone --print-logs --log-level warn` is one JSON
   object with `permissions` and `policies`, and its log lines are separate; the D7 self-test parses it (not run).
