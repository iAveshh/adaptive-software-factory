# Cursor headless harness research (retrieved 2026-12-09)

> **Adapter deferred (owner decision 2026-12-09): verify the real CLI on a live machine before implementing; checklist below.**

## 0. CRITICAL FINDING: Cursor docs have been redirected to "Grok Build"

- https://cursor.com/changelog (retrieved 2026-12-09) shows a banner "Cursor is now Grok Build" (links grok.com/product/build). Latest changelog entries: Dec 7 2026 "Multiplayer Agents Everywhere you Work"; Oct 20 2026 "Agent SDK".
- https://cursor.com/blog/cli (retrieved 2026-12-09) shows the same banner.
- Every official cursor.com/docs CLI URL tried returns HTTP 308 to docs.grok.com (retrieved 2026-12-09): /docs/cli/headless -> docs.grok.com/build/cli/headless-scripting; /docs/cli/reference/permissions -> /build/features/permissions; /docs/cli/reference/parameters -> /build/agents-window/cloud-agent/self-hosted/worker-reference; /docs/cli/reference/authentication -> /build/enterprise#authentication; /docs/hooks -> /build/agents-window/hooks; /docs/cli/github-actions -> /build/cli/headless-scripting#headless-mode; /help/integrations/cli -> /build/overview. docs.cursor.com/en/cli/headless -> cursor.com/docs.
- The redirect targets document the **`grok` CLI** (different binary, `XAI_API_KEY`, `~/.grok/config.toml`), NOT `agent`/`cursor-agent`. The migration relationship between the Cursor CLI (`agent`) and `grok` is **UNVERIFIED** (docs.grok.com/build/overview does not mention Cursor).
- Consequence: the official Cursor-CLI-specific pages (flags, CURSOR_API_KEY, cli-config.json) could NOT be fetched from an official page on 2026-12-09. Cursor-CLI facts in section 1 come from a third-party snapshot and are **UNVERIFIED**. Adapter author must confirm whether the client's Cursor licence still ships `agent`, or has moved to `grok`.

## 1. Cursor CLI (`agent`) - snapshot, all **UNVERIFIED** (source: https://context7.com/websites/cursor_cli/llms.txt, third-party mirror of old cursor.com/docs/cli, retrieved 2026-12-09; web search snippet for cursor.com/docs/cli/* pages, 2026-12-09, agrees on -p, CURSOR_API_KEY, `agent -p ... --model`)

| Item | Value (UNVERIFIED) |
|---|---|
| Install | `curl https://cursor.com/install -fsS \| bash` (Linux/macOS/WSL); `irm 'https://cursor.com/install?win32=true' \| iex`; add `~/.local/bin` to PATH; `agent --version` |
| Version pinning | not found. **UNVERIFIED** |
| Headless | `agent -p "<prompt>"` (also seen as `cursor-agent -p`); `-p/--print` required for `--output-format` |
| Writes/shell | `--force` approves all actions; without it approvals are rejected; `permissions.deny` and team policies still block |
| Output | `--output-format text` (default) / `json` / `stream-json`; `--stream-partial-output` |
| JSON fields | `type:"result"`, `subtype:"success"`, `is_error`, `duration_ms`, `duration_api_ms`, `result` (text), `session_id`, optional `request_id`. NO cost/usage field listed. On failure: non-zero exit, stderr, no JSON |
| Model | `--model <name>` |
| Auth | `CURSOR_API_KEY` env or `--api-key`; `agent status`, `agent logout` |
| Turn/budget limits | none found (no max-turns / max-budget flag) |
| Permissions | `permissions: {allow:[...], deny:[...]}` entries `Tool(pattern)`: `Shell(ls)`, `Read(src/**/*.ts)`, `Write(package.json)`, `WebFetch(docs.github.com)`, `Mcp(datadog:*)`; deny beats allow |
| Config location | `~/.cursor/cli-config.json`; project-level file NOT documented in snapshot (`.cursor/cli.json` unconfirmed) |
| Path-scoped write deny | `Write(<glob>)` syntax implies yes; glob semantics for `.git/**`, `.github/workflows/**` unconfirmed |
| Admin | team setting "Disable CLI headless mode" (Team Settings > Security & automation) makes `-p` fail (web search summary of cursor.com docs, 2026-12-09, **UNVERIFIED**) |

Not found at all: exit-code table, `--version` output format, minimum versions, privacy-mode specifics, plan requirement (other than the team toggle above), .cursor/rules .mdc frontmatter, `.cursor/skills`, `.cursor/agents`, plugin packaging, slash-command invocation headless, MCP config path. All **UNVERIFIED**.

## 2. Hooks (official page via redirect) - https://docs.grok.com/build/agents-window/hooks (redirect target of https://cursor.com/docs/hooks), retrieved 2026-12-09

Note: page describes the "Agents Window" product (Grok Build desktop); Cursor-branded semantics appear preserved.

