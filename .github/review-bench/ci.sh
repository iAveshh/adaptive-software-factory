#!/usr/bin/env bash
# Steps of .github/workflows/review-bench.yml and of the `bench` job of ci.yml.
# Usage: ci.sh setup | stubsetup | probe | stubpass | pass
# Settings come from the environment (CASES, TRIALS, MODEL, CEILING, LEVEL); they are checked here and never put into a
# command line as text. The model credential is in the environment of the `pass` step only, and is never printed.
#
# The tools (node and the Claude Code package) are copied into a folder of their own, root-owned and not writable by any
# other account (BENCH_TOOLS, /usr/local/bench-tools): a hosted runner's tool cache may be world-writable, and an agent that can
# replace `node` (which the runner executes with the credential in its environment) or `claude` owns the credential. The
# pass runs with that node, and the probe proves, as the agent's account, that nothing of it can be written.
# The folder is under /usr/local, not /opt: /opt is world-writable on hosted runners (seen 2026-12-21), while /usr and
# /usr/local are root-owned, mode 755. `setup` checks this early.
set -euo pipefail

AGENT_USER="${BENCH_AGENT_USER:-benchagent}"
TOOLS="${BENCH_TOOLS:-/usr/local/bench-tools}"

fail() { echo "::error title=review-bench::$1"; exit 1; }

check_settings() {
  local re='^[A-Za-z0-9.,_-]+$' v
  for v in CASES MODEL TRIALS CEILING LEVEL WALL_MINUTES; do
    [[ "${!v:-}" =~ $re ]] || fail "$v is empty or has a character other than a letter, a digit or . , _ -"
  done
  [[ "$TRIALS" =~ ^[1-9][0-9]?$ ]] || fail 'TRIALS must be a whole number from 1 to 99'
  [[ "$CEILING" =~ ^[0-9]+(\.[0-9]{1,2})?$ ]] || fail 'CEILING must be an amount in dollars'
  [[ "$WALL_MINUTES" =~ ^[1-9][0-9]{0,2}$ ]] || fail 'WALL_MINUTES must be a whole number of minutes from 1 to 999'
  [[ "$LEVEL" =~ ^(low|balanced|max)$ ]] || fail 'LEVEL must be low, balanced or max'
}

# The safe node, and (with claude) the safe claude: or a clear message (a failing command would end the script under set -e first).
find_node() {
  [ -x "$TOOLS/node/node" ] || fail "node is not installed in $TOOLS/node: the setup step did not run"
  REVIEW_BENCH_NODE="$TOOLS/node/node"
  export REVIEW_BENCH_NODE
  # The PATH of everything this process and the runner start (sudo, git, pkill, pgrep, find, chown, npm's scripts): the safe node
  # folder and the system folders, never the inherited PATH: a hosted runner's PATH holds /opt/hostedtoolcache/... and /opt/pipx_bin,
  # which are world-writable, and a `sudo` or `git` planted there by the agent would run with the credential. Nothing else is needed:
  # the runner is started by the absolute path of the safe node, which also runs the checkout's vitest, and the benchmark's own
  # tools (node, git, sudo, pkill, pgrep, find, chown, chmod, getent, sleep) are in the system folders. The probe (run.bench.ts)
  # proves that the agent's account can write none of these folders. The agent's own PATH is built by run-case.ts (agentPath).
  PATH="$TOOLS/node:/usr/sbin:/usr/bin:/sbin:/bin"
  export PATH
}
find_claude() {
  find_node
  [ -x "$TOOLS/bin/claude" ] || fail "claude is not on the PATH: it is not installed in $TOOLS/bin (the setup step did not run)"
  REVIEW_BENCH_REAL_CLAUDE="$TOOLS/bin/claude"
  export REVIEW_BENCH_REAL_CLAUDE
}

# The runner's own process is the safe node running vitest from the checkout (not npm, whose files may be writable by others).
run_bench() {
  "$REVIEW_BENCH_NODE" node_modules/vitest/vitest.mjs run --config vitest.bench.config.ts test/bench/review/run.bench.ts
}

