# Claude Code harness research (official docs)

Retrieved: 2026-12-09. Every fact below carries its source URL and that date.
Items marked **UNVERIFIED** could not be confirmed from official docs.
Local build observed on 2026-12-09: `claude --version` printed `2.1.319 (Claude Code)`.

Doc URL shorthand used in tables (full URLs):
- headless = https://code.claude.com/docs/en/headless.md
- cli = https://code.claude.com/docs/en/cli-reference.md
- hooks = https://code.claude.com/docs/en/hooks.md
- hooks-guide = https://code.claude.com/docs/en/hooks-guide.md
- settings-ref = https://code.claude.com/docs/en/settings-reference.md
- settings = https://code.claude.com/docs/en/settings.md
- skills = https://code.claude.com/docs/en/skills.md
- subagents = https://code.claude.com/docs/en/sub-agents.md
- memory = https://code.claude.com/docs/en/memory.md
- advisor = https://code.claude.com/docs/en/advisor.md
- commands = https://code.claude.com/docs/en/commands.md
- gha = https://code.claude.com/docs/en/github-actions.md
- plugin-create = https://code.claude.com/docs/en/plugins/create.md
- plugin-manifest = https://code.claude.com/docs/en/plugins/manifest-reference.md
- plugin-install = https://code.claude.com/docs/en/plugins/install.md
- plugin-publish = https://code.claude.com/docs/en/plugins/publish.md
- plugin-loading = https://code.claude.com/docs/en/plugins/loading.md
- cost = https://code.claude.com/docs/en/agent-sdk/cost-tracking.md
- ts-sdk = https://code.claude.com/docs/en/agent-sdk/typescript.md

---

## 1. Headless / CI invocation

| Fact | Value | Source | Date |
|---|---|---|---|
| Non-interactive command | `claude -p "<prompt>"` (or `--print`). Exit 0 on success, non-zero on failure. Invalid flag errors go to stderr before the run starts. | headless; cli | 2026-12-09 |
| Output format flag | `--output-format text` (default), `json`, `stream-json`. `stream-json` needs `--verbose` (and `--include-partial-messages` for token deltas). | headless; cli | 2026-12-09 |
| Result fields (`json`) | Single JSON object with `result` (final text), `session_id`, cost and usage metadata. Fields confirmed: `type`, `subtype` (`success`, `error_max_turns`, `error_during_execution`, `error_max_budget_usd`, `error_max_structured_output_retries`), `is_error`, `session_id`, `uuid`, `duration_ms`, `duration_api_ms`, `num_turns`, `result` (success only), `errors` (error only), `stop_reason`, `total_cost_usd`, `usage`, `modelUsage`, `permission_denials`, optional `structured_output`. The field list comes from the TypeScript SDK `SDKResultMessage` type; that the CLI `--output-format json` emits this exact object is **UNVERIFIED** (the headless page confirms only `result`, `session_id`, `total_cost_usd`). | headless; cost; ts-sdk | 2026-12-09 |
| Cost field | `total_cost_usd` (number, USD). It is a **client-side estimate**, not billing data. Read it from the final result object. | headless; cost | 2026-12-09 |
| Structured output | `--json-schema '<schema>'` (with `--output-format json`) puts validated data in `structured_output`. Check the field exists before use. | cli; headless | 2026-12-09 |
| Model | `--model <alias or full ID>`, e.g. `--model sonnet`, `opus`, `haiku`, `fable`, or `claude-sonnet-5`. Overrides the `model` setting and `ANTHROPIC_MODEL`. | cli | 2026-12-09 |
| Restrict/auto-approve tools | `--allowedTools "Read,Edit,Bash"` auto-approves listed tools (does not remove others). `--disallowedTools "Edit"` removes or denies tools. `--tools` restricts which tools are available. | headless; cli | 2026-12-09 |
| Permission mode for CI | `--permission-mode <default\|acceptEdits\|plan\|auto\|dontAsk\|bypassPermissions\|manual>`. `dontAsk` denies every call that would otherwise prompt ("locked-down CI"). With v2.1.302+, `-p` runs start in Manual mode when nothing sets a mode, so unapproved prompts are denied. | cli; headless | 2026-12-09 |
| Unattended runs | `--permission-prompts none` (v2.1.259+): anything that would prompt is denied instead of waiting. Pair with `--permission-mode auto` for classifier-reviewed runs. | headless | 2026-12-09 |
| Max turns | `--max-turns <n>` (print mode only). No limit by default. | cli | 2026-12-09 |
| Spend cap | `--max-budget-usd <amount>` (print mode only). Checked against the client-side estimate. | cli | 2026-12-09 |
| API key env var | `ANTHROPIC_API_KEY`. Required in `--bare` mode (bare never reads OAuth or keychain). In GitHub Actions, the secret is passed as the action input `anthropic_api_key: ${{ secrets.ANTHROPIC_API_KEY }}`; an OAuth alternative is `CLAUDE_CODE_OAUTH_TOKEN` (generated with `claude setup-token`). | headless; gha | 2026-12-09 |
| Bare mode | `--bare`: skips auto-discovery of hooks, skills, commands, subagents, MCP servers, auto memory and CLAUDE.md. Recommended for scripted/SDK calls that do not need hooks. Documented as "will become the default for -p in a future release." | headless; cli | 2026-12-09 |
| Piped input | `cat file \| claude -p "..."`. Stdin capped at 10MB. | headless | 2026-12-09 |
| Continue / resume | `--continue` (or `-c`), `--resume <session_id>` (or `-r`). Capture `session_id` from json output with `jq -r '.session_id'`. | headless; cli | 2026-12-09 |
| Exit on SIGTERM | Exit code 143. SIGINT ends the turn cleanly. | headless | 2026-12-09 |

