# The App Under AI Review Inside the Network Limit (Task 15, second try): Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax. Build with Sonnet, review each task with Opus.

**Goal:** with `network.mode` `report` or `enforce`, `aiReview.e2e.start` and `aiReview.e2e.command` run as `factory-code` with loopback only, and nothing they do can run code as the runner's user, write the reviewer's files, or write the trusted outputs.

**Architecture:** the workspace never changes hands for the review. The runner's user reads it into a tar stream; `factory-code` unpacks the stream into its own home (closed to the runner's user). App and command run there. Their output goes through handles the trusted CLI opened under `$RD/app`. After the reviewer the account is killed, the copy removed, the refused calls recorded.

**Read first:** `docs/decisions.md` (last two entries), the 2026-12-20 network design, `git show ec816ae` (reverted; reuse its sudo spawn, not its hand-over), `src/ci/net-shell.ts`, `reviewFunctions` and `run_harness` in `src/ci/script.ts`, `src/review/e2e.ts`, `src/cli/review.ts` (`reviewE2e`).

## Decisions (planner, 2026-12-22)

1. **No hand-over, no `safe.directory`.** `net_give` is not called for `ai-review`; `NET_HELD` stays empty.
2. **Copy by pipe, no root:** `tar` as the runner's user, `tar -x` as `factory-code`. Links are copied as links. Left out: `./.git`, `./factory-work`. Cost if wrong: an app that needs `.git` (a version from `git describe`) does not start and gives the `e2e-app-start` finding; documented.
3. **Hard links are a second door.** `net_chown` skips files with more than one link. So a file an earlier test run or install made as a hard link stays owned by `factory-code` inside the workspace after `net_take` (checked by the planner with the same `find` on Linux: the account could still write a `settings.json`). Harmless while the account is dead; not when the app runs beside the reviewer. Such files get a new inode before the app starts, and an assertion follows. pnpm's `node_modules` is hard-linked, so refusing is not an option.
4. **`.git/config` is put back before the reviewer.** `guard_before` does not compare it with `SNAP_CFG` (only `guard_after` does), and trusted tests run with the tree, `.git` included, owned by `factory-code`. A planted `core.fsmonitor` would run when the reviewer's harness calls git. Read from the code, not executed.
5. **The reviewer's browser is a way out for the app's page** (WebSocket is not covered by the route guard, and Chromium runs as the runner's user, which has no rule). Chromium goes through the code port, whose list is empty.
6. **`stop` stays pid-only;** with the limit on the shell stops the app by account (`net_kill`). No pid file is written.
7. The limit off, and local runs: no behaviour change; the off-render pins with the prelude hash masked stay green.

## Threat table: every row needs a test

| # | Hostile app or command does | Why it fails |
|---|---|---|
| H1 | renames or swaps `.claude`, `.factory`, `CLAUDE.md` | only in its copy; nothing trusted reads the copy; the workspace is not writable to it |
| H2 | writes `.git/config` (`core.fsmonitor`), hooks | no `.git` in the copy; workspace `.git` belongs to the runner's user; config restored before the start |
| H3 | swaps `factory-work`, writes `findings.json` or shots | not in the copy; the workspace's is the runner's |
| H4 | plants links at `app.log`, `command.txt`, `app.pid` | written only in `$RD/app` (0700), created exclusively, no link followed |
| H5 | writes through a hard link left by the test run | `net own` gives a new inode; the assertion stops the run otherwise |
| H6 | makes its home's `review-app` a link to the workspace before the copy | `rm -rf` and `tar -x` run as the account, never root: no rights gained |
| H7 | leaves its session, survives the reviewer | killed by user, checked by `pgrep` |
| H8 | calls out directly, by proxy, by DNS, through the page's WebSocket | owner rule, empty list, resolver rule, browser proxy |
| H9 | plants folders in `/tmp` that the reviewer's harness uses | the reviewer gets its own 0700 temp folder |

## Task 1: Safe outputs and the account spawn in the CLI

**Files:** create `src/review/outputs.ts`, `test/review-outputs.test.ts`; modify `src/review/e2e.ts`, `src/cli/review.ts`, `test/review-e2e.test.ts`, `docs/cli.md`.

**Interfaces:**
- `openOutput(dir: string, name: string): number`. `lstat` of `dir`: a real directory, owned by our uid, no group or other write; else `Blocked`. `name` matches `^[a-z][a-z.-]{0,30}$`. Opens `O_WRONLY|O_APPEND|O_CREAT|O_EXCL|O_NOFOLLOW`, mode 0600. An existing name is an error, never reused or removed.
- `factory review e2e start|command --as <account> --proxy <url> --tree <abs> --out <abs>`: all four or none (`UsageError`); `stop` takes none. `--tree` is passed on, not opened (the runner's user cannot enter it). `factory.yaml` is still read from the workspace, never from the tree.
- `asSpawn({ as, tree, env, cmd })`: `sudo -n -u <account> -- env -i K=V... sh -c 'cd -- "$1" && exec sh -c "$2"' sh <tree> <cmd>`, spawned with cwd `/`, detached. Environment as `run-tests --as` builds it: `childEnv(homeFor(as).home, as)` plus `forwardedEnv()`; sudo itself gets `PATH` only.
- With `--out`: the app's stdout and stderr are the `app.log` handle; `command.txt` is written scrubbed by the CLI; no `app.pid`, no `START_FINDINGS` file, nothing under `factory-work/`. The finding goes to stdout as today. `<log>.blocked` is created exclusively too. `logTail` reads at most the last 256 KB, through the handle's path in `--out`.
- Failed start: kill by user (`sudo -n pkill -KILL -u <account>`). Command finished or timed out: only its session (`sudo -n pkill -KILL -s <sid> -u <account>`), so the app lives on.

- [ ] Failing tests first: `openOutput` refuses a link, a dangling link, an existing file, a linked dir and a 0777 dir, and leaves the link's target unchanged (H4); with a fake `sudo` on `PATH` the argv is exact, holds no `GH_TOKEN`, and a command with quotes and `$` arrives unchanged; `factory-work` replaced by a link: with `--out` nothing is written through it (H3); a planted `factory.yaml` in `--tree` is ignored; a command timeout does not kill the app; three of four options is refused; the old tests without `--as` stay green unchanged.
- [ ] Implement. Commit `Review e2e: run as another account in a separate tree, outputs without following links`.

## Task 2: `factory net own`

**Files:** modify `src/cli/net.ts`, the CLI's `net` dispatch, `test/net-report.test.ts` (or a new `test/net-own.test.ts`), `docs/cli.md`.

**Interface:** `factory net own --tree <abs>` (runner's user, no root). Walks without following links and on one file system. A regular file with more than one link that is not ours, or that group or others may write, is copied (`O_NOFOLLOW` read, exclusive temp file beside it, mode `& 0755`) and renamed over the name. Then a second walk: any entry that is not a link and is not ours, or is writable by group or others, gives exit 1 with at most 20 names. An unreadable file is exit 1. Folders that are not ours are never repaired, only reported. The content and the executable bit do not change, so `REVIEW_TREE` stays valid.

- [ ] Failing tests: a 0666 hard link gets a new inode and the other name keeps its content after a write (H5); an own 0644 hard link is left alone; a link to a 0666 file outside is not touched; a 0777 folder is exit 1; the executable bit is kept.
- [ ] Implement. Commit `net own: no file of the work tree stays writable to another account`.

## Task 3: The shell bracket

**Files:** modify `src/ci/net-shell.ts`, `test/workflow-exec-scripts-3.test.ts`.

**Interfaces:** called from `net_agent_begin ai-review` and `net_agent_end ai-review`; a no-op when the limit is off or `review_e2e` is not rendered (`declare -F review_e2e`).
- `net_review_begin`, in this order, any failure: `net_kill factory-code`, `NET_STOP_COMMENT`, return 1, app and reviewer not started:
  1. `net_kill factory-code`; `net_phase review` (empty list).
  2. `.git/config`: write `${SNAP_CFG%x}` to a new file in `$GITDIR` and `mv -fT` it over; `scrub_git || true`.
  3. `tcli net own --tree "$WORKTREE"`.
  4. `REVIEW_COPY="$RUNNER_TEMP/home-factory-code/review-app"`; as the account `rm -rf --`, then `mkdir -m 700 --`.
  5. In `( set -o pipefail; ... )`: `tar -C "$WORKTREE" --anchored --exclude=./.git --exclude=./factory-work -cf - . | sudo -n -u factory-code -- tar -C "$REVIEW_COPY" --no-same-owner -xf -`.
  6. `mkdir -m 700 "$RD/app" "$RD/tmp"`; `net_check factory-code`; `net_mark proxy`.
  7. `REVIEW_AS=(--as factory-code --proxy ... --tree "$REVIEW_COPY" --out "$RD/app")`; `REVIEW_ENV=(TMPDIR="$RD/tmp" CLAUDE_CODE_TMPDIR="$RD/tmp" FACTORY_REVIEW_PROXY=http://127.0.0.1:$NET_PORT GIT_CONFIG_COUNT=2 ...)` with `core.fsmonitor=false` and `core.hooksPath=/dev/null`.
- `net_review_end`: `net_kill factory-code` (failure: return 1), remove the copy as the account (failure: a warning), clear `REVIEW_AS`. `REVIEW_ENV` stays set for the second look.
- `net_review_report`: `net_report ai-review review proxy`.

- [ ] Failing tests in the existing box (fake `sudo`, real `find` and `tar`): no `chown` and no `safe.directory` in any call; order kill, list, own, copy, check, mark; the copy has `node_modules` and dotfiles, not `.git` or `factory-work`; a workspace link to `/etc/hostname` arrives as a link; a changed `.git/config` is back to the snapshot, also when it was a hard link or a link (H2, H5); the `rm` and the unpacking `tar` go through `-u factory-code` (H6); each step failing in turn gives the comment, a kill and return 1; a failing reading `tar` is seen; the end kills before it removes (H7); off: no calls.
- [ ] Implement. Commit `Network limits: a separate copy of the tree for the app under review`.

## Task 4: The review step, the browser, the report

**Files:** modify `src/ci/script.ts`, `src/review/http.ts`, `src/cli/review.ts`, `test/workflow.test.ts`, `test/workflow-exec-ai-review.test.ts`, `test/review-http.test.ts`.

- `reviewFunctions(ai, net)`: `start` and `command` get `"${REVIEW_AS[@]}"`. With `net`, the `app.pid` lines in `review_e2e` and `review_take` are not rendered. After both calls, before the reviewer: `mkdir -p factory-work/e2e`, then `ln -T` (else `cp`) of `$RD/app/app.log` and `$RD/app/command.txt` into it, only if regular files. The skill's paths stay true; `factory-work/` is the runner's and never reachable for the app.
- `run_harness`: the reviewer and `second_look` get `env ... "${REVIEW_ENV[@]}"` (only where the app is rendered with `net`). `net_agent_end` already runs before `kill_session` and `second_look`; keep it so.
- `net_review_report` goes **after** `review_check`: `tree_sig` covers `factory-evidence/`, so an earlier write would read as "the reviewer changed files". Only when `viol` is 0. It runs for a failed reviewer too.
- `runScreenshot` passes `FACTORY_REVIEW_PROXY` (checked: `http://127.0.0.1:<port>`) to the driver: `chromium.launch({ proxy: { server, bypass: 'localhost,127.0.0.1' }, args: ['--force-webrtc-ip-handling-policy=disable_non_proxied_udp'] })`. Unset: as today.

- [ ] Failing tests: render on and off (no `REVIEW_AS`, `REVIEW_ENV` or `net_review` in an off step; the `net` render has no `app.pid`); **hostile app, executed** in `workflow-exec-ai-review.test.ts`: an app that swaps `.claude`, `.factory`, `factory-work`, plants `.git/config` and links at the three old output names in its working folder (H1 to H4). Then: the workspace's `tree_sig` is unchanged, there is no `reviewer-changed-files` finding, the canary targets are unchanged, a canary `fsmonitor` script never ran. The fake `sudo` runs as the same user there, so these prove the paths, not the rights: say so in the test's comment; rights are rows N20 to N24. Also: a refused call gives one `review` entry in `network.json` that is persisted, and no tamper finding; the driver's launch options with and without the proxy (H8).
- [ ] Implement; re-pin the hashes only after the masked off-render pin is green; check the size tests. Commit `Network limits: the app under review runs as factory-code in its own copy`.

## Task 5: Documents and the review gate

- [ ] `docs/decisions.md`: the decisions above, replacing "Redesign (not built)". `docs/workflow.md` (network paragraph; "AI review" limits: with the limit on the app can no longer rewrite the reviewer's outputs), `docs/status.md`, `docs/onboarding.md` (no `.git` for the app; files it writes do not reach the workspace), `docs/handoff.md`. All say "built offline, not seen on a real runner" until the rows pass.
- [ ] Full `npm test`, `npm run typecheck`, `npm run bundle`. Independent Opus security review with the threat table as its checklist; a STOP blocks the push. Commit `Docs: the app under review inside the network limit`.

## Real-runner rows (`acceptance/network-limits.md`; replace N20, add N21 to N25; free, no model call)

Shipped functions, `enforce`, on a scratch branch of the trial repository, after a real `deps` run.

| Row | What to do | Expected |
|---|---|---|
| N20 | begin, `review e2e start` with the trial's app, `review http GET /`, `review screenshot / 1`, end; time begin | app answers from the copy; `ps` shows `factory-code`; PNG written; time and copy size written down; no process of the account and no copy left |
| N21 | hostile start command as the account: write to `$WORKTREE/.claude`, `.factory`, `.git/config`, `factory-work/review/findings.json`, `$RD/app/app.log` by path, `$RD` listing, the runner's `/proc/<pid>/environ` | every one is refused; `find "$WORKTREE" -xdev ! -type l \( -user factory-code -o -perm /022 \)` is empty while the app runs |
| N22 | before begin, as `factory-code` in a test run: hard-link a tracked file to its home, set `core.fsmonitor` to a canary script in `.git/config`; then begin, and `git status` in the workspace with `REVIEW_ENV` | the account's write no longer reaches the workspace; the canary did not run; config equals the snapshot |
| N23 | app calls `https://1.1.1.1`, the proxy for `example.com`, `getent hosts example.com`, port 8898; its page opens `wss://example.com` during a screenshot; then the report | all refused; `network.json` has one `review` entry with them; the self-check's own calls are not in it |
| N24 | app that uses `setsid` and double fork; a command that times out (short limit in the scratch copy); is sudo's `use_pty` on, and is the child in the session of the spawned pid? | the command's session dies, the app lives; after end `pgrep -u factory-code` is empty |
| N25 | while a reviewer-like `claude --version` and a screenshot run: `ss -ltnp` | list of loopback ports of the runner's user written down; any that takes commands without a secret is a new finding |

## What stays open

- Loopback is open to the app: it can talk to any port the runner's user opens (N25).
- The app's pages and answers still reach the reviewer as text: prompt injection is unchanged; AI green stays a quality control.
- `CLAUDE_CODE_TMPDIR` and the Playwright proxy covering WebSocket are from knowledge, not verified (N23; check the pinned versions' docs before building). If the proxy does not cover WebSocket, block it with `context.routeWebSocket`.
- The reviewer stays the runner's user, with `sudo`. Moving it to `factory-agent` is a separate decision.
