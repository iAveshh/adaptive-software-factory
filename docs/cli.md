# factory CLI

Entry (source): `node --import tsx src/cli.ts <subcommand> [flags]`. Installed form: the single-file bundle `node .factory/factory.mjs <subcommand> [flags]` (build it with `npm run bundle`, which writes `dist/factory.mjs`; `factory install` copies it to `.factory/factory.mjs` in the target repo, and skills and hooks always call that path). The bundle has no runtime dependencies. `dist/` is not committed. All commands accept `--config <path>` (default `./factory.yaml`). Evidence commands accept `--evidence-dir <dir>` (default `factory-evidence`); a change lives in `<evidence-dir>/<change-id>/`. Change ids match `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`.

**CI must pass `--config` pointing at a file extracted from the BASE branch** (for example `git show origin/main:factory.yaml > $RUNNER_TEMP/factory.yaml`), never the working-tree copy, which the agent can edit. Tier, gates and policy never come from flags after `evidence init`.

Exit codes: 0 ok; 1 blocked/invalid/missing (reasons on stderr, `{"ok":false,"reasons":[...]}` on stdout for blocked results); 2 usage error.

| Subcommand | Flags | Notes |
|---|---|---|
| `validate-config` | | prints `ok` or the config error |
| `classify` | `--paths a,b --labels x,y` or `--pr n [--repo o/r]`; `--floor tier` | prints only the tier; floor can only raise; repo defaults to `GITHUB_REPOSITORY` |
| `next-stage` | `--tier t --facts json` and `--approvals json` or `--pr n [--repo o/r]`; `--bots a,b` | prints only the stage; `--approvals` with `--pr` is a usage error; bots default `github-actions[bot]` |
| `evidence init` | `--change id --tier t` | writes `meta.json` (version, harness, tier, gates); refuses if already initialised |
| `evidence write` | `--change id --name file [--from path]` | secrets scrubbed (token patterns and secret-named env values); stdin if no `--from`, capped at 5 MiB; `--name` must be a flat file name (`^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$`, no slashes, no `..`, not ending in `.`); `meta.json`, `checkpoints.json`, `deploy.json` are reserved (case-insensitive) |
| `evidence verify` | `--change id [--exclude deploy.json]` | exit 1 lists each missing item; tier from `meta.json` |
| `checkpoint record` | `--change id --id ckpt --source advisor\|reviewer-subagent [--advisor-error msg] --summary text` | `--advisor-error` only with `advisor`, non-empty; an advisor error never satisfies a checkpoint |
| `checkpoint check` | `--change id --before plan\|build\|done\|deploy` | prints `checkpoint:<id>` per missing item |
| `deploy` | `--change id [--environment name]` | needs complete evidence (excluding `deploy.json`) and the `pre-deploy` checkpoint; refuses a second deploy after success; writes `deploy.json` |
| `facts` | `--change id` | prints one line of JSON `{specDrafted,planDrafted,built,verified,deployed[,specUpdatedAt,planUpdatedAt]}` for `next-stage --facts`. `specDrafted`/`planDrafted`/`built` = `spec.md`/`plan.md`/`test-output.txt` exist and are non-blank; `verified` = `evidence verify --exclude deploy.json` would pass (tier from `meta.json`); `deployed` = `deploy.json` has `success: true`. `specUpdatedAt`/`planUpdatedAt` = committer date (`git log -1 --format=%cI -- <file>`, run in the working directory) of the last commit touching the file, or the file mtime if uncommitted; omitted when the file is absent. Exit 1 `meta.json (unreadable)` if the change has no valid `meta.json` |
| `cost record` | `--change id --from result.json` | parses a harness run result (adapter chosen by `harness` in config) and ADDS its cost to `cost.json` (`{"costUsd": sum}`). The workflow calls this after every harness run, since a run's own cost is known only once it ends. Exit 1, writing nothing, if the result is an error or has no cost, if the harness adapter is not implemented (`copilot`, `cursor`), or if the change is not initialised; `--from` follows the `evidence write --from` restrictions |
| `hook stop` | stdin: hook JSON | env `FACTORY_CHANGE_ID`, `FACTORY_STAGE` (`draft-spec`, `draft-plan`, `build`, `verify`, `deploy`), optional `FACTORY_EVIDENCE_DIR` and `FACTORY_STATE_DIR` (default OS temp dir; the workflow sets it to `$RUNNER_TEMP`). Blocks (exit 2) listing `checkpoint:<id>` for the checkpoints required before the next stage (`draft-spec` before plan, `draft-plan` before build, `build` none, `verify` before done, `deploy` before deploy; tier from `meta.json`). Loop guard: allows when `stop_hook_active` is true or the per-stage counter `$FACTORY_STATE_DIR/factory-stop-blocks/<change>/<stage>` (outside the evidence folder) already holds 2; each block increments it and a stop allowed because the checkpoints are satisfied deletes it |
| `hook pre-deploy` | stdin: hook JSON | env as above plus `FACTORY_CONFIG` (default `./factory.yaml`). If `tool_input.command` invokes `node .factory/factory.mjs deploy` (over-approximate: any segment of `&&`, `;`, `\|`, newline, `$()`, backtick or `bash -c '...'` compounds that has the word `deploy` and mentions `factory`, or has a `$VAR` or script token before `deploy`, counts, whatever the node flags, quoting, path or bin form), requires complete evidence (excluding `deploy.json`) and the `pre-deploy` checkpoint, else blocks; any other command is allowed |

Hook exit codes follow Claude Code: 0 allows, 2 blocks (message on stderr, seen by the agent); exit 1 is non-blocking and is never used. Any internal error or unparseable stdin fails closed with exit 2, except that an unset `FACTORY_CHANGE_ID` (not a factory run) always allows with exit 0.

`evidence write` and `checkpoint record` refuse with exit 1 and `change not initialised: run evidence init` when the change has no `meta.json`.

`--from` must be a regular file inside the working directory or the OS temp dir (after resolving symlinks), with no hidden or `.git` path component, outside the evidence dir, at most 5 MiB.

Evidence layout: `meta.json`, `spec.md`, `plan.md`, `test-output.txt`, `review.md`, `security.md` (medium/high), `cost.json` (`{"costUsd": n}`), `checkpoints.json`, `deploy.json` (when the deploy gate applies).