Minimal CI line (from docs, adapted):
```
ANTHROPIC_API_KEY=... claude -p "<task>" --output-format json --model sonnet \
  --allowedTools "Read,Edit,Bash(git diff *)" --permission-mode dontAsk --max-turns 20 --max-budget-usd 5
```
Flags above are each documented in cli or headless; the combination is not a documented example.

---

## 2. Shipping customisation to users

### 2a. Project files (committed to the repo)

| Item | Fact | Source | Date |
|---|---|---|---|
| Project skills | `.claude/skills/<name>/SKILL.md`. Frontmatter: `name`, `description` (recommended), `when_to_use`, `disable-model-invocation`, `user-invocable`, `allowed-tools`, `model`, `effort`, `context: fork`, `agent`, `hooks`, `paths`, `shell`, and others. Loaded from the working directory and parent directories up to the repo root. | skills | 2026-12-09 |
| Project subagents | `.claude/agents/*.md`. Required: `name`, `description`. Fields include `tools`, `disallowedTools`, `model` (`sonnet`, `opus`, `haiku`, `fable`, full ID, or `inherit`), `permissionMode`, `maxTurns`, `skills`, `mcpServers`, `hooks`, `memory`, `effort`, `isolation`. Unknown fields are ignored. Name conflicts: managed > `--agents` flag > project > user > plugin. | subagents | 2026-12-09 |
| Project settings | `.claude/settings.json` is shared (commit it). `.claude/settings.local.json` is personal (gitignored). `~/.claude/settings.json` is user-level. Precedence: managed > command line (`--settings`) > local > project > user. Lists (for example `permissions.allow`) merge across files. | settings; settings-ref | 2026-12-09 |
| Hooks in project settings | Defined under `hooks` in `.claude/settings.json`. Under `-p` without `--bare`, project hooks run **even in a folder you have never trusted** (the docs call this out as a warning). | headless; hooks | 2026-12-09 |
| CLAUDE.md | `./CLAUDE.md` or `./.claude/CLAUDE.md` (project, shared). `~/.claude/CLAUDE.md` (user). `./CLAUDE.local.md` (personal, add to `.gitignore`). Loaded from the working directory and parent directories at launch; subdirectory files load on demand. Concatenated, not overriding. | memory | 2026-12-09 |
| AGENTS.md | Claude reads `AGENTS.md` **only when no CLAUDE.md or CLAUDE.local.md exists in the working directory or above**. If both exist, only CLAUDE.md is read unless `claudeMdExcludes`/config changes it. Import from a CLAUDE.md with `@AGENTS.md` to share one file. Direct reading requires v2.1.277+. Setting `Project instructions` = `claude-md-and-agents-md` reads both. | memory | 2026-12-09 |
| CLAUDE.md in `-p` | Skipped under `--bare`. Loaded in a normal `-p` run. | headless | 2026-12-09 |
| Skill in `-p` | Start the prompt with `/skill-name`. Only the first skill in a stacked command loads. | commands; skills | 2026-12-09 |

