# GitHub Copilot CLI harness research

Retrieval date for every source below: **2026-12-09**. Anything not confirmed on an official page is marked **UNVERIFIED** and repeated in "Open items".
Doc abbreviations: PROG = https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-programmatic-reference ; REF = https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-command-reference (487k chars; only chars 0-300000 read) ; ACT = https://docs.github.com/en/copilot/how-tos/copilot-cli/use-copilot-cli-in-actions ; AUTO = https://docs.github.com/en/copilot/how-tos/copilot-cli/automate-copilot-cli/automate-with-actions ; README = https://github.com/github/copilot-cli

## 1. Headless / CI invocation

| Item | Finding | Source (2026-12-09) |
|---|---|---|
| Command | `copilot -p "<prompt>"` or `copilot --prompt "<prompt>"`; runs one prompt then exits | PROG; https://docs.github.com/en/copilot/how-tos/copilot-cli/automate-copilot-cli/run-cli-programmatically |
| Prompt via stdin | `echo "<prompt>" \| copilot` documented; piped input ignored if `-p` also given | run-cli-programmatically page above |
| Install | `npm install -g @github/copilot` (also curl script, brew, winget) | README; AUTO |
| Pin version | `npm install -g @github/copilot@VERSION`, then `--no-auto-update` or `COPILOT_AUTO_UPDATE=false`; install script accepts `VERSION="v0.0.369"` | PROG; README |
| Node requirement | Not stated on README or AUTO (AUTO uses actions/setup-node without version) | **UNVERIFIED** |
| Auth env var precedence | `COPILOT_GITHUB_TOKEN` > `GH_TOKEN` > `GITHUB_TOKEN` | PROG; REF |
| Token types | fine-grained PAT with "Copilot Requests" permission; OAuth tokens from Copilot CLI / GitHub CLI apps; classic `ghp_` PATs NOT supported | REF |
| Actions default token | Works: `permissions: copilot-requests: write` + `env: GITHUB_TOKEN: ${{ github.token }}`; org policy "Allow use of Copilot CLI billed to the organization" must be on (default on if CLI enabled); usage billed to the org; docs say org-owned repos. Client's own licence = use PAT in `COPILOT_GITHUB_TOKEN` instead | ACT; AUTO (PAT example); changelog https://github.blog/changelog/2026-07-02-copilot-cli-no-longer-needs-a-personal-access-token-in-github-actions/ (title only seen in search; body not fetched) |
| Tokens redacted | `GITHUB_TOKEN`, `COPILOT_GITHUB_TOKEN` redacted by default; `--secret-env-vars=VAR` redacts others | PROG |
| Output | `--output-format=text` (default) or `json` (JSONL, one object per line); `-s` = response only | PROG |
| JSONL event schema (non-workflow) | Not documented in PROG. SDK docs mention `session.shutdown` with `totalPremiumRequests`, `assistant.usage` with token counts, but not confirmed in CLI JSONL stream | **UNVERIFIED** (search result only) |
| Cost reporting | No documented USD cost field. `/usage` slash command shows per-model tokens and AI credits (interactive). Billing is AI credits / premium requests, not USD | REF (/usage row) ; **UNVERIFIED** for machine-readable cost in `-p` json |
| Exit codes (`-p`) | Nonzero if interrupted or model returns completely empty final response; 130 = Ctrl+C, 143 = SIGTERM. Other codes not documented | PROG |
| Model | `--model=MODEL` (e.g. `claude-haiku-4.5`, `gpt-5.3-codex`); precedence: agent `model-policy: required` > `--model` > agent model > `COPILOT_MODEL` > `model` in settings.json > default. `effortLevel` in settings.json | PROG |
| Turn/budget limits | No `--max-turns` / `--max-budget-usd` documented. Autopilot continuation exists (`--autopilot`); `--max-autopilot-continues` not found in read portion. `/limits set max-ai-credits VALUE` is an interactive soft per-response limit | REF; **UNVERIFIED** whether a CLI flag exists for limits |
| Other useful flags | `--no-ask-user`, `--add-dir=DIR`, `--agent=AGENT`, `--share=PATH`, `--no-auto-update`, `--trust-folder`, `--sandbox`/`--no-sandbox`, `--additional-mcp-config`, `--fleet`, `--attachment` | PROG; REF; https://docs.github.com/en/copilot/how-tos/cloud-and-local-sandboxes/using-local-sandboxing |
| Version check | `copilot version` subcommand listed; `/version` slash command shows version and checks updates. `copilot --version` and its output format not shown | REF; **UNVERIFIED** |
| Minimum version | ACT only says "recent version" for GITHUB_TOKEN support; no flag-by-flag minimums | ACT; **UNVERIFIED** |

