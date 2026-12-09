# factory CLI

Entry: `node --import tsx src/cli.ts <subcommand> [flags]`. All commands accept `--config <path>` (default `./factory.yaml`). Evidence commands accept `--evidence-dir <dir>` (default `factory-evidence`); a change lives in `<evidence-dir>/<change-id>/`. Change ids match `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`.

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
| `hook stop`, `hook pre-deploy` | | registered, not implemented yet (exit 1) |

`--from` must be a regular file inside the working directory or the OS temp dir (after resolving symlinks), with no hidden or `.git` path component, outside the evidence dir, at most 5 MiB.

Evidence layout: `meta.json`, `spec.md`, `plan.md`, `test-output.txt`, `review.md`, `security.md` (medium/high), `cost.json` (`{"costUsd": n}`), `checkpoints.json`, `deploy.json` (when the deploy gate applies).
