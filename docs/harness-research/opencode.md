# OpenCode: what the official documentation says

Retrieved 2026-12-11 from opencode.ai/docs (pages: index, cli, config, permissions, policies, providers, rules, skills,
agents, github). Only what the pages state is recorded; "not documented" means the page read did not say. Nothing here
has been run. The open items are rows in `acceptance/phase1c.md` step 0, ids `oc-*`.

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
  not documented.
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

## Open items

Each is a step-0 row in `acceptance/phase1c.md` and a tag in `src/harness/opencode.ts`. Nothing here has been run.

1. `oc-v2-schema`: the V2 rule and key names (`permissions`, `shell`, `subagent`, `policies`, `update`, `snapshots`).
2. `oc-base-rule`: the built-in `{*,*,allow}` base against last-match-wins and the `ask` default.
3. `oc-edit-path-form`: whether the `edit` resource is a relative or an absolute path.
4. `oc-policy-syntax`: the `tool.use` policy form for `shell:` and `edit:` resources.
5. `oc-merge`: whether `permissions` arrays merge or replace across config files.
6. `oc-managed-dir`: `/etc/opencode` as the highest-precedence config, written with `sudo`.
7. `oc-update-scope`: `update: "disable"` is read from the global config only, so it may be ignored in `/etc/opencode`.
8. `oc-npm-pkg`: the package `@opencode/cli` and the `@<version>` pin.
9. `oc-service`: `opencode service set disabled true` and private servers.
10. `oc-run-flags`: `run --format json`; no documented model flag.
11. `oc-output-schema`: the JSON output schema, error shape and exit codes.
12. `oc-provider-env`: `ANTHROPIC_API_KEY` and `OPENROUTER_API_KEY` read without a `providers` block.
13. `oc-compat-provider`: the custom OpenAI-compatible provider shape.
14. `oc-credential-vars`: the credential variables for `opencode-key` and `copilot-licence`, which the docs do not name.

Note (not an item): no `share` opt-out and no telemetry opt-out are documented on the pages read, so neither is set.