Official CI example (AUTO): `copilot -p "<prompt>" --allow-tool='shell(git:*)' --allow-tool=write --no-ask-user`.
ACT warns: with `-p`, actions not pre-approved by `--allow-tool` are denied automatically (no prompt); direct invocation gives broad workflow-environment access, fork PRs especially risky.

## 2. Tool permissions

| Item | Finding | Source |
|---|---|---|
| Flags | `--allow-tool=T` (comma-separated list in one quoted string), `--deny-tool=T`, `--allow-all-tools`, `--allow-all-paths`, `--allow-all-urls`, `--allow-all`/`--yolo` (all three), `--available-tools=T` (restrict model to only these), `--excluded-tools=T`, `--allow-url`/`--deny-url`, `--assisted-approval` (model-based safety review, non-interactive only; env `COPILOT_ASSISTED_APPROVAL=true`), `--no-ask-user`, `--disallow-temp-dir`, `--add-dir` | PROG; https://docs.github.com/en/copilot/how-tos/set-up/configure-copilot-cli (fetched as how-tos/copilot-cli/set-up-copilot-cli/configure-copilot-cli) |
| Rule kinds | `shell`, `write`, `read`, `url`, `memory`, MCP server name | PROG |
| Rule syntax examples | `shell(git:*)` all git subcommands; `shell(npm test)` exact; `shell(git show:*)`; `write`; `write(README.md)` (matches paths ending `/README.md`); `url(github.com)`; `url(https://*.github.com)`; `url(https://docs.github.com/copilot/*)`; `github(create_issue)` (MCP tool) | PROG; ACT |
| Wildcards | Only for `shell` subcommands (`:*`) and `url` at host start / path end | PROG |
| Precedence | `--deny-tool` overrides `--allow-tool` and `--allow-all-tools`; deny-url over allow-url | configure-copilot-cli page above; PROG; REF |
| Path-scoped write deny (`.git/**`, `.github/workflows/**`, `.factory/**`) | `write(<path>)` is documented only as suffix match (`write(README.md)`). Glob/directory patterns for deny NOT documented. Do not rely on it | **UNVERIFIED**; mitigate with preToolUse hook (section 4) and/or OS sandbox deny paths and post-run `git diff` check |
| Allow-all required headless? | No. Unlisted actions are auto-denied in `-p` mode, so a narrow `--allow-tool` list works | ACT |
| Path access default | cwd, subdirs, temp dir; `--allow-all-paths` disables; shell path detection is heuristic | configure-copilot-cli page |
| Sandbox | OS-level local sandbox, public preview: `copilot --sandbox -p "..."`; `--no-sandbox`; setting `sandbox.enabled`; Linux needs `bwrap` >= 0.5.0 and `slirp4netns`; fails closed; fs deny paths and host allow/deny configurable (`/sandbox config`; key names not found); enterprise policy can force it | https://docs.github.com/en/copilot/how-tos/cloud-and-local-sandboxes/using-local-sandboxing ; https://docs.github.com/en/copilot/concepts/security-governance-and-network-settings/understanding-local-sandboxing (search snippet only) |
| Trust | `--trust-folder` trusts cwd hooks, workspace MCP servers, repo plugins for one new non-interactive session; grants no tool/path/URL permissions. Project extensions load only from trusted folders or `GITHUB_COPILOT_PROMPT_MODE_EXTENSIONS=true`. Permanently trusted dirs: `trustedFolders` in `~/.copilot/config.json` | PROG |

Suggested mapping from Claude adapter: `--allowedTools` -> `--allow-tool=...` ; `--disallowedTools` -> `--deny-tool=...` ; `--permission-mode dontAsk` -> `-p` plus `--no-ask-user` (no allow-all). Tool NAMES differ from Claude's (Bash/Edit/Read), so the allow-list must be translated.

## 3. Repository customisation files read by the CLI