### 2b. Plugin packaging

| Item | Fact | Source | Date |
|---|---|---|---|
| Manifest location | `.claude-plugin/plugin.json`. Only `plugin.json` goes inside `.claude-plugin/`. The manifest is optional. | plugin-create; plugin-manifest | 2026-12-09 |
| Manifest fields | `name` (required, kebab-case, namespaces all components). Optional: `displayName`, `version` (setting it pins users to that version until bumped), `description`, `author` (`name` required, `email`, `url`), `homepage`, `repository`, `license`, `keywords`, `defaultEnabled` (default true), `engines` (`{"claude-code": "<semver range>"}`, v2.1.323+), `dependencies`, `userConfig`, `skills`, `commands`, `agents`, `hooks`, `mcpServers`, `lspServers`, `outputStyles`, `experimental`. Unknown top-level keys are stripped with a warning. | plugin-manifest | 2026-12-09 |
| Layout (plugin root) | `skills/<name>/SKILL.md`, `agents/*.md`, `hooks/hooks.json` (top-level `"hooks"` key wrapping the event map), `.mcp.json`, `commands/` (older form), `bin/` (added to Bash PATH), `output-styles/`, `monitors/monitors.json`. Components placed inside `.claude-plugin/` do not load. `CLAUDE.md` at plugin root is **not** loaded as context; put instructions in a skill. | plugin-manifest; plugin-create | 2026-12-09 |
| Plugin skill naming | Invoked as `/<plugin-name>:<skill>`. | plugin-create; skills | 2026-12-09 |
| Plugin subagent naming and limits | Loaded as `<plugin>:<agent>`. Plugin subagents **ignore** `hooks`, `mcpServers`, and `permissionMode` frontmatter. | subagents | 2026-12-09 |
| Marketplace file | `.claude-plugin/marketplace.json` in a git repo: `name`, `owner: {name}`, `plugins: [{name, source}]`. `source: "./"` points at the repo root for a single-plugin repo. | plugin-publish | 2026-12-09 |
| Marketplace sources | `owner/repo` (GitHub), a git URL, a local path, or an `https://` marketplace.json URL. `#ref` pins a branch or tag, e.g. `your-org/plugins#v1.2.0`. | plugin-install | 2026-12-09 |
| Adding and installing | `claude plugin marketplace add <source>`; `claude plugin install <name>@<marketplace> [--scope project\|local\|user]`; `claude plugin update <name>@<marketplace>`. In a session: `/plugin install <name> --marketplace <source>` (v2.1.275+). | plugin-install; plugin-publish | 2026-12-09 |
| Pinning (plugin) | Version resolution order: manifest `version` first, then marketplace entry `version`, then the source (git commit SHA shortened to 12 chars for github/url/git-subdir). Setting `version` pins until bumped; omitting it tracks commits. | plugin-loading; plugin-publish | 2026-12-09 |
| Pinning (marketplace) | `#ref` in the marketplace source pins a branch or tag. Tag releases with `claude plugin tag` (creates `{name}--v{version}`). | plugin-install; plugin-publish | 2026-12-09 |
| `enabledPlugins` | Key format `"<name>@<marketplace>": true` (enable) or `false` (disable). Scopes: user, project (`.claude/settings.json`), local, managed. | plugin-loading; settings | 2026-12-09 |
| `extraKnownMarketplaces` | Exists in settings files ("Register marketplaces for a repository or an organization"). Exact JSON shape: **UNVERIFIED**. | settings-ref (index only) | 2026-12-09 |
| Repo-declared plugins need trust | `extraKnownMarketplaces` and `enabledPlugins` from a repo apply only after each user trusts the folder. A project-enabled plugin does **not** install itself on a collaborator's machine; each collaborator runs `claude plugin install <name>@<marketplace> --scope project` once per clone. | settings-ref; plugin-loading; plugin-install | 2026-12-09 |
| Cloud sessions | A cloud session does not add marketplaces a repo declares under `extraKnownMarketplaces`. | plugin-loading | 2026-12-09 |
| Testing a plugin | `claude --plugin-dir ./my-plugin` (session only). `claude plugin validate <path>` (`--strict` fails on warnings). `/reload-plugins` in session. | plugin-create; plugin-publish | 2026-12-09 |