| Item | Value |
|---|---|
| Events | sessionStart, sessionEnd, preToolUse, postToolUse, postToolUseFailure, subagentStart, subagentStop, beforeShellExecution, afterShellExecution, beforeMCPExecution, afterMCPExecution, beforeReadFile, afterFileEdit, beforeSubmitPrompt, preCompact, stop, afterAgentResponse, afterAgentThought; tab: beforeTabFileRead, afterTabFileEdit; workspaceOpen |
| Files (priority Enterprise > Team > Project > User) | `/etc/cursor/hooks.json` (Linux), `<project>/.cursor/hooks.json`, `~/.cursor/hooks.json`; Team via dashboard (Enterprise only) |
| Shape | `{"version":1,"hooks":{"<event>":[{"command":"...","type":"command"\|"prompt","timeout":30,"loop_limit":5,"failClosed":false,"matcher":"regex"}]}}` |
| Blocking | exit 0 = use JSON stdout (invalid/mismatched JSON on permission hooks blocks); **exit 2 = block** (== permission deny); other exit = fail-open unless `failClosed:true` |
| Permission hooks | beforeShellExecution, beforeMCPExecution, beforeReadFile, beforeTabFileRead, subagentStart, preToolUse; return `{permission: allow\|deny\|ask, user_message, agent_message}`; merge: deny > ask > allow |
| Runs in headless CLI? | Page explicitly does NOT cover CLI/headless; says Terminal UI hooks are separate (`<project>/.grok/hooks/`, PascalCase events). **UNVERIFIED** for `agent -p` |

## 3. Successor `grok` CLI (official, docs.grok.com), retrieved 2026-12-09 - only relevant if client moved off `agent`

- Headless (https://docs.grok.com/build/cli/headless-scripting): `grok -p "<prompt>"` (`-p, --single`), `-m/--model`, `-s/--session-id`, `-r/--resume`, `-c/--continue`, `--cwd`, `--output-format plain|json|streaming-json`, `--always-approve`, `--no-auto-update`. JSON schema, exit codes, cost fields NOT documented.
- Auth (https://docs.grok.com/build/enterprise): `XAI_API_KEY` for CI; `grok login`; ZDR team-level; `/etc/grok/requirements.toml`; `[ui] disable_bypass_permissions_mode`; permission mode `dontAsk` "denies anything without an explicit allow rule, which suits CI"; `grok inspect`.
- Permissions (https://docs.grok.com/build/features/permissions): TOML `[permission] rules=[{action="allow"|"deny", tool="bash", pattern="git *"}]`; tools Bash, Edit, Read, Grep, MCPTool, WebFetch, WebSearch; `--allow`/`--deny` flags; deny always wins; path glob syntax not documented; sandbox on separate page /build/features/sandbox (not fetched).
- Install: `curl -fsSL https://x.ai/cli/unified/install.sh | bash` (https://docs.grok.com/build/overview); pinning not covered.
- Skills/agents/rules paths, `--version`, `AGENTS.md`/`CLAUDE.md` reading: not stated on fetched pages (**UNVERIFIED**).

## Open items (all **UNVERIFIED**)
1. Whether `agent`/`cursor-agent` still exists/supported after "Cursor is now Grok Build"; mapping to `grok`.
2. Official Cursor-CLI flag list, CURSOR_API_KEY, `--force`, JSON schema (only third-party snapshot).
3. Project-level CLI permissions file (`.cursor/cli.json`?) and whether honoured headless.
4. Path-glob semantics for Write deny (`.git/**`, `.github/workflows/**`, `.factory/**`).
5. Cost/usage in JSON output (none seen); max-turns / budget flags (none seen) - adapter must enforce its own timeout and read cost elsewhere.
6. Exit codes; `--version` format; version pinning; minimum versions.
7. Hooks in headless CLI mode (and `.grok/hooks` vs `.cursor/hooks.json` for CLI).
8. Skills/subagents/rules paths (`.cursor/skills`, `.cursor/agents`, `.cursor/rules/*.mdc`, reading of `.claude/*`, AGENTS.md/CLAUDE.md), plugin packaging.
9. Slash-command/skill invocation in headless; MCP config; advisor equivalent (assumed none).
10. Privacy mode / telemetry controls and plan requirements; "Disable CLI headless mode" admin toggle.
11. Sandbox options for both CLIs.

## Verification checklist

Run on a machine with the real CLI installed and authenticated, in a scratch git repo. Record each result next to the matching Open item above.

| Open item | Command / action | Record |
|---|---|---|
| 1 binary name | `command -v agent cursor-agent grok; agent --version; cursor-agent --version; grok --version` | which binary exists, its version output format (also item 6) |
| 2 headless flags | `<bin> --help`; `<bin> -p "reply ok" --output-format json` | real flag list, auth env var name, whether `--force` exists |
| 2 JSON shape | `<bin> -p "reply ok" --output-format json > run.json; node -e 'console.log(Object.keys(JSON.parse(require("fs").readFileSync("run.json","utf8"))))'` | key set, `is_error`, any cost/usage field (item 5) |
| 3 permissions file | look for `.cursor/cli.json`, `~/.cursor/cli-config.json`, `.grok/config.toml`; add a deny rule and test it headless | location, syntax, whether honoured with `-p` |
| 4 path-scoped write deny | deny `Write(x.txt)`, then `Write(.git/**)` and a directory glob; ask the agent to edit each | which patterns deny (control: no deny edits fine) |
| 5 turns / budget | `<bin> --help \| grep -i -E 'max\|budget\|limit'` | flag names or none |
| 6 exit codes | success, denied action, bad key, bad model | exit code and whether stdout still parses |
| 7 hooks in headless | scratch hooks file (`.cursor/hooks.json` and `.grok/hooks/`) logging on preToolUse; run `-p` | which fires headless; exit-2 blocking |
| 8 skills / rules / subagents | place a skill, a rule, an agent, `AGENTS.md`, `CLAUDE.md` in candidate dirs; ask the agent to list them | loaded paths; whether `.claude/*` is read |
| 9 slash / skill invocation, MCP, advisor | `-p "/<skill>"` vs natural language; `/advisor` | works or not |
| 10 privacy / admin | check the team "Disable CLI headless mode" setting | effect on `-p` |
| 11 sandbox | `--sandbox` or equivalent | availability and config keys |