| Kind | Paths | Source |
|---|---|---|
| Instructions | `.github/copilot-instructions.md`; `.github/instructions/**/*.instructions.md` (frontmatter `applyTo: "glob,glob"`; `excludeAgent: "cloud-agent"` skips CLI); `AGENTS.md`, `CLAUDE.md`, `.claude/CLAUDE.md`, `GEMINI.md` (root, cwd, intermediate and nested dirs); user `~/.copilot/copilot-instructions.md`, `~/.copilot/instructions/**`; extra dirs via `COPILOT_CUSTOM_INSTRUCTIONS_DIRS`. No general precedence defined between files. No env var to disable found | https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-custom-instructions |
| Skills | Project: `.github/skills/`, `.claude/skills/`, `.agents/skills/`; personal: `~/.copilot/skills`, `~/.agents/skills`. One subdir per skill, file exactly `SKILL.md`. Frontmatter: `name` (required, lowercase-hyphen), `description` (required), `license` (optional), `allowed-tools` (optional, pre-approves tools e.g. `shell`) | https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-skills |
| Custom agents | Project `.github/agents/`, user `~/.copilot/agents/`; `*.agent.md` or `*.md`; ID = filename sans extension (subdir joined by `--`). Frontmatter: `name`, `description` (required), `tools` (list or comma string; `["*"]`, `[]`), `model`, `model-policy: required`, `strict-tools-list`, `include-custom-instructions`, `target`, `disable-model-invocation`, `user-invocable`, `mcp-servers`, `metadata`. Body up to 30,000 chars. Headless: `copilot --agent <id-or-name> --prompt "..."`. Note `.claude/agents` is NOT listed for the CLI (only `/add-dir` text says agents load from `.github/`, `.claude/` in added dirs) | https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/create-custom-agents-for-cli ; https://docs.github.com/en/copilot/reference/custom-agents-configuration ; REF |
| Prompt files | Not researched for the CLI | **UNVERIFIED** |
| Settings | User `~/.copilot/settings.json` (or `$COPILOT_HOME`); repo `.github/copilot/settings.json`; local `.github/copilot/settings.local.json`. Keys seen: `model`, `effortLevel`, `allowedUrls`, `sandbox.enabled`, inline `hooks`, theme/sidebar. Repo `allowedTools`-style key not found. `~/.copilot/config.json` holds `trustedFolders` | REF; PROG; configure-copilot-cli page |
| MCP | User `~/.copilot/mcp-config.json`; project `.mcp.json` and `.github/mcp.json` (top-level `mcpServers`; entries `type` local/http, `command`,`args`,`url`,`env`,`headers`,`tools`); `.vscode/mcp.json` not read; built-in GitHub MCP server. Headless: workspace MCP loads only if folder trusted, or `GITHUB_COPILOT_PROMPT_MODE_WORKSPACE_MCP=true`; `--additional-mcp-config` per session | https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-mcp-servers ; REF |

## 4. Hooks (supported, CLI and cloud agent)

Source: https://docs.github.com/en/copilot/reference/hooks-configuration (2026-12-09)

- Locations (CLI): policy `/etc/github-copilot/policy.d/*.json`; repo `.github/hooks/*.json` plus inline `hooks` in `.github/copilot/settings.json`, `settings.local.json`, or `.claude/settings.json`; user `~/.copilot/hooks/*.json`; plugins. Cloud agent loads only `.github/hooks/*.json`.
- Shape: `{"version": 1, "hooks": { "<event>": [ {type: command|http|prompt, bash|powershell|command, (CLI) exec/args, timeoutSec (default 30), cwd, env, matcher regex} ] }}`. Exact nested layout of an entry beyond these fields not confirmed (**UNVERIFIED**; read the page before coding).
- Events: sessionStart, sessionEnd, userPromptSubmitted, userPromptTransformed, preToolUse, permissionRequest, postToolUse, postToolUseFailure, agentStop, subagentStart, subagentStop, errorOccurred, preCompact, notification. camelCase names give camelCase payload; PascalCase names give VS Code-compatible snake_case payload.
- Blocking: stdout JSON `permissionDecision` allow/deny/ask for preToolUse (any deny blocks); exit 0 parses stdout; **exit 2 = deny for preToolUse and permissionRequest** (warning for other events); preToolUse crash/non-zero fails closed; timeouts fail open; agentStop/subagentStop may return `"block"` to force another turn (CLI stops after 8 consecutive blocks).
- Headless: command hooks run in `-p`; `prompt` hooks do not fire in `-p`; `permissionRequest` intended for `-p`/CI. Repo hooks need workspace admission, so use `--trust-folder` (PROG) in CI. `ask` is denied in autopilot.
- Because `.claude/settings.json` hooks are read, existing Claude-style hooks MAY be reusable, but field/exit-code compatibility is **UNVERIFIED**.

## 5. Slash commands, MCP, advisor