Recommendation (from the docs' own stated use cases):

- **Installing into a CLIENT repo:** Prefer a **plugin in a git-hosted marketplace**, with the client repo's committed `.claude/settings.json` declaring `extraKnownMarketplaces` and `enabledPlugins`. Reasons from the docs: plugins are for sharing across projects and for versioned releases (plugin-create, "Decide when to use a plugin"); the marketplace `#ref` and `version` give a pin; updates arrive via `claude plugin update`. Caveat: the repo file does not install the plugin on each machine, so each collaborator needs one install command. Use **plain project files** (`.claude/skills`, `.claude/agents`, `.claude/settings.json`) only when the customisation serves one repo and you want zero install steps. Plain files have no version pin, and their hooks run under `-p` even in untrusted folders.
- **Consultant's own distribution (reused across clients):** Use a **plugin plus your own marketplace** in your git repo, with a tag per release and `version` set in `plugin.json` for an explicit pin. The docs describe this as the route for "install in several projects, or publish versioned releases" (plugin-publish, "Choose how to distribute").

---

## 3. Advisor tool

| Item | Fact | Source | Date |
|---|---|---|---|
| Commands | `/advisor` (picker), `/advisor <fable\|opus\|sonnet\|model-id>`, `/advisor off`. Saves the choice to `advisorModel` in user settings. | advisor; commands | 2026-12-09 |
| `/advisor` in `-p` | Works in non-interactive mode, the Agent SDK, the desktop app, and Remote Control. Requires Claude Code **v2.1.260** or later. This is the minimum for the **command**, as the user stated. | advisor | 2026-12-09 |
| `advisorModel` setting | Key `"advisorModel"`, string. Valid in any settings file (`~/.claude/settings.json`, `.claude/settings.json`, `.claude/settings.local.json`, managed). Values: `fable`, `opus`, `sonnet` (aliases) or a full model ID. Default: unset (advisor off). | settings-ref; advisor | 2026-12-09 |
| Minimum version for the setting | Stated on the advisor page as **v2.1.300** for Claude Platform on AWS and Claude Models on Google Cloud (Anthropic managed). No general minimum for `advisorModel` on other providers is given. The user's "v2.1.260" matches the `/advisor` **command** in `-p`, not the setting. | advisor | 2026-12-09 |
| `--advisor <model>` flag | Per-session override of `advisorModel`. Accepted but not listed in `claude --help`. | advisor; cli | 2026-12-09 |
| Disable env var | `CLAUDE_CODE_DISABLE_ADVISOR_TOOL=1`. The `/advisor` command becomes unavailable, `advisorModel` is ignored, and `--advisor` has no effect. The setting cannot turn it back on. | advisor | 2026-12-09 |
| Ranking rule | "An advisor must rank at or above your session's main model." A table of accepted pairings is given. Examples: Haiku 4.5 main accepts Fable, Opus, Sonnet, Haiku 5.5; Opus 5 or Opus 5.5 main accepts Fable and Opus 5 or later only. If Claude Code attaches an advisor the API refuses, it resends without the advisor. | advisor | 2026-12-09 |
| Provider limits | Works on the Anthropic API, Claude Platform on AWS, and Claude Models on Google Cloud (Anthropic managed). **Not** on Amazon Bedrock, Google Cloud's Agent Platform, or Microsoft Foundry. The setting has no effect on Bedrock. Experimental. Needs a feature flag fetch unless on those two managed platforms. | advisor | 2026-12-09 |
| Turn off for a session | `/advisor off`. | advisor | 2026-12-09 |

---

## 4. Hooks

| Item | Fact | Source | Date |
|---|---|---|---|
| Event names (34) | `SessionStart`, `Setup`, `UserPromptSubmit`, `UserPromptExpansion`, `PreSkillShellCommand`, `PreToolUse`, `PermissionRequest`, `PermissionDenied`, `PostToolUse`, `PostToolUseFailure`, `PostToolBatch`, `Notification`, `MessageDisplay`, `SubagentStart`, `SubagentStop`, `TaskCreated`, `TaskCompleted`, `Stop`, `StopFailure`, `TeammateIdle`, `InstructionsLoaded`, `ConfigChange`, `CwdChanged`, `DirectoryAdded`, `FileChanged`, `WorktreeCreate`, `WorktreeRemove`, `PreCompact`, `PostCompact`, `PreModelSwitch`, `PostModelSwitch`, `Elicitation`, `ElicitationResult`, `SessionEnd` | hooks | 2026-12-09 |
| Config shape | `{"hooks": {"<Event>": [{"matcher": "<tool name or pattern>", "hooks": [{"type": "command", "command": "<path>", "if": "<permission rule>", "timeout": 30}]}]}}`. Handler `type`: `command`, `http`, `mcp_tool`, `prompt`, `agent`. Command fields: `command`, optional `args` (exec form), `if`, `timeout`, `statusMessage`, `once`, `async`, `shell`, `onFailure`. | hooks | 2026-12-09 |
| Where configured | `~/.claude/settings.json`, `.claude/settings.json`, `.claude/settings.local.json`, managed settings, plugin `hooks/hooks.json`, skill or subagent frontmatter. | hooks | 2026-12-09 |
| Block with exit code 2 | Exit 2 is a blocking error on events that support blocking. Stderr is fed back as the reason. `PreToolUse` blocks the call; `UserPromptSubmit` rejects the prompt; `Stop` keeps Claude working. On non-blocking events (`PostToolUse`) the action has already happened. Exit 0 = success (stdout JSON parsed if it is one object). Other codes = non-blocking error, unless `"onFailure": "block"` (v2.1.295+). | hooks | 2026-12-09 |
| Block with JSON | `hookSpecificOutput` requires `hookEventName`. For `PreToolUse`: `{"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny", "permissionDecisionReason": "..."}}`. Universal: `continue` (false stops Claude; on PreToolUse, pair with `permissionDecision: "deny"` to block), `stopReason`, `systemMessage`. Top-level `decision` and `reason` apply to `UserPromptSubmit`, `UserPromptExpansion`, `PostToolUse`, `PostToolUseFailure`, `PostToolBatch`, `Stop`, `SubagentStop`, `ConfigChange`, `PreCompact`. `"ask"` as a `permissionDecision` value: **UNVERIFIED** (not in the portion read). | hooks | 2026-12-09 |
| Headless (`-p`) | **Yes, hooks run in `-p` mode** unless `--bare` is passed. Under `--bare`, auto-discovered hooks (settings files), hooks passed via `--settings`, plugin hooks loaded by flag, and SDK hook callbacks do not run. `--settings '{"disableAllHooks": true}'` disables hooks for one run. | headless; hooks; cli | 2026-12-09 |
| Plugin hooks | Ship in `hooks/hooks.json` (wrapped in `"hooks"` key). Merge with any `hooks` declared in the manifest. Use `${CLAUDE_PLUGIN_ROOT}` for script paths. | plugin-manifest; plugin-create | 2026-12-09 |

---

## 5. Slash commands in headless `-p` mode

| Command | Type (per docs) | Usable with `-p`? | Source | Date |
|---|---|---|---|---|
| `/code-review` | Skill (bundled); alias `/review` | Partly verified: the GitHub Action runs `/code-review:code-review --comment ...` in non-interactive automation mode, so the skill is invocable without a terminal. A direct `claude -p "/code-review"` run is **UNVERIFIED** as a documented example. | commands; gha | 2026-12-09 |
| `/security-review` | Built-in command (commands page lists it; "needs an origin remote") | **UNVERIFIED**. The headless page says built-in commands that run only in the terminal are unavailable; this command's availability is not stated. | commands; headless | 2026-12-09 |
| `/simplify` | Skill (bundled) | **UNVERIFIED** specifically. Bundled skills are invoked as `/<skill>`, and the headless rule says user-invoked skills work with `/skill-name` as the prompt. | commands; headless | 2026-12-09 |
| `/ship` | Skill (bundled); commits, pushes, opens PR, then watches the PR "in this session" | **UNVERIFIED**. Its watch is described as session-bound, so treat it as interactive-only until confirmed. | commands | 2026-12-09 |
| `/steward` | Skill (bundled); watches a PR "in this session" | **UNVERIFIED** for the same reason as `/ship`. | commands | 2026-12-09 |
| `/advisor` | Built-in | **Yes** (v2.1.260+). | advisor | 2026-12-09 |
| `/config key=value` | Built-in | Yes (`/config verbose=true` form works in `-p`). | commands | 2026-12-09 |

General rule (headless): user-invoked skills and custom commands work when the prompt starts with `/skill-name`. Built-in commands that exist only in the terminal UI (for example `/login`) are not available. `/plugin` does not run in `-p`; installed plugins still load.

---

## 6. Version check

| Item | Fact | Source | Date |
|---|---|---|---|
| Command | `claude --version` or `claude -v` ("Output the version number"). | cli | 2026-12-09 |
| Output format | Docs do not show the exact output string. Local observation on 2026-12-09: `2.1.319 (Claude Code)`. The `(Claude Code)` suffix is **UNVERIFIED** against docs. | cli (flag only); local run | 2026-12-09 |
| Update | `claude update`; install a specific version with `claude install <version>`. | cli | 2026-12-09 |

---

## Open items / gaps

- `extraKnownMarketplaces` exact JSON shape: UNVERIFIED (index only; not in fetched sections). Check https://code.claude.com/docs/en/settings-reference.md for the entry.
- `"ask"` value for `permissionDecision` in hook output: UNVERIFIED.
- Headless `/ship`, `/steward`, `/simplify`, `/security-review` behavior: UNVERIFIED.
- CLI `--output-format json` exact object: UNVERIFIED beyond `result`, `session_id`, `total_cost_usd` (confirmed by headless/cost pages).
- Version check output format string: UNVERIFIED against docs.
- `--disallowedTools` argument separator: UNVERIFIED. The docs example shows space-separated quoted rules; the adapter emits ONE comma-joined element, consistent with `--allowedTools`. The workflow's protected-path guard is the backstop.
- `Read(//proc/**)` deny actually blocking `/proc/self/environ`: UNVERIFIED (emitted as a best-effort deny).
- Hook `timeout` units and `stop_hook_active` field: UNVERIFIED.
- Exact-match semantics of the allow rule `Bash(git push origin HEAD)` (whether it blocks `git push --force origin HEAD`): UNVERIFIED.
- Task 15 precondition: client default-branch protection must block direct pushes, because `git push origin HEAD` plus checkout/commit could otherwise reach the default branch.

---

## Decisions

Recorded 2026-12-09 (controller rulings for Task 10).

- Install form: project files, not a plugin. The adapter emits `.claude/skills/<name>/SKILL.md`, `.claude/agents/<name>.md`, `.claude/settings.json` (hooks, plus `advisorModel` only when the advisor is enabled and a model is set), `CLAUDE.md` containing `@AGENTS.md` (documented import syntax, memory page), and `AGENTS.md`. Reason: vendored in the client repo, reviewable in PRs, no install step or external fetch in CI.
- Hooks: `Stop` -> `node .factory/factory.mjs hook stop`; `PreToolUse` (matcher `Bash`, scoped by `if: Bash(node .factory/factory.mjs deploy *)`) -> `node .factory/factory.mjs hook pre-deploy`, in the documented event -> matcher group -> hooks[{type, command}] shape. The `hook stop` / `hook pre-deploy` subcommands are implemented in Task 13. A missing hook command exits 127, which is non-blocking, so until Task 13 ships the gate is silently absent: the installer must not ship before then.
- `minVersion` is 2.1.300 (docs version for the `advisorModel` setting), not 2.1.260 (the `/advisor` command).
- Headless does not pass `--bare` (it would skip hooks, skills, agents and CLAUDE.md). Uses `--permission-mode dontAsk` with an explicit `--allowedTools` list, `--max-turns` and `--max-budget-usd`. No secret is placed in the adapter env; the CI workflow supplies `ANTHROPIC_API_KEY`.
- `total_cost_usd` and the top-level result shape are confirmed by a real 2.1.319 error run (fixture `claude-run-real-error.json`); a successful-run value was seen in the 2026-12-11 trial (`acceptance/phase1-results.md`).

---

## Hook contract (implemented in Task 13)

- `node .factory/factory.mjs hook stop` and `... hook pre-deploy` read the hook JSON from stdin.
- Exit code 2 with a stderr message blocks; exit 0 allows. Exit 1 is NON-blocking per the docs (section 4), so the contract must use 2.
- `hook stop` honours `stop_hook_active` when present (UNVERIFIED in the docs: the field is not confirmed there) AND allows the stop after 2 blocks per change, using a counter file in the evidence dir, so it can never loop.
- `hook pre-deploy` is scoped by the hook `if` field to `Bash(node .factory/factory.mjs deploy *)`, so it does not run on other Bash calls.
- Hook `timeout`: the config shape shows `"timeout": 30` but the units are not documented (UNVERIFIED); it is omitted from the emitted settings.
- CI install line `npm install -g @anthropic-ai/claude-code@2.1.354` (used by the workflow renderer's `ciSetup`): the npm package name and the version are **UNVERIFIED** against official docs in this repo; 2.1.319 is only the version observed locally on 2026-12-09. Confirm before shipping.

## Verified 2026-12-09: permission-rule path syntax (deny rules)

Source: https://code.claude.com/docs/en/permissions.md and https://code.claude.com/docs/en/cli-reference.md. Deny rules use gitignore-style paths; an `Edit(...)` deny applies to ALL built-in file-editing tools (Write, NotebookEdit); deny is evaluated before allow and an allow cannot override a deny. Patterns: `path` or `./path` relative to the cwd (a bare pattern matches at any depth in deny rules), `/path` anchored to the project root in project settings, `~/path` home, `//abs` absolute. Bash file writes (redirections, tee, sed) are only partly covered by Edit rules per the docs. The adapter emits the deny list via `--disallowedTools` (see `src/harness/claude-code.ts`).