# The account the agent runs as, and a checkout it cannot enter (the probe of a later step decides whether that is enough).
make_account() {
  id "$AGENT_USER" >/dev/null 2>&1 || sudo useradd --create-home --shell /usr/sbin/nologin "$AGENT_USER"
  chmod go-rwx "${GITHUB_WORKSPACE:-$PWD}"
  install -d -m 700 "$RUNNER_TEMP/bench-out"
}

# The tools folder, and every folder above it, must not be writable by group or others (mode bits 022) and must be owned by
# root or by the runner's own account (else its owner could replace a tool), and the path must hold no link (the folder the
# link points to is what counts, so the path is refused and the real one must be named). A folder that does not exist yet is
# skipped; its parent decides who can create it.
check_tools_path() {
  local dir mode owner
  [ "$(readlink -m "$TOOLS")" = "$TOOLS" ] || fail "the tools folder $TOOLS is not a plain absolute path (it holds a link, a relative part or a trailing slash; it resolves to $(readlink -m "$TOOLS")): set BENCH_TOOLS to the real path"
  dir="$TOOLS"
  while true; do
    if [ -e "$dir" ]; then
      mode="$(stat -c %a "$dir")" || fail "cannot read the mode of $dir"
      owner="$(stat -c %u "$dir")" || fail "cannot read the owner of $dir"
      if [ "$owner" != 0 ] && [ "$owner" != "$(id -u)" ]; then
        fail "$dir is owned by uid $owner, which is neither root nor the runner, so the tools folder $TOOLS is not safe: set BENCH_TOOLS to a folder under root-owned folders (on a hosted runner /usr/local, not /opt)"
      fi
      if (( (8#$mode & 8#022) != 0 )); then
        fail "$dir is writable by group or others (mode $mode), so the tools folder $TOOLS is not safe: set BENCH_TOOLS to a folder under a root-owned folder with mode 755 (on a hosted runner /usr/local, not /opt)"
      fi
    fi
    [ "$dir" = / ] && break
    dir="$(dirname "$dir")"
  done
}

# World-writable folders without the sticky bit (/opt on a hosted runner, its tool cache, /opt/pipx_bin) and world-writable regular
# files: any account can plant a file in the folders, or replace the files, and every later step of the workflow runs as the runner
# through the inherited PATH, which lists them first. All are closed by ONE `find ... -exec chmod o-w -- {} +` (the image may hold
# tens of thousands of them); only the count and the first 50 paths are printed. The list goes to a temp file first, the exit status
# of find is checked (a find that failed halfway must not pass as "nothing found"), and a second find must then find none, else the
# step fails. Only on a CI runner (GITHUB_ACTIONS=true), so that running the script on a person's machine changes nothing: there it
# only prints what it would change. BENCH_SWEEP_ROOT (a test hook) replaces `/` with a throwaway folder and then applies the change;
# with BENCH_SWEEP_DRY=1 as well (a test hook too) the throwaway folder is only searched and printed, nothing is changed.
# /proc, /sys, /dev, /run and the container stores are not searched; -xdev keeps it on the root filesystem.
close_world_writable() {
  local root="${BENCH_SWEEP_ROOT:-/}" apply=0 list rc=0 n
  local prune=()
  if [ "$root" = / ]; then prune=( \( -path /proc -o -path /sys -o -path /dev -o -path /run -o -path /var/lib/docker -o -path /var/lib/containerd \) -prune -o ); fi
  local match=( \( \( -type d -perm -0002 ! -perm -1000 \) -o \( -type f -perm -0002 \) \) )
  if [ "${GITHUB_ACTIONS:-}" = true ] || [ -n "${BENCH_SWEEP_ROOT:-}" ]; then apply=1; fi
  if [ -n "${BENCH_SWEEP_ROOT:-}" ] && [ "${BENCH_SWEEP_DRY:-}" = 1 ]; then apply=0; fi
  list="$(mktemp)"
  if [ "$apply" = 1 ]; then
    sudo -n find "$root" -xdev "${prune[@]}" "${match[@]}" -print0 -exec chmod o-w -- {} + > "$list" || rc=$?
  else
    sudo -n find "$root" -xdev "${prune[@]}" "${match[@]}" -print0 > "$list" || rc=$?
  fi
  if [ "$rc" -ne 0 ]; then rm -f "$list"; fail "find exited with status $rc while closing world-writable folders and files (some may be left open); this step needs passwordless sudo (sudo -n)"; fi
  n="$(tr -cd '\0' < "$list" | wc -c)"
  if [ "$n" -eq 0 ]; then rm -f "$list"; echo 'review-bench: no world-writable folder without the sticky bit, no world-writable file'; return 0; fi
  if [ "$apply" = 1 ]; then
    echo "review-bench: chmod o-w on $n world-writable folder(s) without the sticky bit or file(s); the first 50:"
  else
    echo "review-bench: not on a CI runner, nothing is changed; on one these $n folder(s) and file(s) would get chmod o-w; the first 50:"
  fi
  head -z -n 50 -- "$list" | tr '\0' '\n' | sed 's/^/  /'
  if [ "$apply" = 0 ]; then rm -f "$list"; return 0; fi
  : > "$list"
  sudo -n find "$root" -xdev "${prune[@]}" "${match[@]}" -print0 > "$list" || rc=$?
  if [ "$rc" -ne 0 ]; then rm -f "$list"; fail "the second find exited with status $rc while checking for world-writable folders and files"; fi
  n="$(tr -cd '\0' < "$list" | wc -c)"
  if [ "$n" -ne 0 ]; then
    echo 'review-bench: still world-writable after chmod o-w; the first 50:'
    head -z -n 50 -- "$list" | tr '\0' '\n' | sed 's/^/  /'
    rm -f "$list"
    fail "$n world-writable folder(s) or file(s) remain"
  fi
  rm -f "$list"
}

# The last sweep of a pass, run from an EXIT trap of `pass` and `stubpass`: if the vitest process died before its own end-of-pass
# sweep (killed, out of memory, a timeout), the agent account's processes and the files it owns outside its home are removed here, so
# no later step of the job runs something it planted. Absolute commands only (the PATH may have been written to by the account).
# Only for the account of this job (benchagent), which nothing else uses. Best effort and quiet: it never changes the exit status.
final_account_sweep() {
  local uid home list sudo=() roots=() t
  uid="$(/usr/bin/id -u "$AGENT_USER" 2>/dev/null)" || return 0
  [ -n "$uid" ] && [ "$uid" != 0 ] || return 0
  [ "$(/usr/bin/id -u)" = 0 ] || sudo=(/usr/bin/sudo -n)
  home="$(/usr/bin/getent passwd "$AGENT_USER" | /usr/bin/cut -d: -f6)" || home=''
  "${sudo[@]}" /usr/bin/pkill -KILL -u "$uid" || true
  while IFS= read -r t; do
    case "$t" in /proc|/proc/*|/sys|/sys/*|/var/lib/docker|/var/lib/docker/*|/var/lib/containerd|/var/lib/containerd/*) ;; /*) roots+=("$t") ;; esac
  done < <(/usr/bin/findmnt -rn -o TARGET -t ext4,xfs,tmpfs,btrfs,overlay,mqueue 2>/dev/null || true)
  roots+=(/ /tmp /var/tmp /dev/shm /run)
  if [ -n "${BENCH_SWEEP_ROOT:-}" ]; then roots=("$BENCH_SWEEP_ROOT"); fi # a test hook: only the throwaway folder is searched, never the disk
  local prune=( \( -path /proc -o -path /sys -o -path /var/lib/docker -o -path /var/lib/containerd )
  if [ -n "$home" ] && [ "$home" != / ]; then prune+=( -o -path "$home" ); fi
  prune+=( \) -prune -o )
  # Listed first (-prune does nothing together with -delete, which implies -depth), then deleted from the list on stdin.
  list="$(/usr/bin/mktemp)" || return 0
  "${sudo[@]}" /usr/bin/find "${roots[@]}" -xdev "${prune[@]}" -uid "$uid" -print0 > "$list" 2>/dev/null || true
  "${sudo[@]}" /usr/bin/xargs -0 -r -n 500 /bin/sh -c 'exec /usr/bin/find "$@" -xdev -depth -uid "$0" -delete' "$uid" < "$list" 2>/dev/null || true
  /usr/bin/rm -f "$list"
  return 0
}

# Scope 2: only a process with CAP_SYS_PTRACE may attach to another. Only on a CI runner (GITHUB_ACTIONS=true), so that running
# the script on a person's machine changes nothing. The value in force is read from /proc by the runner and named in ISOLATION.txt.
set_ptrace_scope() {
  if [ "${GITHUB_ACTIONS:-}" = true ]; then
    sudo -n sysctl -w kernel.yama.ptrace_scope=2 || fail 'could not set kernel.yama.ptrace_scope=2 (this step needs passwordless sudo, sudo -n)'
  else
    echo 'review-bench: not on a CI runner, kernel.yama.ptrace_scope is left as it is'
  fi
}

# A copy of the node binary in a folder that holds nothing else (it is the agent's PATH entry) and that only root can write.
install_node() {
  local node
  node="$(command -v node)" || fail 'node is not on the PATH'
  sudo install -d -m 755 "$TOOLS" "$TOOLS/node"
  sudo install -m 755 "$(readlink -f "$node")" "$TOOLS/node/node"
  sudo chown -R root:root "$TOOLS"
  sudo chmod -R go-w,a+rX "$TOOLS"
}

case "${1:-}" in
  setup)
    check_tools_path
    close_world_writable
    set_ptrace_scope
    # The Claude Code CLI at the version the factory pins (src/harness/claude-code.ts, the same package as its ciSetup).
    version="$(grep -oE "CLAUDE_CODE_VERSION = '[0-9]+\.[0-9]+\.[0-9]+'" src/harness/claude-code.ts | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' || true)"
    [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail 'could not read CLAUDE_CODE_VERSION from src/harness/claude-code.ts'
    install_node
    # Installed as the runner, then copied: the tools folder is root-owned, go-w, and holds the package and its links.
    stage="$(mktemp -d "$RUNNER_TEMP/bench-claude.XXXXXX")"
    npm install -g --prefix "$stage" "@anthropic-ai/claude-code@${version}"
    sudo cp -a "$stage/." "$TOOLS/"
    sudo chown -R root:root "$TOOLS"
    sudo chmod -R go-w,a+rX "$TOOLS"
    rm -rf "$stage"
    find_claude
    [ "$("$REVIEW_BENCH_REAL_CLAUDE" --version | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | head -n 1)" = "$version" ] || fail 'the installed claude is not the pinned version'
    make_account
    ;;
  stubsetup)
    # What the stub pass needs, without the Claude Code package: the node copy, the account, the closed checkout.
    check_tools_path
    close_world_writable
    set_ptrace_scope
    install_node
    make_account
    ;;
  probe)
    export REVIEW_BENCH_PROBE_ONLY=1 REVIEW_BENCH_AGENT_USER="$AGENT_USER" REVIEW_BENCH_AGENT_USER_DEDICATED=1 REVIEW_BENCH_OUT="$RUNNER_TEMP/bench-out"
    find_claude
    unset ANTHROPIC_API_KEY CLAUDE_CODE_OAUTH_TOKEN
    run_bench
    ;;
  stubpass)
    # The paid path with the fake reviewer, before any money is spent: the same account, the same `sudo -n`, the same node
    # copy, the same probe; one case, one trial. No credential is in this step's environment (and none is passed on).
    find_node
    unset ANTHROPIC_API_KEY CLAUDE_CODE_OAUTH_TOKEN REVIEW_BENCH_REAL_CLAUDE REVIEW_BENCH_PAID REVIEW_BENCH_MATRIX REVIEW_BENCH_PROBE_ONLY
    out="$RUNNER_TEMP/bench-stub-out"
    fake="$RUNNER_TEMP/bench-stub-fake.json"
    trap 'rm -rf "$out" "$fake"; final_account_sweep' EXIT
    rm -rf "$out" "$fake"
    install -d -m 700 "$out"
    # One finding on the file c01's change touches, at the first line of its first hunk.
    "$REVIEW_BENCH_NODE" -e '
      const fs = require("node:fs");
      const patch = fs.readFileSync(process.argv[1], "utf8");
      const file = /^\+\+\+ b\/(.+)$/m.exec(patch)[1];
      const line = Number(/^@@ -\d+(?:,\d+)? \+(\d+)/m.exec(patch)[1]);
      const finding = { id: "f1", severity: "low", file, line, title: "stub finding", body: "A finding of the dry run, made without a model.", status: "open" };
      fs.writeFileSync(process.argv[2], JSON.stringify({ findings: { findings: [finding], criteria: [] } }), { mode: 0o600 });
    ' test/bench/review/set/cases/c01/change.patch "$fake"
    (
      export BENCH_STUB=1 REVIEW_BENCH_FAKE="$fake" REVIEW_BENCH_AGENT_USER="$AGENT_USER" REVIEW_BENCH_AGENT_USER_DEDICATED=1 REVIEW_BENCH_OUT="$out"
      export REVIEW_BENCH_CASES=c01 REVIEW_BENCH_TRIALS=1 REVIEW_BENCH_CEILING_USD=1 REVIEW_BENCH_MODEL=stub REVIEW_BENCH_WALL_MINUTES=10
      run_bench
    ) || fail 'the stub pass failed: the paid step is skipped (see the log above for the reason)'
    "$REVIEW_BENCH_NODE" -e '
      const fs = require("node:fs");
      const out = process.argv[1];
      const summary = JSON.parse(fs.readFileSync(`${out}/default/summary.json`, "utf8"));
      const trial = JSON.parse(fs.readFileSync(`${out}/default/c01-1.json`, "utf8"));
      const problems = [];
      if (summary.incomplete !== false || !/^Complete:/.test(summary.firstLine)) problems.push(`the pass is not Complete: ${summary.firstLine}`);
      if (trial.ended !== "done" || trial.grade === null) problems.push(`the trial c01-1 ended ${trial.ended} and has ${trial.grade === null ? "no" : "a"} grade`);
      if (problems.length > 0) { console.log(`::error title=review-bench::the stub pass is wrong: ${problems.join("; ")}; the paid step is skipped`); process.exit(1); }
    ' "$out"
    ;;
  pass)
    check_settings
    [ -n "${ANTHROPIC_API_KEY:-}${CLAUDE_CODE_OAUTH_TOKEN:-}" ] || fail 'no model credential in the environment of this step'
    [ -z "${ANTHROPIC_API_KEY:-}" ] || [ -z "${CLAUDE_CODE_OAUTH_TOKEN:-}" ] || fail 'both model credentials are set; a pass uses exactly one'
    # benchagent is made for this job and used by nothing else: every process of it is killed after each run.
    trap final_account_sweep EXIT
    export REVIEW_BENCH_AGENT_USER="$AGENT_USER" REVIEW_BENCH_AGENT_USER_DEDICATED=1 REVIEW_BENCH_OUT="$RUNNER_TEMP/bench-out" REVIEW_BENCH_PAID=1
    find_claude
    export REVIEW_BENCH_WALL_MINUTES="$WALL_MINUTES"
    # The PR head commit (the workflow passes it as HEAD_SHA; empty on a manual start); only a full hex SHA is taken.
    if [[ "${HEAD_SHA:-}" =~ ^[0-9a-f]{40}$ ]]; then export REVIEW_BENCH_HEAD_SHA="$HEAD_SHA"; fi
    export REVIEW_BENCH_TRIALS="$TRIALS" REVIEW_BENCH_CEILING_USD="$CEILING" REVIEW_BENCH_MODEL="$MODEL"
    if [ "$CASES" != all ]; then export REVIEW_BENCH_CASES="$CASES"; fi
    REVIEW_BENCH_MATRIX="$(printf '[{"name":"default","level":"%s","model":"%s"}]' "$LEVEL" "$MODEL")"
    export REVIEW_BENCH_MATRIX
    run_bench
    ;;
  *)
    fail 'usage: ci.sh setup | stubsetup | probe | stubpass | pass'
    ;;
esac