- Skills explicit invocation by `/skill-name` in the prompt is documented generally (add-skills page); headless behaviour for slash commands in `-p` is not described. **UNVERIFIED**. Built-in interactive slash commands (`/model`, `/usage`, `/skills`) are not documented as usable in `-p`.
- `copilot skill` subcommand (list/add/remove/enable/disable) is for scripting (add-skills page). `copilot instruction list [--json]` lists loaded instruction sources (REF) - useful as a preflight check.
- `/advisor` equivalent: none found in the REF text read (the term did not appear in chars 100000-300000; 0-100000 slash list partial). Treat as **no / UNVERIFIED**. `--agent` with a different `model` is the nearest mechanism.

## 6. Cloud coding agent vs CLI

Source: https://docs.github.com/en/copilot/concepts/agents/cloud-agent/about-cloud-agent (2026-12-09)
- Cloud agent: delegated background agent started from github.com/copilot, issues/PR panel, Agents tab, automations; runs in GitHub-managed environment (GitHub Actions-based, 59-minute session cap, one repo; or cloud sandbox). Self-hosted runners supported only for Actions-based sessions. It is driven by assignment, not by our pipeline's step prompts.
- CLI: a client you run yourself (e.g. in our own job). **Use the CLI (`@github/copilot`) in our Actions job** (AUTO, ACT). Docs also recommend GitHub Agentic Workflows for most automation (ACT) - not evaluated here.
- Hooks differ: cloud agent honours only `bash`/`command` hooks, `ask` = deny (hooks page).

## Open items
1. Node.js minimum version for `@github/copilot` - **UNVERIFIED**.
2. `copilot --version` flag and output format (only `copilot version` / `/version` seen) - **UNVERIFIED**.
3. Minimum CLI version for each flag, and for GITHUB_TOKEN auth ("recent") - **UNVERIFIED**.
4. JSONL event schema for `--output-format json` in `-p` mode; whether it includes usage / premium requests / AI credits; a USD cost field is not documented - **UNVERIFIED**.
5. Turn/budget limits: any CLI flag (e.g. `--max-autopilot-continues`) - not found; REF chars 300000+ unread - **UNVERIFIED**.
6. Exit codes other than 130/143/empty-response nonzero (e.g. permission denial, auth failure, model error) - **UNVERIFIED**.
7. Path-scoped write deny syntax (`write(.git/**)` etc.) - **UNVERIFIED**; assume absent; enforce via preToolUse hook, sandbox deny paths, and post-run diff.
8. Exact hook entry JSON layout and whether Claude-style `.claude/settings.json` hooks are compatible - **UNVERIFIED**.
9. Slash-command (`/skill`) invocation in `-p` mode - **UNVERIFIED**; skill auto-selection by description is documented.
10. `.claude/agents/*.md` loading by the CLI and `.claude/skills` precedence vs `.github/skills` on name clash - **UNVERIFIED**.
11. Prompt files (`.prompt.md`) in CLI - **UNVERIFIED**.
12. Sandbox settings key names for filesystem deny paths (configuring-local-sandbox-settings page not fetched) - **UNVERIFIED**.
13. Whether GITHUB_TOKEN mode works with a client's own licence (docs state org-billed, org-owned repos; PAT in `COPILOT_GITHUB_TOKEN` is the safe path) - partially **UNVERIFIED**.
14. `/advisor` equivalent - none found; **UNVERIFIED** absence.

## Decisions

Recorded when the adapter was built (`src/harness/copilot.ts`, Task 19). Nothing marked UNVERIFIED above is relied on for security; the workflow's protected-path guard is the enforcement. Every open item above is a step-0 row in `acceptance/phase1b.md`.

1. **Invocation.** `copilot -p <prompt> --output-format json --no-ask-user --no-auto-update --allow-tool <comma-joined> --deny-tool <comma-joined> [--model M]`, env `COPILOT_AUTO_UPDATE=false`. The prompt is one argv element. Space-separated (not `=`) flag values and the single comma-joined argument are UNVERIFIED (docs show `--allow-tool=T`). `--trust-folder` is NOT passed: it would admit workspace hooks, MCP servers and plugins that the agent can write. No token ever appears in args or env of the adapter; the workflow supplies the sign-in from `ciAuth` (decision 11) in the harness step env only. For bring-your-own-key the adapter adds `--secret-env-vars=COPILOT_PROVIDER_API_KEY` (only the variable's name), because the CLI redacts only `GITHUB_TOKEN` and `COPILOT_GITHUB_TOKEN` by default.
2. **Allow list** (only documented rule syntax): `read`, `write`, `shell(<cmd>:*)` subcommand-prefix rules for git status/diff/log/show/add/commit/checkout/switch/branch and gh pr create/view/checks/comment/edit and `node .factory/factory.mjs`, and the exact `shell(git push origin HEAD)`. Prefix rules are as broad as every invocation starting with that prefix (e.g. `git commit --amend`); accepted. In `-p` mode anything unlisted is auto-denied (documented), so no allow-all flag is used.
3. **Deny list**: `git push --force`, `git push -f`, `git reset`, `git config`, `gh pr merge`, `gh api`, `gh secret`, `gh pr review`, `git worktree`, `git fetch`, `git pull`, `git merge`, `git rebase`, `git stash`, `git restore`, `git clean`, `git show/diff/log --output`, and (parity with Claude) `git branch -D/-d/-m/--delete`, `git commit --amend`, `git checkout --`, `git push --delete`, `git switch -c/--create`, `git checkout -b`. `--deny-tool` beats `--allow-tool` (documented). Prefix matching means `git show HEAD --output=x` is not matched (mid-pattern wildcards are undocumented); the guard is the backstop. No `--deny-url`/`--allow-url`.
4. **`write` is not path-scopable.** No agent-side deny for `.git`, `.factory`, workflows, CODEOWNERS. Enforcement: the protected-path identity check, chmod lock and rewind of the workflow guard. The Copilot customisation paths (`.github/skills`, `.github/agents`, `.github/hooks`, `.github/copilot`, `.github/copilot-instructions.md`, `.github/instructions`, `.github/mcp.json`, `.mcp.json`, `.agents`) are added to the protected list (and CODEOWNERS block) for ALL harnesses.
5. **No hooks, no settings file.** The hook payload shape and matcher support are UNVERIFIED, so no `.github/hooks/*.json` and no `.github/copilot/settings.json` are installed. Documented gap: checkpoints are enforced by the skills' `checkpoint check` calls, by `factory deploy` itself and by the workflow guard.
6. **Files.** `.github/skills/<name>/SKILL.md` (byte-identical to the Claude skills), `.github/agents/<name>.agent.md` (`name` and `description` frontmatter added when missing), `AGENTS.md`, and `.github/copilot-instructions.md` (one line pointing to AGENTS.md; appended to a client's existing file).
7. **Advisor.** `advisor: 'fallback'`: checkpoints use the `reviewer` subagent (`--source reviewer-subagent`).
8. **Cost.** No USD in the JSONL. `costReporting: false`; `parseRun` always returns `costUsd: null`; `cost record` stores `{"costUsd":0,"reported":false}` (kept across runs until some run reports); the acceptance check passes the cost item with "cost not reported by copilot; record usage from the provider billing UI". No max-turns/budget flag is passed (none documented); the workflow's `timeout` bounds a run.
9. **Run result.** `parseRun`: error when no line parses as a JSON object, or any object has `type`, `level` or `status` equal to `error`, or a top-level non-empty `error` string/object (schema UNVERIFIED, written defensively). The workflow's inline success check accepts the same shape.
10. **Version pin.** The client pins `agents[0].version` (or, in the older single-agent form, `harnessVersion`; exact semver, required for copilot, optional and ignored for `claude-code`) in `factory.yaml`; `ciSetup` installs `@github/copilot@<harnessVersion>` from `$RUNNER_TEMP` with the npm isolation of the Claude setup, then prints `copilot version` (no numeric comparison; format UNVERIFIED, so `minVersion` is null). The installer scaffolds a quoted placeholder that fails validation loudly; the install still succeeds with a warning.
11. **Auth.** `agents[0].auth` in `factory.yaml` picks one of: `copilot-licence` (default): one person's licence, a fine-grained PAT with Copilot Requests in the repository secret `COPILOT_GITHUB_TOKEN`; classic `ghp_` PATs unsupported. `copilot-org`: the Actions job token, billed to the organisation; no secret, the job gets `copilot-requests: write` and the harness step's `GH_TOKEN` signs in (the documented form uses `GITHUB_TOKEN`; acceptance/phase1b.md row 0.24). `openrouter-key` and `openai-compatible`: bring your own key through `COPILOT_PROVIDER_BASE_URL`, `COPILOT_PROVIDER_API_KEY` and `COPILOT_MODEL` (rows 0.23 and 0.25; 0.25 checks the step's `GH_TOKEN` does not change the result).
