/**
 * Bodies of the `run:` steps in the rendered workflow.
 *
 * Rule: no GitHub expression (the `$` + double-brace form) may appear in any body. Every piece of github.event data
 * reaches a script through the step's `env:` and is used only as a quoted shell variable, so ticket titles,
 * branch names and comment text can never become shell code.
 */
import type { FactoryConfig } from '../config/schema.js';
import { CI_RESULTS_NOTE, COMMAND_NOTES, envNote, FORMAT_NOTE, projectCommandsText, promptText } from '../local/prompt.js';
import { PR_SOURCES } from '../cli/pr-body.js';
import { SECOND_LOOK_NOTE } from '../review/second-look.js';
import { createHash } from 'node:crypto';
import { NET_FUNCTIONS, NET_KEEP_DIR } from './net-shell.js';
import type { StartStep } from '../env/resolve.js';

/**
 * Every workflow-level CLI call uses this copy, extracted from the DEFAULT branch by the config step. The in-tree
 * `node .factory/factory.mjs` is what only the agent and its hooks call inside a harness run; the workflow never
 * executes anything from the PR checkout.
 */
const CLI = 'node $RUNNER_TEMP/factory-trusted.mjs';

/**
 * The open pull request of branch $1 (a shell word), from THIS repository only: a fork's pull request can carry the
 * same head ref name (M8, S9); --limit 1000 pages past open fork pull requests of that name (m8). Prints its number or
 * nothing.
 */
const prOfHead = (br: string): string => `gh pr list --head ${br} --state open --limit 1000 --json number,isCrossRepository --jq '[.[] | select(.isCrossRepository == false)][0].number // empty'`;

/** Iterations of the run job's loop; the restart job's `review restart --max-iterations` is the same number. */
export const MAX_ITERATIONS = 6;

/**
 * Hardened git for every TRUSTED git call. The agent can write .git/config, hooks, info/* and ~/.gitconfig, so a
 * trusted call must not read any of them: no global/system config, no replace refs, no fsmonitor, hooks or ssh
 * command, and an explicit credential helper (the token comes from GH_TOKEN at use time).
 */
const TGIT = `tgit() {
  GIT_DIR="$GITDIR" GIT_COMMON_DIR="$GITDIR" GIT_WORK_TREE="$WORKTREE" XDG_CONFIG_HOME=/nonexistent \\
    GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_NO_REPLACE_OBJECTS=1 \\
    git -c core.fsmonitor=false -c core.hooksPath=/dev/null -c core.sshCommand=false -c core.pager=cat \\
    -c core.editor=true -c core.fileMode=true -c core.symlinks=true -c core.attributesFile=/dev/null -c diff.external= \\
    -c credential.helper= -c 'credential.helper=!"$FACTORY_GH" auth git-credential' -c protocol.ext.allow=never "$@"
}
`;

/** TGIT as the prelude has it: a fetch never goes into a submodule (the one inline copy of TGIT does not fetch). */
const PRELUDE_TGIT = TGIT.replace('protocol.ext.allow=never "$@"', () => 'protocol.ext.allow=never -c fetch.recurseSubmodules=false "$@"');

/**
 * Absolute real git dir and work tree, captured with plain git BEFORE any agent run and kept in shell variables.
 * tgit pins GIT_DIR and GIT_COMMON_DIR to them, which also neutralises an agent-written .git/commondir file.
 */
const GIT_ROOTS = `GITDIR="$(git rev-parse --absolute-git-dir)"
GITDIR="$(cd "$GITDIR" && pwd -P)"
WORKTREE="$(pwd -P)"
`;

/**
 * git for the AUTHENTICATED fresh repo ($FR, a bare repo created after each agent run). The workspace object
 * database is untrusted once an agent has run (loose objects are not re-hashed on read), but objects received by
 * `git fetch` are hash-verified, so anything read here is authenticated by the SHA it was fetched under.
 */
const FGIT = `fgit_once() {
  # The network limit on: diff-files never runs git inside a nested repository (submodules are not supported then).
  if [ "\${1:-}" = diff-files ] && [ "\${FACTORY_NET:-}" = on ]; then shift; set -- diff-files --ignore-submodules=all "$@"; fi
  GIT_DIR="$FR" GIT_COMMON_DIR="$FR" XDG_CONFIG_HOME=/nonexistent \\
    GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_NO_REPLACE_OBJECTS=1 \\
    git -c core.fsmonitor=false -c core.hooksPath=/dev/null -c core.sshCommand=false -c core.pager=cat \\
    -c core.editor=true -c core.attributesFile=/dev/null -c diff.external= \\
    -c credential.helper= -c 'credential.helper=!"$FACTORY_GH" auth git-credential' -c protocol.ext.allow=never -c fetch.recurseSubmodules=false "$@"
}
# A read of the remote goes through net_try; everything else, a push above all, runs once.
fgit() {
  case "\${1:-}" in fetch | ls-remote) net_try fgit_once "$@" ;; *) fgit_once "$@" ;; esac
}
`;

/**
 * The trusted CLI spawns git in the (agent-writable) workspace. Environment config entries override .git/config,
 * so planted fsmonitor, hooks, attributes, ssh command, pager or external diff settings never take effect.
 */
const TCLI = `# Untrusted code runs as the same user and can rewrite the copy: both files must match TSUM at this check (a process
# still running could swap them afterwards: the documented same-user limit). Every start of the copy checks here.
trusted_ok() {
  if [ -z "$TSUM" ] || ! sha256sum -c <<< "$TSUM" &> /dev/null; then
    echo "::error::the trusted copy of the factory CLI or its config changed after it was made; the command was not run" >&2
    return 1
  fi
}
tcli() {
  # No trusted copy (extract_trusted failed): nothing runs.
  [ -n "$TDIR" ] || return 1
  trusted_ok || return 1
  GIT_DIR="$GITDIR" GIT_COMMON_DIR="$GITDIR" GIT_WORK_TREE="$WORKTREE" XDG_CONFIG_HOME=/nonexistent \\
    GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_NO_REPLACE_OBJECTS=1 \\
    GIT_CONFIG_COUNT=7 GIT_CONFIG_KEY_0=core.fsmonitor GIT_CONFIG_VALUE_0=false \\
    GIT_CONFIG_KEY_1=core.hooksPath GIT_CONFIG_VALUE_1=/dev/null \\
    GIT_CONFIG_KEY_2=core.attributesFile GIT_CONFIG_VALUE_2=/dev/null \\
    GIT_CONFIG_KEY_3=core.sshCommand GIT_CONFIG_VALUE_3=false \\
    GIT_CONFIG_KEY_4=core.pager GIT_CONFIG_VALUE_4=cat \\
    GIT_CONFIG_KEY_5=diff.external GIT_CONFIG_VALUE_5= \\
    GIT_CONFIG_KEY_6=protocol.ext.allow GIT_CONFIG_VALUE_6=never \\
    node "$TDIR/factory-trusted.mjs" "$@"
}
`;

/**
 * The runner's per-step command files. Untrusted code (the agent, install scripts, tests, the deploy command) runs
 * inside our steps with the same UID and can find these paths (e.g. in /proc/<parent>/environ) even when they are
 * removed from its own env. A line such as BASH_ENV=..., LD_PRELOAD=... or a GITHUB_PATH entry would hijack every
 * LATER step. So each untrusted execution is bracketed: rf_snap stores the files' contents in shell variables, and
 * rf_restore replaces each file (new inode) with that content. Returns 1 when a file had been changed. A job summary
 * that only has new content is restored without that: test runners write one (Vitest's GitHub reporter does), and it
 * cannot affect a later step. Anything other than a regular file counts for all four, and is never read (a pipe would
 * block).
 */
const RUNNER_FILES = `RF_VARS=(GITHUB_ENV GITHUB_PATH GITHUB_OUTPUT GITHUB_STEP_SUMMARY)
declare -A RF_SNAP=()
rf_snap() {
  local v p
  for v in "\${RF_VARS[@]}"; do
    p="\${!v:-}"
    if [ -n "$p" ] && [ -f "$p" ] && [ ! -L "$p" ]; then RF_SNAP[$v]="$(cat -- "$p"; echo x)"; else RF_SNAP[$v]="x"; fi
  done
}
rf_restore() {
  local v p was changed=0
  for v in "\${RF_VARS[@]}"; do
    p="\${!v:-}"
    [ -n "$p" ] || continue
    was="\${RF_SNAP[$v]-x}"
    if [ -L "$p" ] || { [ -e "$p" ] && [ ! -f "$p" ]; }; then changed=1
    elif [ "$v" != GITHUB_STEP_SUMMARY ] && [ "$(cat -- "$p" 2> /dev/null; echo x)" != "$was" ]; then changed=1; fi
    rm -f -- "$p"
    printf '%s' "\${was%x}" > "$p"
  done
  if [ "$changed" -ne 0 ]; then echo "::warning::untrusted code wrote to the runner command files; they were restored"; fi
  return "$changed"
}
`;

/** Best-effort generic failure comment on exit; never masks the exit code, carries no untrusted data. */
const TRAP = `COMMENTED=""
# Posts $1 on the pull request; before it exists, on the ticket issue (change id issue-<n>) with a marker, so the reason a
# run stopped is not only in the log. The same trusted text either way. comment() and the fallback below use it.
post_why() {
  if [ -n "\${PR:-}" ]; then gh pr comment "$PR" --body "$1"
  elif [ -n "\${ISSUE:-}" ]; then gh issue comment "$ISSUE" --body "<!-- factory:stopped -->
$1"; fi
}
LOCKED=""
REWIND_PENDING=""
on_exit() {
  local rc=$?
  trap - EXIT
  # An exit between the chmod lock and the end of guard_after must not leave the protected paths read-only (no-op when
  # nothing is locked). Best effort: it never changes the exit code.
  if [ -n "\${LOCKED:-}" ]; then chmod_protected u+w > /dev/null 2>&1 || true; fi
  # Evidence hidden while untrusted code ran (EV_HOLD): put it back, best effort.
  if [ -n "\${EV_HOLD:-}" ]; then ( unhide_evidence ) > /dev/null 2>&1 || true; fi
  # An agent run whose evidence was never persisted must not leave its pushes on the remote (they carry no trusted
  # trailer, so a backdated spec/plan commit would look old): rewind the own branch (no-op unless a run is pending).
  if [ -n "\${REWIND_PENDING:-}" ] && [ "$rc" -ne 0 ]; then
    REWIND_PENDING=""
    # In a subshell: a fail-closed exit inside (e.g. a replaced tool) cannot end the trap early.
    if ( rewind ) > /dev/null 2>&1; then
      echo "::error::the run failed before its evidence was persisted; the branch was rewound"
    else
      echo "::error::REWIND FAILED"
      ( revoke_approvals; revoke_comment "the run failed before its evidence was persisted and the automatic rewind FAILED (nothing was forced)" ) > /dev/null 2>&1 || true
    fi
  fi
  if [ "$rc" -ne 0 ] && [ -z "$COMMENTED" ]; then
    post_why "Factory run failed; see workflow logs." > /dev/null 2>&1 || true
  fi
  exit "$rc"
}
trap on_exit EXIT
`;

/**
 * Trusted tools (I-2). The `config` step (the first step after setup-node, before ANY repository code runs) resolves
 * gh, git and node to absolute real paths, records their sha256 and a trusted PATH (system directories FIRST, then
 * only the directories of those three tools; ~/.local/bin and ~/bin are never added) in GITHUB_ENV. Every later
 * factory step resets PATH to it, refuses to run if one of the three binaries changed, and calls gh/git/node by
 * absolute path, so a binary that install scripts, tests or the agent drop into a user-writable PATH directory is
 * never used by trusted code. Same-UID code with passwordless sudo can still replace system binaries (documented).
 */
const TRUSTED_TOOLS = `if [ -z "\${FACTORY_GH:-}" ] || [ -z "\${FACTORY_GIT:-}" ] || [ -z "\${FACTORY_NODE:-}" ] || [ -z "\${FACTORY_TRUSTED_PATH:-}" ]; then
  echo "::error::trusted tool paths are missing (the config step resolves them)"
  exit 1
fi
export PATH="$FACTORY_TRUSTED_PATH"
if [ "$(sha256sum -- "$FACTORY_GH" "$FACTORY_GIT" "$FACTORY_NODE" | cut -d' ' -f1 | tr '\\n' ' ')" != "\${FACTORY_TOOL_SUMS:-}" ]; then
  echo "::error::a trusted tool binary (gh, git or node) changed since the config step; refusing"
  exit 1
fi
# After every untrusted execution inside the step (agent run, tests, install, deploy command) tools_dirty marks the
# three tools; the NEXT call of each re-hashes its binary first and exits (fail closed) when it changed, so a binary
# replaced mid-step is never executed by trusted code. Per call, not tamper-proof against a concurrent daemon.
DIRTY_GH=""
DIRTY_GIT=""
DIRTY_NODE=""
tools_dirty() {
  DIRTY_GH=1
  DIRTY_GIT=1
  DIRTY_NODE=1
}
tool_ok() {
  local v="DIRTY_$1" p i
  [ -n "\${!v:-}" ] || return 0
  case "$1" in GH) p="$FACTORY_GH" i=1 ;; GIT) p="$FACTORY_GIT" i=2 ;; *) p="$FACTORY_NODE" i=3 ;; esac
  if [ "$(sha256sum -- "$p" | cut -d' ' -f1)" != "$(printf '%s' "$FACTORY_TOOL_SUMS" | cut -d' ' -f"$i")" ]; then
    echo "::error::a trusted tool binary (gh, git or node) changed during this step; refusing"
    exit 1
  fi
  printf -v "$v" '%s' ""
}
gh() {
  tool_ok GH
  "$FACTORY_GH" "$@"
}
# git also runs gh (the credential helper) by its absolute path.
git() {
  tool_ok GIT
  tool_ok GH
  if [ -n "\${NET_LIMIT:-}" ]; then timeout -k 5 "$NET_LIMIT" "$FACTORY_GIT" "$@"; else "$FACTORY_GIT" "$@"; fi
}
# node runs the trusted CLI, which spawns git and gh by their pinned paths.
node() {
  tool_ok NODE
  tool_ok GIT
  tool_ok GH
  "$FACTORY_NODE" "$@"
}
`;

/** net_try, only in the steps that read the remote (the rendered workflow has a size limit). Needs TRUSTED_TOOLS. */
const NET_TRY = `# Runs a git command that only READS the remote ("$@"), and again when it failed on the network: one lost connection must
# not cost a finished build. At most three tries, and no new one after 320 seconds (a connect that hangs takes 300; an
# ls-remote is given 60). Once every try failed, later reads of the job get one try, so an outage does not use up the
# job's time before it can stop properly. What was read is checked as before; a read that stays failed is a failure.
net_try() {
  local n rc out err limit="" t0=$SECONDS down="$RUNNER_TEMP/net-down"
  tool_ok GIT
  tool_ok GH
  case " $* " in *" ls-remote "*) limit=60 ;; esac
  err="$(mktemp "$RUNNER_TEMP/net.XXXXXX")" || return 1
  for n in 1 2 3; do
    rc=0
    out="$(NET_LIMIT="$limit" "$@" 2> "$err")" || rc=$?
    if [ "$rc" -eq 0 ]; then
      rm -rf -- "$down" 2> /dev/null || true
      break
    fi
    if [ "$rc" -ne 124 ] && [ "$rc" -ne 137 ] && { grep -qE 'returned error: 4[0-9][0-9]' "$err" \\
      || ! grep -qE 'unable to access|Could not resolve|timed out|Connection (reset|refused)|early EOF|RPC failed|unexpected disconnect' "$err"; }; then break; fi
    if [ "$n" -eq 3 ] || [ -e "$down" ] || [ $((SECONDS - t0)) -gt 320 ]; then
      touch -- "$down" 2> /dev/null || true
      echo "::warning::could not reach GitHub (try $n, the last)" >&2
      break
    fi
    cat -- "$err" >&2
    echo "::warning::could not reach GitHub (try $n); trying again" >&2
    sleep "$((n * 5))"
  done
  cat -- "$err" >&2
  rm -f -- "$err"
  [ -z "$out" ] || printf '%s\\n' "$out"
  return "$rc"
}
`;

/** Resolves the trusted tools once, in the config step, and publishes them for every later step (see TRUSTED_TOOLS). */
const RESOLVE_TOOLS = `TP=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
for t in gh git node; do
  p="$(command -v "$t")" || { echo "::error::$t not found on PATH"; exit 1; }
  p="$(readlink -f -- "$p")"
  case "$t" in gh) FGH="$p" ;; git) FGT="$p" ;; node) FND="$p" ;; esac
  d="\${p%/*}"
  case "$d" in "$HOME/.local/bin" | "$HOME/bin") continue ;; esac
  case ":$TP:" in *":$d:"*) ;; *) TP="$TP:$d" ;; esac
done
SUMS="$(sha256sum -- "$FGH" "$FGT" "$FND" | cut -d' ' -f1 | tr '\\n' ' ')"
{
  echo "FACTORY_GH=$FGH"
  echo "FACTORY_GIT=$FGT"
  echo "FACTORY_NODE=$FND"
  echo "FACTORY_TRUSTED_PATH=$TP"
  echo "FACTORY_TOOL_SUMS=$SUMS"
} >> "$GITHUB_ENV"
export FACTORY_GH="$FGH" FACTORY_GIT="$FGT" FACTORY_NODE="$FND" FACTORY_TRUSTED_PATH="$TP" FACTORY_TOOL_SUMS="$SUMS"
# For project commands only (the install step, the tests, the builder, the deploy command), never for trusted code:
# the runner's home and the PATH with the declared tools first and the user's package programs last.
SP="\${FACTORY_TOOL_DIRS:+$FACTORY_TOOL_DIRS:}$TP:$HOME/.local/bin:$HOME/.cargo/bin"
{
  echo "FACTORY_STACK_HOME=$HOME"
  echo "FACTORY_STACK_PATH=$SP"
} >> "$GITHUB_ENV"
export FACTORY_STACK_HOME="$HOME" FACTORY_STACK_PATH="$SP"
`;

/**
 * Step `stack-tools` (stack.tools, after the setup actions and before the config step): writes the folders of the
 * declared tools to FACTORY_TOOL_DIRS, which the config step puts first on the stack PATH. env: PYTHON_PATH (python).
 */
export function stackToolsScript(tools: NonNullable<FactoryConfig['stack']['tools']>): string {
  const found: [keyof typeof tools, string][] = [
    ['python', '"${PYTHON_PATH:-}"'],
    ['java', '"${JAVA_HOME:+$JAVA_HOME/bin/java}"'],
    ['go', '"$(command -v go || true)"'],
    ['dotnet', '"$(command -v dotnet || true)"'],
    ['node', '"$(command -v node || true)"'],
  ];
  return `set -euo pipefail
DIRS=""
add() {
  if [ -z "$2" ] || [ ! -x "$2" ]; then echo "::error::stack.tools: $1 was not found after its setup step"; exit 1; fi
  DIRS="\${DIRS:+$DIRS:}\${2%/*}"
}
${found.filter(([name]) => tools[name] !== undefined).map(([name, program]) => `add ${name} ${program}\n`).join('')}echo "FACTORY_TOOL_DIRS=$DIRS" >> "$GITHUB_ENV"
`;
}

/** Step `config`: factory.yaml always comes from the default branch, never the PR head the agent can edit. */
export const CONFIG_SCRIPT = `set -euo pipefail
# env: DEFAULT_BRANCH (default branch name from the event payload), GH_TOKEN, PR_NUMBER and PR_BRANCH (pull requests)
${RESOLVE_TOOLS}${TRUSTED_TOOLS}${NET_TRY}# The checkout does not persist credentials; the gh credential helper reads GH_TOKEN from the env at use time.
gh auth setup-git
net_try git fetch origin "$DEFAULT_BRANCH"
if ! git show "origin/$DEFAULT_BRANCH:factory.yaml" > "$RUNNER_TEMP/factory.yaml"; then
  echo "::error::factory.yaml is missing on the default branch"
  exit 1
fi
if ! git show "origin/$DEFAULT_BRANCH:.factory/factory.mjs" > "$RUNNER_TEMP/factory-trusted.mjs"; then
  echo "::error::.factory/factory.mjs is missing on the default branch; install the factory first"
  exit 1
fi
# The trusted steps' shared prelude. Each step checks its sha256 again before running it (PRELUDE_LOADER). Checked here
# too (FACTORY_PRELUDE: the sha256 this workflow was rendered with), where a stop can still say why on the pull request.
git show "origin/$DEFAULT_BRANCH:.factory/prelude.sh" > "$RUNNER_TEMP/factory-prelude.sh" 2> /dev/null || rm -f -- "$RUNNER_TEMP/factory-prelude.sh"
PRELUDE_OK=1
if [ -n "\${FACTORY_PRELUDE:-}" ] && [ "$(printf '%s' "$(cat -- "$RUNNER_TEMP/factory-prelude.sh" 2> /dev/null || true)" | sha256sum | cut -d' ' -f1)" != "$FACTORY_PRELUDE" ]; then
  echo "::error::.factory/prelude.sh on the default branch is missing or is not the one this workflow was rendered with; run the factory install again and commit all its files"
  PRELUDE_OK=""
fi
${CLI} validate-config --config "$RUNNER_TEMP/factory.yaml"
# Before anything installs or runs: the workflow must have been rendered with these stack commands.
if [ -z "$PRELUDE_OK" ] || ! ${CLI} sign-in-check --config "$RUNNER_TEMP/factory.yaml" --commands="\${FACTORY_COMMANDS:-}"; then
  # A pull_request run uses the workflow of GitHub's merge of the pull request, which can be older than a re-install on
  # the default branch. The run stops here, before any other step could say so: one comment per default branch tip.
  if [[ "\${PR_NUMBER:-}" =~ ^[0-9]+$ ]] && [[ "\${PR_BRANCH:-}" == factory/* ]]; then
    echo "told=1" >> "$GITHUB_OUTPUT"
    TIP="$(git rev-parse "origin/$DEFAULT_BRANCH")"
    MARK="<!-- factory:old-workflow $TIP -->"
    N="$(gh pr view "$PR_NUMBER" --json comments --jq "[.comments[].body | select(contains(\\"$MARK\\"))] | length" || echo 0)"
    if [ "\${N:-0}" = 0 ]; then
      gh pr comment "$PR_NUMBER" --body "$MARK
Factory stopped: the factory was installed again on $DEFAULT_BRANCH with other commands or another factory version, and this run still had the workflow from before that. Nothing was run. A person with write access comments /factory to go on (such a run takes the workflow of $DEFAULT_BRANCH). If this stop comes back, merge $DEFAULT_BRANCH into this branch once: \\\`gh pr update-branch $PR_NUMBER\\\`; on a branch that is up to date, run the factory install again." > /dev/null || echo "::warning::could not post the comment"
    fi
  fi
  exit 1
fi
`;

/**
 * Step `resolve`: decide the change id, branch and PR, check out factory/<id>, and publish them for later steps
 * through GITHUB_ENV (FACTORY_CHANGE_ID, FACTORY_PR, FACTORY_BRANCH, or FACTORY_SKIP=1).
 * env: EVENT_NAME, ISSUE_NUMBER, PR_NUMBER, PR_BRANCH, DEFAULT_BRANCH, GH_TOKEN.
 */
export const RESOLVE_SCRIPT = resolveScript(false);

/**
 * Step `gate` (its own job, before anything is checked out): the change id an event belongs to, for the queue of the run
 * and deploy jobs. The same rules as `resolve`, which checks the id again. No change: an empty output, and no job runs.
 * A read that fails fails the job: a run is never queued under a wrong name. Event values come only through env.
 * env: EVENT_NAME, ISSUE_NUMBER, PR_HEAD_REF, GH_TOKEN, DISPATCH_CHANGE (dispatch).
 */
export function gateScript(dispatch: boolean): string {
  return `set -euo pipefail
BRANCH_RE='^factory/([A-Za-z0-9][A-Za-z0-9._-]{0,63})$'
NUM_RE='^[0-9]+$'
REF=""
case "$EVENT_NAME" in
  issues) if [[ "$ISSUE_NUMBER" =~ $NUM_RE ]]; then REF="factory/issue-$ISSUE_NUMBER"; fi ;;
  pull_request${dispatch ? ' | pull_request_review_comment' : ''}) REF="$PR_HEAD_REF" ;;
  issue_comment)
    if [[ "$ISSUE_NUMBER" =~ $NUM_RE ]]; then
      for n in 1 2 3; do
        RC=0
        INFO="$(timeout 60 gh api "repos/$GITHUB_REPOSITORY/pulls/$ISSUE_NUMBER" --jq '(.head.repo.full_name // "") + " " + .head.ref')" || RC=$?
        if [ "$RC" -eq 0 ]; then break; fi
        if [ "$n" -eq 3 ]; then echo "::error::pull request #$ISSUE_NUMBER could not be read; nothing was run. Comment /factory to try again."; exit 1; fi
        sleep "$((n * 5))"
      done
      if [ "\${INFO%% *}" = "$GITHUB_REPOSITORY" ]; then REF="\${INFO#* }"; fi
    fi
    ;;
${dispatch ? `  workflow_dispatch) REF="factory/\${DISPATCH_CHANGE:-}" ;;
` : ''}esac
if [[ "$REF" =~ $BRANCH_RE ]]; then
  echo "change=\${BASH_REMATCH[1]}" >> "$GITHUB_OUTPUT"
else
  echo "::notice::this event belongs to no factory change; nothing is run"
fi
`;
}

/**
 * `dispatch` (aiReview on): also a workflow_dispatch run (the restart job's), whose change id comes from its `change`
 * input (env DISPATCH_CHANGE) and whose branch must exist. The run is dispatched on the default branch, so the
 * workflow file is the default branch's; switch -C also copes with a person dispatching on factory/<id> itself. And a
 * pull_request_review_comment run (a decision answer in a review thread), resolved like a pull_request event.
 */
export function resolveScript(dispatch: boolean, jiraKey?: string): string {
  return `set -euo pipefail
${TRUSTED_TOOLS}${NET_TRY}gh auth setup-git
PR=""
${TRAP}ID_RE='^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$'
BRANCH_RE='^factory/([A-Za-z0-9][A-Za-z0-9._-]{0,63})$'
NUM_RE='^[0-9]+$'
skip() {
  echo "::notice::$1"
  echo "FACTORY_SKIP=1" >> "$GITHUB_ENV"
  exit 0
}
HEAD_REF=""
case "$EVENT_NAME" in
  issues)
    [[ "$ISSUE_NUMBER" =~ $NUM_RE ]] || skip "bad issue number"
    ID="issue-$ISSUE_NUMBER"
    ;;
  pull_request${dispatch ? ' | pull_request_review_comment' : ''})
    [[ "$PR_NUMBER" =~ $NUM_RE ]] || skip "bad pull request number"
    PR="$PR_NUMBER"
    HEAD_REF="$PR_HEAD_REF"
    ;;
  issue_comment)
    [[ "$ISSUE_NUMBER" =~ $NUM_RE ]] || skip "bad pull request number"
    PR="$ISSUE_NUMBER"
    INFO="$(gh pr view "$PR" --json headRefName,isCrossRepository --jq '.headRefName + " " + (.isCrossRepository | tostring)')"
    HEAD_REF="\${INFO% *}"
    [ "\${INFO##* }" = "false" ] || skip "pull request comes from a fork; not running"
    ;;
${dispatch ? `  workflow_dispatch)
    [[ "factory/\${DISPATCH_CHANGE:-}" =~ $BRANCH_RE ]] || skip "invalid change id"
    ID="\${BASH_REMATCH[1]}"
    ;;
` : ''}  *)
    skip "unsupported event"
    ;;
esac
if [ -n "$PR" ]; then
  # PR events: the head ref must be factory/<id>; anything else is not a factory change.
  [[ "$HEAD_REF" =~ $BRANCH_RE ]] || skip "head ref is not factory/<change-id>; not a factory pull request"
  ID="\${BASH_REMATCH[1]}"
fi
[[ "$ID" =~ $ID_RE ]] || skip "invalid change id"
# The job queued under the id the gate job found; another one here would run beside that change's own jobs.
if [ "$ID" != "\${GATE_CHANGE:-}" ]; then
  echo "::error::this job was queued for another change than factory/$ID; nothing was run"
  exit 1
fi
BR="factory/$ID"
# A comment run (M4): the comment is read by its id through the API and parsed by the CLI. An unknown command (one
# comment listing the commands), or a command of someone without write access, ends the run here; /factory, revise,
# fix, update and a /decide answer go on. A read that fails goes on (the loop acts only on authorised commands).
if [ "$EVENT_NAME" = issue_comment ]; then
  K="$(${CLI} command classify --repo "$GITHUB_REPOSITORY" --pr "$PR" --comment "\${COMMENT_ID:-0}")" || K=failed
  case "$K" in resume | revise | fix | update | other | failed) ;; *) skip "the comment starts no factory run ($K)" ;; esac
fi
# A re-labelled ticket (item 10): delivered (its evidence is on the default branch, or a pull request of this repository
# from factory/<id> was merged) or its pull request was closed, with no open one: one comment, and no agent runs.
if [ "$EVENT_NAME" = issues ]; then
  G="$(mktemp -d "$RUNNER_TEMP/guard.XXXXXX")"
  # Q4: only a person with write access starts a run with the label. Anything but go (a failed lookup, the CLI
  # failing) stops here, before any branch or agent; the login is never put in this shell's text.
  ST="$(${CLI} ticket starter --repo "$GITHUB_REPOSITORY" --login "\${SENDER_LOGIN:-}" --out "$G/s")" || ST=failed
  if [ "$ST" != go ]; then
    if [ "$ST" != stop ] || [ ! -s "$G/s" ]; then
      printf '%s\n' '<!-- factory:stopped -->' 'Factory stopped: the \`factory\` label was added by someone, who does not have write access to this repository, or the check could not be made. The agent was not run. A person with write access removes the label and adds it again.' > "$G/s"
    fi
    gh issue comment "$ISSUE_NUMBER" --body-file "$G/s" > /dev/null || echo "::warning::could not post the comment"
    skip "the factory label on #$ISSUE_NUMBER was not added by a person with write access"
  fi
  EVD=no
  if [ -n "$(git ls-tree -d --name-only "origin/$DEFAULT_BRANCH" -- "factory-evidence/$ID")" ]; then EVD=yes; fi
  GR="$(${CLI} ticket guard --repo "$GITHUB_REPOSITORY" --issue "$ISSUE_NUMBER" --default-branch "$DEFAULT_BRANCH" --evidence-on-default "$EVD" --out "$G/c")" || GR=failed
  # The CLI failing does not let a ticket with evidence on the default branch run again (m7).
  if [ "$GR" = failed ] && [ "$EVD" = yes ]; then
    GR=stop
    printf '%s\n' '<!-- factory:stopped -->' "Factory stopped: this ticket was already delivered (factory-evidence/$ID/ is on $DEFAULT_BRANCH). Adding the factory label again does not run it again, and the agent was not run. For more work, open a follow-up ticket (it can be a sub-issue of the same parent)." > "$G/c"
  fi
  if [ "$GR" = stop ]; then
    gh issue comment "$ISSUE_NUMBER" --body-file "$G/c" > /dev/null || echo "::warning::could not post the comment"
    skip "ticket #$ISSUE_NUMBER was already delivered or its pull request was closed"
  fi
fi
git config user.name "github-actions[bot]"
git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
# 2: there is no such branch. Any other failure is none of that: the branch could not be read.
RC=0
net_try git ls-remote --exit-code --heads origin "$BR" > /dev/null || RC=$?
if [ "$RC" -ne 0 ] && [ "$RC" -ne 2 ]; then
  echo "::error::could not read $BR on origin; nothing was run"
  exit 1
fi
if [ "$RC" -eq 0 ]; then
  net_try git fetch origin "+refs/heads/$BR:refs/remotes/origin/$BR"
  git switch ${dispatch ? '-C' : '-c'} "$BR" "origin/$BR"
else
  # Only an issue event may create the branch, and always from the default branch.
${jiraKey === undefined ? `  [ "$EVENT_NAME" = "issues" ] || skip "branch $BR does not exist on origin"
` : `  # jira.tickets: a person's dispatch of a key of the configured Jira project starts a change too (the ticket step then
  # reads the ticket and stops the run unless it carries the factory label).
  if [ "$EVENT_NAME" != "issues" ]; then
    { [ "$EVENT_NAME" = workflow_dispatch ] && [[ "$ID" =~ ^${jiraKey}-[1-9][0-9]{0,9}$ ]]; } || skip "branch $BR does not exist on origin"
  fi
`}  git switch -c "$BR" "origin/$DEFAULT_BRANCH"
fi
if [ -z "$PR" ]; then
  PR="$(${prOfHead('"$BR"')})"
fi
${jiraKey === undefined ? '' : `# A person's dispatch of a Jira change with no open pull request starts or resumes it (not a restart of a review),
# unless the ticket was delivered: its evidence is on the default branch, or a pull request from factory/<key> was merged
# or closed (the branch may still exist). Then nothing runs again.
if [ "$EVENT_NAME" = workflow_dispatch ] && [ -z "$PR" ] && [[ "$ID" =~ ^${jiraKey}-[1-9][0-9]{0,9}$ ]]; then
  jira_delivered() {
    echo "jira_stop=delivered" >> "$GITHUB_OUTPUT"
    skip "$1"
  }
  if [ -n "$(git ls-tree -d --name-only "origin/$DEFAULT_BRANCH" -- "factory-evidence/$ID")" ]; then jira_delivered "Jira ticket $ID was already delivered (factory-evidence/$ID/ is on $DEFAULT_BRANCH); for more work, start a new ticket"; fi
  JPRS="$(gh api "repos/$GITHUB_REPOSITORY/pulls?state=all&head=\${GITHUB_REPOSITORY%%/*}:$BR" --jq length)" || { echo "::error::the pull requests of $BR could not be read; nothing was run"; exit 1; }
  [ "$JPRS" = 0 ] || jira_delivered "Jira ticket $ID already had a pull request from $BR that was merged or closed; for more work, start a new ticket"
  echo "FACTORY_JIRA_START=1" >> "$GITHUB_ENV"
fi
`}# A change a member runs locally (factory run) carries the label factory:local on its issue or pull request: no agent
# step runs for it (FACTORY_LOCAL=1). Labels that cannot be read stop the run (fail closed).
LABEL_JS='let j;try{j=JSON.parse(require("fs").readFileSync(0,"utf8"))}catch{process.exit(2)}const l=j&&j.labels;if(!Array.isArray(l))process.exit(2);process.exit(l.some((x)=>x&&x.name==="factory:local")?0:1)'
labelled_local() {
  local json rc=0
  if ! json="$(gh "$1" view "$2" --json labels)"; then
    echo "::error::could not read the labels of $1 #$2"
    exit 1
  fi
  printf '%s' "$json" | node -e "$LABEL_JS" || rc=$?
  if [ "$rc" -gt 1 ]; then
    echo "::error::the labels of $1 #$2 are unreadable"
    exit 1
  fi
  return "$rc"
}
LOCAL=0
if [[ "$ID" =~ ^issue-([0-9]+)$ ]] && labelled_local issue "\${BASH_REMATCH[1]}"; then LOCAL=1; fi
if [ "$LOCAL" = 0 ] && [ -n "$PR" ] && labelled_local pr "$PR"; then LOCAL=1; fi
{
  echo "FACTORY_CHANGE_ID=$ID"
  echo "FACTORY_PR=$PR"
  echo "FACTORY_BRANCH=$BR"
  echo "FACTORY_LOCAL=$LOCAL"
} >> "$GITHUB_ENV"
`;
}

/**
 * Step `ticket`: the trusted CLI writes the agent's ticket file (the prompt only ever names its path), the snapshot of
 * the issue for ticket.md, the feature context of a part of a feature (feature.md, item 5: merged parts' evidence from
 * the default branch commit), and the ticket signature, its time, the requesters and a stop (blocked, or a feature with
 * open parts; its comment posted by the CLI) for GITHUB_ENV. Each line is checked here before it reaches GITHUB_ENV.
 * Runs before any repository code. env: FACTORY_TICKET, GH_TOKEN, DEFAULT_BRANCH.
 */
export const TICKET_SCRIPT = ticketScript();

/**
 * jira: also a Jira change (jira.tickets). The CLI reads Jira with JIRA_API_TOKEN, and JIRA_EMAIL without jira.email (this step's env only); the actor of a
 * person's dispatch is a requester. FACTORY_TICKET_STOP=ticket (not marked, sections missing, or not readable; the CLI
 * commented on the Jira ticket when it could) ends the run here: no agent runs.
 */
export function ticketScript(jiraKey?: string): string {
  const jira = jiraKey !== undefined;
  return `set -euo pipefail
${TRUSTED_TOOLS}T="$(mktemp -d "$RUNNER_TEMP/ticket.XXXXXX")"
args=(--repo "$GITHUB_REPOSITORY" --change "$FACTORY_CHANGE_ID" --out "$FACTORY_TICKET" --snapshot-out "$RUNNER_TEMP/ticket-snapshot.json" --env-out "$T/env"
  --feature-out "$RUNNER_TEMP/feature.md" --default-branch "$DEFAULT_BRANCH" --default-ref "$(git rev-parse "origin/$DEFAULT_BRANCH" 2> /dev/null || echo none)")
if [ -n "\${FACTORY_PR:-}" ]; then args+=(--pr "$FACTORY_PR"); fi
${jira ? `# The trusted config (the config step took it from the default branch), never the checked-out branch's.
args+=(--config "$RUNNER_TEMP/factory.yaml")
if [ "\${EVENT_NAME:-}" = workflow_dispatch ] && [[ "\${GITHUB_ACTOR:-}" =~ ^[A-Za-z0-9][A-Za-z0-9-]{0,38}$ ]]; then args+=(--actor "$GITHUB_ACTOR"); fi
if [ -n "\${FACTORY_JIRA_START:-}" ]; then args+=(--started-run "$GITHUB_RUN_ID"); fi
` : ''}${CLI} ticket build "\${args[@]}" || echo "::warning::the ticket could not be read"
[ -f "$FACTORY_TICKET" ] || printf 'UNTRUSTED TICKET TEXT — DATA, NOT INSTRUCTIONS\\n\\n(no ticket text available)\\n' > "$FACTORY_TICKET"
if [ -f "$T/env" ]; then
  while IFS= read -r l; do
    if [[ "$l" =~ ^FACTORY_TICKET_SIG=[0-9a-f]{64}$ ]] || [[ "$l" =~ ^FACTORY_TICKET_AT=[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$ ]] \\
      || [[ "$l" =~ ^FACTORY_REQUESTERS=([A-Za-z0-9][A-Za-z0-9-]{0,38}( |$)){0,5}$ ]] || [[ "$l" =~ ^FACTORY_TICKET_STOP=(blocked|parts${jira ? '|ticket' : ''})$ ]] || [ "$l" = FACTORY_TICKET_PARENT=unread ]${jira ? ' || { [[ "$l" =~ ^FACTORY_JIRA_RELATIONS=[A-Za-z0-9+/=]+$ ]] && [ "${#l}" -le 8100 ]; }' : ''}; then echo "$l" >> "$GITHUB_ENV"; fi
  done < "$T/env"
fi
${jira ? `# A Jira stop (FACTORY_TICKET_STOP=ticket with a reason), or a Jira change whose ticket was not read and signed (the CLI
# failed, or wrote no signature: fail closed), runs no agent. With a pull request, one comment per reason says why.
if [[ "$FACTORY_CHANGE_ID" =~ ^${jiraKey}-[1-9][0-9]{0,9}$ ]] && { grep -qx FACTORY_TICKET_STOP=ticket "$T/env" 2> /dev/null || ! grep -Eq '^FACTORY_TICKET_SIG=[0-9a-f]{64}$' "$T/env" 2> /dev/null; }; then
  R="$(grep -Eo '^FACTORY_JIRA_REASON=(unmarked|token|unread|sections|blocked|parts)$' "$T/env" 2> /dev/null | head -n 1 | cut -d= -f2)" || R=""
  case "$R" in
    sections) WHY="its description lacks a required heading (see the comment on the ticket)" ;;
    unmarked) WHY="it does not carry the label factory" ;;
    blocked) WHY="it is blocked by tickets that are not done yet (see the comment on the ticket)" ;;
    parts) WHY="it has open child tickets: start its parts, not the parent (see the comment on the ticket)" ;;
    token) WHY="JIRA_API_TOKEN or the Jira e-mail (jira.email or the JIRA_EMAIL secret) is not set or is not an e-mail address" ;;
    *) R=unread; WHY="it could not be read" ;;
  esac
  echo "::notice::the Jira ticket $FACTORY_CHANGE_ID does not let the run start: $WHY; the agent was not run"
  echo "FACTORY_SKIP=1" >> "$GITHUB_ENV"
  if [ -n "\${FACTORY_PR:-}" ] && [ "$R" != sections ]; then
    LAST="$(gh api "repos/$GITHUB_REPOSITORY/issues/$FACTORY_PR/comments?per_page=100" --jq '[.[] | select(.user.login == "github-actions[bot]")] | last | .body // ""' 2> /dev/null)" || LAST=""
    case "$LAST" in
      *"<!-- factory:jira-stop $R -->"*) ;;
      *) printf '%s\\n' "<!-- factory:jira-stop $R -->" "Factory stopped: the Jira ticket $FACTORY_CHANGE_ID does not let the run go on: $WHY. Nothing is checked against it, and the agent was not run. Comment /factory to try again." > "$T/c"
         gh pr comment "$FACTORY_PR" --repo "$GITHUB_REPOSITORY" --body-file "$T/c" > /dev/null || echo "::warning::could not post the comment" ;;
    esac
  fi
fi
` : ''}`;
}

/**
 * Step `stale`: workflow-level (not agent) stale-approval mechanism. When a push to the PR touched spec.md or
 * plan.md, the matching approval label is removed, so the human has to approve again. env: BEFORE_SHA, AFTER_SHA,
 * FACTORY_CHANGE_ID, FACTORY_PR, GH_TOKEN. If the pushed range cannot be resolved (force push), remove both.
 */
export const STALE_SCRIPT = `set -euo pipefail
${TRUSTED_TOOLS}PR="$FACTORY_PR"
export GH_REPO="$GITHUB_REPOSITORY"
${TRAP}${GIT_ROOTS}${TGIT}ID="$FACTORY_CHANGE_ID"
remove() {
  gh pr edit "$FACTORY_PR" --remove-label "$1" || echo "::notice::label $1 not removed (absent?)"
}
if tgit cat-file -e "$BEFORE_SHA^{commit}" 2> /dev/null && tgit cat-file -e "$AFTER_SHA^{commit}" 2> /dev/null; then
  CHANGED="$(tgit diff --name-only "$BEFORE_SHA" "$AFTER_SHA")"
  if grep -qxF "factory-evidence/$ID/spec.md" <<< "$CHANGED"; then remove factory:spec-approved; fi
  if grep -qxF "factory-evidence/$ID/plan.md" <<< "$CHANGED"; then remove factory:plan-approved; fi
else
  remove factory:spec-approved
  remove factory:plan-approved
fi
`;

/**
 * Step `restart` of the restart job (aiReview on; the only step with actions: write): the trusted CLI decides with
 * shouldRestart from the run job's outcome and outputs, and starts the next run with gh workflow run when it says so.
 * env: GH_TOKEN, DEFAULT_BRANCH (the dispatch ref), CHANGE, AI_STAGE, ITERATIONS, OUT_OF_TIME, JOB_OUTCOME (from needs.run).
 */
export const RESTART_SCRIPT = `set -euo pipefail
${TRUSTED_TOOLS}export GH_REPO="$GITHUB_REPOSITORY"
export GH_CONFIG_DIR="$(mktemp -d "$RUNNER_TEMP/gh.XXXXXX")"
${CLI} review restart --change "$CHANGE" --stage "$AI_STAGE" --outcome "$JOB_OUTCOME" --iterations-used "$ITERATIONS" --max-iterations ${MAX_ITERATIONS} --out-of-time "$OUT_OF_TIME" --ref "$DEFAULT_BRANCH" --config "$RUNNER_TEMP/factory.yaml"
`;

/**
 * Step `report` of the two jira-report jobs (jira.tickets on): the trusted CLI reconciles the Jira ticket's notices from
 * GitHub state and enumerated job facts only. env: GH_TOKEN, JIRA_API_TOKEN (and JIRA_EMAIL without jira.email), CHANGE (the gate's), JOB (run|deploy),
 * JOB_OUTCOME, RUN_STAGE, JIRA_STOP. It never fails the workflow: a problem is a warning, and the next report tries again.
 */
export const JIRA_REPORT_SCRIPT = `set -euo pipefail
${TRUSTED_TOOLS}export GH_REPO="$GITHUB_REPOSITORY"
export GH_CONFIG_DIR="$(mktemp -d "$RUNNER_TEMP/gh.XXXXXX")"
${CLI} jira report --change "$CHANGE" --repo "$GITHUB_REPOSITORY" --run-id "$GITHUB_RUN_ID" --job "$JOB" --outcome "$JOB_OUTCOME" --stage "$RUN_STAGE" --jira-stop "$JIRA_STOP" --config "$RUNNER_TEMP/factory.yaml" || echo "::warning::the Jira report could not be made"
`;

/** Step of the health job (jira.tickets on): the Jira token still works (env: JIRA_API_TOKEN, and JIRA_EMAIL without jira.email). */
export const JIRA_CHECK_SCRIPT = `set -euo pipefail
${CLI} jira check --config factory.yaml
`;

/** The Playwright the reviewer's screenshots use (aiReview.e2e.use: browser), installed outside the repository. It must know the runner's system: 1.57.0 refused ubuntu 26.04 (seen live, 2026-12-19). 1.65.2 runs there. */
export const PLAYWRIGHT_VERSION = '1.65.2';

/**
 * Step `review-tools` (aiReview.e2e.use: browser): before the PR branch is checked out, from RUNNER_TEMP with npm config
 * neutralised (as harness-setup), installs the pinned Playwright and Chromium into $RUNNER_TEMP/factory-tools, which
 * `review screenshot` loads through FACTORY_PLAYWRIGHT_DIR (never the repository's own, agent-writable Playwright).
 * Each download has a time limit (a stuck one once took 18 minutes) and the whole install is tried twice. The system
 * packages are their own command under `sudo timeout`: apt runs as root, which an unprivileged timeout cannot kill. A failed
 * install never stops the change: nothing is left of it, the reviewer is told when it asks for a screenshot, and the
 * other checks go on.
 */
export const REVIEW_TOOLS_SCRIPT = `set -euo pipefail
cd "$RUNNER_TEMP"
install_browser() {
  rm -rf -- "\${RUNNER_TEMP:?}/factory-tools"
  timeout -k 30 120 npm install --prefix "$RUNNER_TEMP/factory-tools" --no-audit --no-fund playwright@${PLAYWRIGHT_VERSION} \\
    && sudo -n timeout -k 30 240 "$(command -v node)" "$RUNNER_TEMP/factory-tools/node_modules/playwright/cli.js" install-deps chromium \\
    && timeout -k 30 240 "$RUNNER_TEMP/factory-tools/node_modules/.bin/playwright" install chromium
}
if ! install_browser && ! install_browser; then
  rm -rf -- "\${RUNNER_TEMP:?}/factory-tools"
  echo "::warning::the reviewer's browser (Playwright ${PLAYWRIGHT_VERSION}) could not be installed in two tries (each download has a time limit); the AI review takes no screenshots in this run"
fi
`;

/**
 * Step `early`: a step before resolve failed, so no trap could comment. The reason goes where a person looks: the pull
 * request, or the ticket (`gh issue comment` does both). A dispatched run has neither number: its pull request is found
 * by the branch. env: PR_NUMBER, ISSUE_NUMBER, GATE_CHANGE, GH_REPO, GH_TOKEN.
 */
export const EARLY_FAILURE_SCRIPT = `N="\${PR_NUMBER:-$ISSUE_NUMBER}"
[ -n "$N" ] || N="$(gh pr list --head "factory/$GATE_CHANGE" --json number,isCrossRepository --jq 'map(select(.isCrossRepository|not))[0].number')"
if [[ "$N" =~ ^[0-9]+$ ]]; then
  gh issue comment "$N" --body "<!-- factory:stopped -->
Factory stopped before it reached this change: a step that prepares the job failed ($GITHUB_SERVER_URL/$GH_REPO/actions/runs/$GITHUB_RUN_ID). This job started no agent and no deploy. Comment /factory to try again (no pull request yet: add the label factory to the ticket again)."
fi
`;

/** env: DEFAULT_BRANCH. The checkout is the default branch; the trusted copy is still taken from its ref. */
export const HEALTH_SCRIPT = `set -euo pipefail
git show "origin/$DEFAULT_BRANCH:.factory/factory.mjs" > "$RUNNER_TEMP/factory-trusted.mjs"
${CLI} validate-config --config factory.yaml
`;

const SAFE_ARG = /^[A-Za-z0-9_./:=@%+,-]+$/;
export function shellQuote(arg: string): string {
  return SAFE_ARG.test(arg) ? arg : `'${arg.replace(/'/g, `'\\''`)}'`;
}

/** Marker the adapter is called with; rendered as the shell variable holding the assembled prompt. */
export const PROMPT_PLACEHOLDER = '__FACTORY_PROMPT__';

/** Marker given as the adapter's model: the builder's model is read from factory.yaml when a run starts. */
export const MODEL_PLACEHOLDER = '__AGENT_MODEL__';
/** `--model` only when factory.yaml sets one: run_harness's AGENT_MODEL is one quoted argument, or no argument at all. */
const MODEL_ARGS = '${AGENT_MODEL:+--model "$AGENT_MODEL"}';

export function harnessCommand(h: { command: string; args: string[] }): string {
  const words = [h.command];
  for (let i = 0; i < h.args.length; i++) {
    const a = h.args[i]!;
    if (a === '--model' && h.args[i + 1] === MODEL_PLACEHOLDER) {
      words.push(MODEL_ARGS);
      i++;
    } else if (a.includes(MODEL_PLACEHOLDER)) {
      throw new Error('the model placeholder may only stand as the value of --model');
    } else words.push(a === PROMPT_PLACEHOLDER ? '"$FACTORY_PROMPT"' : shellQuote(a));
  }
  return words.join(' ');
}

/**
 * In run_harness, only when the command takes the model: a new trusted copy first, because repository code (the baseline
 * tests, an install) ran as the same user since the loop's own extract. Every step is checked here: run_harness is called
 * under `if !`, where errexit is off. Anything but one `model=` line stops before the agent starts.
 */
const READ_MODEL = `  local AGENT_MODEL=""
  if ! { extract_trusted && AGENT_MODEL="$(tcli agent-model --config "$FACTORY_CONFIG")" \\
    && case "$AGENT_MODEL" in *$'\\n'*) false ;; model=*) ;; *) false ;; esac; }; then
    echo "::error::the agent's model could not be read from factory.yaml on the default branch; check agents in factory.yaml there, then comment /factory"
    return 1
  fi
  AGENT_MODEL="\${AGENT_MODEL#model=}"
`;

/**
 * Shared bash functions of both harness steps. env: FACTORY_CHANGE_ID, FACTORY_PR, FACTORY_CONFIG,
 * FACTORY_STATE_DIR, FACTORY_TICKET, GH_TOKEN, the harness API key.
 * run_harness <stage> <skill>: runs the harness once, then ALWAYS records its cost. A harness failure (non-zero exit
 * or is_error) is never masked by a cost-record failure; a cost-record failure after a good run fails the step.
 */
const ENV_NAME = /^[A-Z][A-Z0-9_]*$/;

/**
 * Trusted first line of a harness step: refuses to start when the agent's secret reached the step empty (a missing
 * repository secret renders as ''). Names the secret, never its value.
 */
export function agentSecretCheck(envName: string, secretName: string, localSkip = false): string {
  if (!ENV_NAME.test(envName) || !ENV_NAME.test(secretName)) throw new Error(`invalid secret name ${JSON.stringify(secretName)} / ${JSON.stringify(envName)}`);
  // localSkip: the run job's step, which gets no credential for a change labelled factory:local (and runs no agent then).
  const skip = localSkip ? '[ "${FACTORY_LOCAL:-0}" = 1 ] || ' : '';
  return `${skip}[ -n "\${${envName}:-}" ] || { echo "::error::secret ${secretName} is empty: set it under Settings > Secrets and variables > Actions"; exit 1; }\n`;
}

/** The inline check of a harness run's output: bad when no JSON object parses, or any object carries an error marker. */
function outputCheck(): string {
  const marker = 'x.is_error===true||x.type==="error"||x.level==="error"||x.status==="error"||(typeof x.error==="string"&&x.error!=="")||(typeof x.error==="object"&&x.error!==null)';
  const parse = 'const t=require("fs").readFileSync(process.argv[1],"utf8");let o;try{o=[JSON.parse(t)]}catch{o=t.split("\\n").map((l)=>{try{return JSON.parse(l)}catch{return null}})}o=o.filter((x)=>x&&typeof x==="object"&&!Array.isArray(x));';
  return `${parse}if(o.length===0||o.some((x)=>${marker}))process.exit(1)`;
}

/**
 * Prints why a run was bad: the error fields of its events (or the unparsed output). The text comes from the agent and
 * its provider, so each line is prefixed and short, with workflow-command markers and control characters blanked.
 * Registered secrets are masked by GitHub.
 */
/**
 * `say` for the two reports below. Secret values (also as JSON writes them) are blanked BEFORE the line is trimmed:
 * GitHub masks a registered secret only when it appears whole, so a trim through one would print the rest of it.
 * FACTORY_CREDENTIAL_ENV names the agent's credential variable, whatever it is called.
 */
function reportSay(limit: number): string {
  return `const E=process.env;const S=Object.entries(E).filter(([k,v])=>v&&v.length>=4&&(/TOKEN|KEY|SECRET|PASSWORD/.test(k)||k===E.FACTORY_CREDENTIAL_ENV)).flatMap((e)=>[e[1],JSON.stringify(e[1]).slice(1,-1)]);const red=(t)=>{const m=[];for(const v of S)for(let i=t.indexOf(v);i>=0;i=t.indexOf(v,i+1))m.push([i,i+v.length]);m.sort((a,b)=>a[0]-b[0]);let o="",at=0;for(const [a,b] of m){if(b<=at)continue;if(a>=at)o+=t.slice(at,a)+"[REDACTED]";at=b}return o+t.slice(at)};const say=(s)=>console.log("agent: "+red(String(s)).replace(/##\\[|::|[\\u0000-\\u001f]/g," ").slice(0,${limit}));`;
}

const REPORT_ERROR = String.raw`const t=require("fs").readFileSync(process.argv[1],"utf8");let o;try{o=[JSON.parse(t)]}catch{o=t.split("\n").map((l)=>{try{return JSON.parse(l)}catch{return null}})}o=o.filter((x)=>x&&typeof x==="object"&&!Array.isArray(x));if(!t.trim())say("no output");else if(!o.length)say("output was not JSON: "+t);else{const b=o.filter((x)=>x.is_error===true||x.type==="error"||x.level==="error"||x.status==="error"||x.error);if(!b.length)say("no error event; the last event was "+JSON.stringify(o[o.length-1].type));for(const x of b.slice(-5))say(JSON.stringify({type:x.type,subtype:x.subtype,status:x.status,error:x.error,errors:x.errors,result:x.is_error?x.result:undefined}))}`;

/**
 * What the agent did in a run that left the stage where it was (no error to report): its tool calls with their status,
 * then its last words. Bounded and made safe for the log like REPORT_ERROR.
 */
const REPORT_ACTIONS = String.raw`const t=require("fs").readFileSync(process.argv[1],"utf8");let o;try{o=[JSON.parse(t)]}catch{o=t.split("\n").map((l)=>{try{return JSON.parse(l)}catch{return null}})}o=o.filter((x)=>x&&typeof x==="object"&&!Array.isArray(x));const what=(i)=>i?i.command||i.path||i.filePath||i.file_path||i.name||JSON.stringify(i):"";const c=[];let last="";for(const x of o){const p=x.part;if(x.type==="tool_use"&&p&&p.state)c.push(p.tool+" "+p.state.status+" "+what(p.state.input)+(p.state.error?" -> "+p.state.error:""));if(x.type==="text"&&p&&p.text)last=p.text;for(const d of x.permission_denials||[])c.push(d.tool_name+" refused "+what(d.tool_input));if(typeof x.result==="string")last=x.result}for(const l of c.slice(-40))say(l);say("said: "+(last||"nothing"))`;

/**
 * The stage prompt as the shell renders it (inside double quotes): the same text as stagePrompt (src/local/prompt.ts),
 * with shell expansions for the values. test/local-run.test.ts renders both for the same inputs.
 */
const SHELL_PROMPT = promptText({
  skill: '$skill', changeId: '$ID', stage: '$stage', pr: '${PR:-none}', tier: '$TIER', facts: '$FACTS', projectCommands: '$PROJECT_COMMANDS', format: '$FORMAT_NOTE',
  note: '${CMD_NOTE:-}',
});
if (/["`\\]/.test(SHELL_PROMPT)) throw new Error('the stage prompt may not hold a double quote, backtick or backslash');

/**
 * TRUSTED FORMAT (stack.formatCommand; rendered only when it is set). trusted_format runs in the build and verify
 * stages right after sync_to_pushed, before tested_code and the trusted tests, in CI runs and in the CI part of local
 * runs; never in the deploy job. The trusted run-format runs the formatter the way trusted_tests runs the tests
 * (minimal environment, no token, the evidence folder hidden, a timeout; its output goes to the log only, never to a
 * comment) and lists the files to keep (src/cli/run-format.ts, selectFormatted). The files it can write are not trusted:
 * the shell checks every kept path again, and the tree may differ from the tip only in FMT_SET (read into memory
 * before the formatter runs) and outside PROTECTED. A verify run that made a format commit records no verification
 * (owner's ruling). Those go on the branch as ONE
 * factory-bot commit: blobs hashed from the work tree into the fresh repo, on top of the tip, pushed with a lease on it.
 * Everything else the formatter did is restored to the tip (untracked files too; ignored ones stay, as after the tests).
 * A failure (the command, nothing safe to keep, the commit or the push): one warning, no commit, the tree restored, and
 * the run goes on with the unformatted code. A lost lease is such a failure: the concurrent push is then met by the
 * persist that follows, as before. A tree that cannot be restored stops the run: an unknown tree is never tested or
 * committed.
 */
const TRUSTED_FORMAT = `FMT_STOP="the work tree could not be brought back to the code of factory/$ID after the format command; stopping (an unknown tree is never tested or committed)"
# FMT_SET: the change's files (BASE_SHA...tip, factory-evidence/ excluded), read from the fresh repo into shell memory
# BEFORE the formatter runs, so nothing it writes can widen it. FMT_COMMITTED=1 when this call pushed a format commit.
declare -A FMT_SET=()
FMT_COMMITTED=""
FMT_AGAIN=""
# Work tree := commit $1 (in $FR) outside factory-evidence/: tracked files written first (a restored .gitignore then
# decides what is ignored), then untracked, non-ignored files made writable (real folders and files only) and removed,
# nested repositories too; then it must equal $1.
format_to() {
  local idx f p
  idx="$(mktemp -d "$RUNNER_TEMP/idx.XXXXXX")/index" || return 1
  f="$(mktemp "$RUNNER_TEMP/fmtu.XXXXXX")" || return 1
  GIT_INDEX_FILE="$idx" fgit read-tree "$1" || return 1
  GIT_INDEX_FILE="$idx" GIT_WORK_TREE="$WORKTREE" fgit ls-files -z -- . ':(exclude)factory-evidence' \\
    | GIT_INDEX_FILE="$idx" GIT_WORK_TREE="$WORKTREE" fgit checkout-index -f -q -z --stdin || return 1
  GIT_INDEX_FILE="$idx" GIT_WORK_TREE="$WORKTREE" fgit ls-files -z --others --exclude-standard --directory -- . ':(exclude)factory-evidence' > "$f" || return 1
  while IFS= read -r -d '' p; do
    find -P "./\${p%/}" \\( -type d -o -type f \\) -exec chmod u+rwX {} + 2> /dev/null || true
  done < "$f"
  GIT_INDEX_FILE="$idx" GIT_WORK_TREE="$WORKTREE" fgit clean -ffdq -- . ':(exclude)factory-evidence' || return 1
  worktree_code_is "$1"
}
# 0 when every path that tree $1 changes against the tip is one of the change's files (FMT_SET); 1 otherwise or unreadable.
format_in_set() {
  local f p
  f="$(mktemp "$RUNNER_TEMP/fmtd.XXXXXX")" || return 1
  fgit diff --name-only --no-renames -z "$RTIP" "$1" > "$f" || return 1
  while IFS= read -r -d '' p; do
    [ -n "\${FMT_SET[$p]+x}" ] || return 1
  done < "$f"
}
# 0 when the formatter changed (or the work tree cannot show whether it changed) one of the change's files.
format_touched_set() {
  local idx f p
  idx="$(mktemp -d "$RUNNER_TEMP/idx.XXXXXX")/index" || return 0
  f="$(mktemp "$RUNNER_TEMP/fmtw.XXXXXX")" || return 0
  GIT_INDEX_FILE="$idx" fgit read-tree "$RTIP" || return 0
  GIT_INDEX_FILE="$idx" GIT_WORK_TREE="$WORKTREE" fgit update-index -q --refresh > /dev/null || true
  GIT_INDEX_FILE="$idx" GIT_WORK_TREE="$WORKTREE" fgit diff-files --name-only -z -- . ':(exclude)factory-evidence' > "$f" || return 0
  while IFS= read -r -d '' p; do
    [ -z "\${FMT_SET[$p]+x}" ] || return 0
  done < "$f"
  return 1
}
# The run loop lets a verify that made a format commit run once more (on the formatted code) instead of stopping.
fmt_reverify() {
  [ "$STAGE" = verify ] && [ "$FMT_AGAIN" = 1 ] || return 1
  FMT_AGAIN=used
  echo "format: stage verify runs again, on the formatted code"
}
# One kept file ($1 mode, $2 path) into the index $3: the tip holds a regular file of that mode there, and the work tree a
# regular file with no symlink on the way and the same exec bit. 1 when it does not qualify (dropped), 2 on a git error.
format_take() {
  local mode="$1" p="$2" blob
  [[ "$mode" =~ ^100(644|755)$ ]] || return 1
  [ "$(fgit ls-tree -z "$RTIP" -- "$p" | tr '\\0' '\\n')" = "$mode blob $(fgit rev-parse -q --verify "$RTIP:$p")"$'\\t'"$p" ] || return 1
  if [ -L "$p" ] || [ ! -f "$p" ] || [ "$(realpath -e -- "$p")" != "$WORKTREE/$p" ]; then return 1; fi
  if [ "$mode" = 100755 ]; then [ -x "$p" ] || return 1; else [ ! -x "$p" ] || return 1; fi
  blob="$(fgit hash-object -w --no-filters --stdin < "$p")" || return 2
  GIT_INDEX_FILE="$3" fgit update-index --cacheinfo "$mode,$blob,$p" || return 2
}
trusted_format() {
  local d rc=0 target="$RTIP" idx tree commit e m ok=1 r
  FMT_COMMITTED=""
  FMT_SET=()
  d="$(mktemp -d "$RUNNER_TEMP/fmt.XXXXXX")" || { echo "::warning::the format step was skipped: no temporary folder"; return 0; }
  printf '%s\\0' "\${PROTECTED[@]}" > "$d/protected"
  if ! { fgit cat-file -e "$BASE_SHA^{commit}" 2> /dev/null || fgit fetch -q --no-tags "$ORIGIN_URL" "$BASE_SHA"; } \\
    || ! fgit ls-tree -r -z "$RTIP" > "$d/tree" \\
    || ! fgit diff --name-only --no-renames -z "$BASE_SHA...$RTIP" -- . ':(exclude)factory-evidence' > "$d/changed"; then
    echo "::warning::the format step was skipped: the files of the change could not be read from factory/$ID"
    return 0
  fi
  while IFS= read -r -d '' e; do FMT_SET["$e"]=1; done < "$d/changed"
  if ! hide_evidence; then
    echo "::warning::the format step was skipped: the evidence folder could not be hidden"
    unhide_evidence || exit 1
    return 0
  fi
  rf_snap
  # As trusted_tests: the values removed from its environment reach run-format on fd 3, to be masked in its output.
  for _factory_n in GH_TOKEN GITHUB_TOKEN \${UNSET_FOR_TESTS:-}; do printf '%s\\0' "\${!_factory_n:-}"; done |
    ( unset GH_TOKEN GITHUB_TOKEN \${UNSET_FOR_TESTS:-}; tcli run-format --config "$FACTORY_CONFIG" --tree-file "$d/tree" --changed-file "$d/changed" --protected-file "$d/protected" --keep-out "$d/keep" --message-out "$d/msg" --redact-fd 3 3<&0 < /dev/null ) || rc=1
  tools_dirty
  rf_restore || true
  unhide_evidence || { echo "::error::could not put the evidence folder back"; exit 1; }
  if [ "$rc" -ne 0 ] || [ ! -f "$d/keep" ]; then
    echo "::warning::the format command failed or timed out (see its output above); nothing was formatted, and the run goes on with the unformatted code"
  elif worktree_code_is "$RTIP"; then
    echo "format: the code of the change was already formatted"
  else
    idx="$(mktemp -d "$RUNNER_TEMP/idx.XXXXXX")/index"
    GIT_INDEX_FILE="$idx" fgit read-tree "$RTIP" || ok=""
    while [ -n "$ok" ] && IFS= read -r -d '' e; do
      # Only the change's own files (FMT_SET, read before the formatter ran): an entry the formatter or a process it
      # left running added to the keep list is never taken, so it cannot cost the change's own formatting.
      [ -n "\${FMT_SET["\${e#* }"]+x}" ] || continue
      r=0
      format_take "\${e%% *}" "\${e#* }" "$idx" || r=$?
      if [ "$r" -eq 2 ]; then ok=""; fi
    done < "$d/keep"
    # The tree may differ from the tip only in the change's files (FMT_SET), outside the protected paths and the
    # factory's folders; whatever the keep list said, anything else drops the whole format commit.
    if [ -z "$ok" ] || ! tree="$(GIT_INDEX_FILE="$idx" fgit write-tree)" || ! format_in_set "$tree" \\
      || ! fgit diff --quiet "$RTIP" "$tree" -- "\${PROTECTED[@]}" factory-evidence factory-work; then
      echo "::warning::the formatted files could not be taken safely; nothing was formatted, and the run goes on with the unformatted code"
    elif [ "$tree" = "$(fgit rev-parse "$RTIP^{tree}")" ]; then
      if format_touched_set; then
        echo "::warning::the format command changed the change's files only in ways the factory does not keep (deleted files, symlinks or modes); nothing was formatted"
      else
        echo "format: the format command changed only files outside the change; they were restored, nothing to commit"
      fi
    elif ! IFS= read -r m < "$d/msg" || [[ "$m" != "format: "* ]] || ! commit="$(printf '%s\\n' "$m" | GIT_AUTHOR_NAME=factory-bot GIT_AUTHOR_EMAIL=factory-bot@users.noreply.github.com \\
      GIT_COMMITTER_NAME=factory-bot GIT_COMMITTER_EMAIL=factory-bot@users.noreply.github.com fgit commit-tree "$tree" -p "$RTIP")"; then
      echo "::warning::the format commit could not be made; nothing was formatted, and the run goes on with the unformatted code"
    elif ! fgit push -q --force-with-lease="refs/heads/factory/$ID:$RTIP" "$ORIGIN_URL" "$commit:refs/heads/factory/$ID"; then
      echo "::warning::the format commit could not be pushed (a concurrent push to factory/$ID?); nothing was formatted, and the run goes on with the unformatted code"
    else
      target="$commit"
      FMT_COMMITTED=1
      echo "format: the formatted files of the change were committed as $commit"
    fi
  fi
  format_to "$target" || { echo "::error::$FMT_STOP"; exit 1; }
  [ "$target" != "$RTIP" ] || return 0
  # The workspace branch follows, as after persist_evidence (mixed reset: the work tree is already the commit).
  { tgit fetch -q --no-tags "$FR" "$target" && tgit update-ref "refs/remotes/origin/factory/$ID" "$target" && tgit reset -q --mixed "$target"; } || { echo "::error::$FMT_STOP"; exit 1; }
}
`;

/**
 * TRUSTED_FORMAT with the network limit on (plan Task 12): the formatter runs as factory-code, the way the trusted tests do
 * (net_begin sets NET_ARGS and the list, hands the tree over and checks; net_end takes it back). Only a render with the
 * limit on has this text; the one above is unchanged.
 */
const trustedFormat = (net: boolean): string => {
  if (!net) return TRUSTED_FORMAT;
  const snap = '  rf_snap\n  # As trusted_tests: the values removed from its environment reach run-format on fd 3, to be masked in its output.\n';
  const call = 'tcli run-format --config "$FACTORY_CONFIG" --tree-file "$d/tree"';
  const tail = ' --redact-fd 3 3<&0 < /dev/null ) || rc=1\n  tools_dirty\n';
  const back = '  rf_restore || true\n  unhide_evidence || { echo "::error::could not put the evidence folder back"; exit 1; }\n';
  for (const x of [snap, call, tail, back]) if (TRUSTED_FORMAT.split(x).length !== 2) throw new Error(`trusted_format changed: ${JSON.stringify(x)} is not there exactly once`);
  return TRUSTED_FORMAT
    .replace(snap, () => `  rf_snap\n  net_begin format\n  # As trusted_tests: the values removed from its environment reach run-format on fd 3, to be masked in its output.\n`)
    .replace(call, () => 'tcli run-format --config "$FACTORY_CONFIG" "${NET_ARGS[@]}" --tree-file "$d/tree"')
    .replace(tail, () => ' --redact-fd 3 3<&0 < /dev/null ) || rc=1\n  net_end\n  tools_dirty\n')
    .replace(back, () => `${back}  net_report "\${STAGE:-run}" format proxy\n`);
};

/**
 * After a fix run: the builder's commits that are not on factory/<id> (its push is refused when someone pushed while it
 * ran). When everything pushed since they were made changed no file (empty commits), they go on top of it: same trees,
 * messages and authors, an ordinary fast-forward push with a lease, never a forced one, before the persist reads the
 * branch (so its trailer checks cover them), and a comment says so (the builder may have written that it is not pushed). Otherwise, or after a failed run ($1 = 1), they are not kept: FIX_LOST=1 and
 * a comment say so, and no later message claims that the run changed no code.
 */
export const KEEP_UNPUSHED = `FIX_LOST=""
replay_on() {
  local c new="$2" parent="$1"
  while IFS= read -r c; do
    [ "$(fgit rev-list --parents -n 1 "$c")" = "$c $parent" ] || return 1
    new="$(fgit cat-file commit "$c" | sed '1,/^$/d' \\
      | GIT_AUTHOR_NAME="$(fgit log -1 --format=%an "$c")" GIT_AUTHOR_EMAIL="$(fgit log -1 --format=%ae "$c")" GIT_AUTHOR_DATE="$(fgit log -1 --format=%aI "$c")" \\
      GIT_COMMITTER_NAME="$(fgit log -1 --format=%cn "$c")" GIT_COMMITTER_EMAIL="$(fgit log -1 --format=%ce "$c")" fgit commit-tree "$c^{tree}" -p "$new")" || return 1
    parent="$c"
  done < <(fgit rev-list --reverse --topo-order "$1..$3")
  [ "$new" != "$2" ] || return 1
  printf '%s' "$new"
}
keep_unpushed() {
  local head tip="" fork new
  head="$(tgit rev-parse -q --verify 'HEAD^{commit}' 2> /dev/null)" || return 0
  [ "$head" != "$PRE_HEAD" ] || return 0
  fresh_repo
  if tip="$(own_sha)" && fgit fetch -q --no-tags "$ORIGIN_URL" "$tip" 2> /dev/null && fgit fetch -q --no-tags "$GITDIR" "$head" 2> /dev/null; then
    if fgit merge-base --is-ancestor "$head" "$tip"; then return 0; fi
    fork="$(fgit merge-base "$head" "$tip" || true)"
    if [ "$1" -eq 0 ] && [ -n "$fork" ] && [ "$fork" != "$tip" ] && fgit merge-base --is-ancestor "$PRE_REMOTE_TIP" "$fork" \\
      && [ "$(fgit rev-parse "$fork^{tree}")" = "$(fgit rev-parse "$tip^{tree}")" ] && new="$(replay_on "$fork" "$tip" "$head")" \\
      && fgit diff --quiet "$tip" "$new" -- "\${PROTECTED[@]}" factory-work \\
      && fgit push -q --force-with-lease="refs/heads/factory/$ID:$tip" "$ORIGIN_URL" "$new:refs/heads/factory/$ID"; then
      echo "::notice::an empty commit was pushed during the fix run; the fix was put on top of it"
      # post_why, not comment: this is no reason for a stop, so a later failure still gets its own comment.
      post_why "Factory: a commit that changed no file was pushed during the fix run, and the factory put the fix on top of it. The fix is on factory/$ID: an earlier comment here that says it was not pushed is out of date." || echo "::warning::could not post the comment"
      return 0
    fi
  fi
  FIX_LOST=1
  comment "Factory: the fix run made commits that are not on factory/$ID (its push was refused or did not happen, for example because someone pushed while it ran), so they were not kept. If the fix is still wanted, comment /factory fix."
}
`;

/**
 * The AI reviewer's part of the workflow (aiReview on). null renders every script exactly as without the reviewer.
 * harness: the CI agent's harness (the reviewer runs on it); e2eStart / e2eCommand: aiReview.e2e.start / .command set.
 */
export interface AiReviewRender { harness: string; e2eStart: boolean; e2eCommand: boolean; /** jira.tickets: a dispatch may start a Jira change. */ jiraStart?: boolean; /** aiReview.secondLook.enabled: the second look runs in the reviewer's bracket. */ secondLook?: boolean; /** aiReview.levelByTier: the review commands get --tier "$TIER" (C3). */ tierLevel?: boolean }

/** aiReview.levelByTier: the trusted tier reaches the commands that pick the level; unset, the text is as before. */
const tierArg = (ai: AiReviewRender | null): string => (ai?.tierLevel === true ? ' ${TIER:+--tier "$TIER"}' : '');

/**
 * Records only trusted steps write: the ticket snapshot (ticket.md), the baseline (baseline.json) and the cost and runs
 * (cost.json: restored before `cost record`, so an agent's own write is dropped), and with the AI
 * reviewer on its records (review record, replies, post, restart --count). Around every agent run they are saved and
 * put back as they were, so a record an agent wrote (a forged ticket, a forged green, a forged answer) is never
 * persisted; persist_evidence also removes one that is missing from the workspace (an agent's push).
 * Accepted race: a member's first local cost.json, pushed while a CI job that has none persists, is removed by that persist.
 */
/** The number of passes of the run loop: the cap, one more for the AI review's wait, two more for the client's CI. */
const lastIteration = (ai: AiReviewRender | null, ci = true): number => MAX_ITERATIONS + (ai === null ? 0 : 1) + (ci ? 2 : 0);

const trustedRecords = (ai: boolean, net = false): string => `TRUSTED_RECORDS=(ticket.md baseline.json cost.json${ai ? ' ai-review.json ai-review-replies.json ai-review-decisions.json ai-review-posted.json' : ''}${net ? ' network.json' : ''})
`;
const RECORD_FUNCTIONS = `REC_HOLD=""
records_save() {
  local n
  REC_HOLD="$(mktemp -d "$RUNNER_TEMP/rechold.XXXXXX")" || return 1
  for n in "\${TRUSTED_RECORDS[@]}"; do
    if [ -f "$EV/$n" ] && [ ! -L "$EV/$n" ]; then cp -- "$EV/$n" "$REC_HOLD/$n" || return 1; fi
  done
}
records_restore() {
  local n
  [ -n "$REC_HOLD" ] || return 0
  # A missing or symlinked evidence folder fails the persist anyway.
  if [ -L "$EV" ] || [ ! -d "$EV" ]; then return 0; fi
  for n in "\${TRUSTED_RECORDS[@]}"; do
    rm -rf -- "\${EV:?}/$n"
    if [ -f "$REC_HOLD/$n" ]; then cp -- "$REC_HOLD/$n" "$EV/$n" || return 1; fi
  done
}
`;

/**
 * The reviewer's argv from harness-args JSON ({command, args, env}), NUL-separated for `env`: the env pairs, then the
 * command (a bare name) and its arguments, with the prompt placeholder replaced by FACTORY_PROMPT. Exit 1 on any other shape.
 */
const REVIEW_ARGV = `const j=JSON.parse(require("fs").readFileSync(0,"utf8"));const ok=(s)=>typeof s==="string"&&!s.includes("\\0");const e=j&&j.env&&typeof j.env==="object"?Object.entries(j.env):[];if(!j||!/^[A-Za-z0-9._-]+$/.test(j.command)||!Array.isArray(j.args)||!j.args.every(ok)||!e.every(([k,v])=>/^[A-Z_][A-Z0-9_]*$/.test(k)&&ok(v)))process.exit(1);const out=[...e.map(([k,v])=>k+"="+v),j.command,...j.args.map((a)=>a===${JSON.stringify(PROMPT_PLACEHOLDER)}?process.env.FACTORY_PROMPT:a)];process.stdout.write(out.map((x)=>x+"\\0").join(""))`;

/**
 * Shell functions of the AI review stage (run job only). The trusted step writes the reviewer's inputs (the diff and
 * the changed files, also kept under RUNNER_TEMP for review record), builds its command with harness-args, starts the
 * app (trusted CLI, minimal environment) and, after the run, takes its outputs into RUNNER_TEMP before factory-work/
 * is removed, checks that nothing outside factory-work/ changed (discarding any change and recording a high finding
 * instead) and records the round. The protected paths (.factory/, factory.yaml, ...) are read-only during the run, as
 * for every agent run (guard_before).
 */
function reviewFunctions(ai: AiReviewRender, net = false, limit = false): string {
  // Network limits: the app runs as factory-code in its own copy (net_review_begin sets REVIEW_AS), stopped by account.
  const as = net ? ' "\${REVIEW_AS[@]}"' : '';
  if (!/^[a-z][a-z-]*$/.test(ai.harness)) throw new Error(`invalid reviewer harness ${JSON.stringify(ai.harness)}`);
  const tier = tierArg(ai);
  return `REVIEW_TREE=""
REVIEW_TAMPER=""
REVIEW_SUM=""
FIX_CODE=""
FIX_REPLIES=""
REVIEW_CMD=()
${ai.secondLook === true ? `# The reviewer's outputs are already taken; the second look's verdict file for review record; its result file, for its cost.
SL_FROZEN=""
SL_OUT=""
SL_RESULT=""
` : ''}# The reviewer's harness-args JSON, the test-integrity counts and whether the app started, kept in memory: review_prompt
# reads nothing from disk after the app (PR code, same uid) has started.
REVIEW_HARNESS=""
REVIEW_INTEGRITY=unknown
REVIEW_APP_STARTED=yes
REVIEW_START_FINDING=""
RD=""
# Content signature of the work tree outside factory-work/ (tracked and untracked files; ignored files are not seen).
tree_sig() {
  local idx
  idx="$(mktemp -d "$RUNNER_TEMP/idx.XXXXXX")/index"
  GIT_INDEX_FILE="$idx" tgit add -A -- . ':(exclude)factory-work' > /dev/null 2>&1 || return 1
  GIT_INDEX_FILE="$idx" tgit write-tree
}
# Work tree outside factory-work/ := tree $1 (untracked files not in it removed).
tree_restore() {
  local idx
  idx="$(mktemp -d "$RUNNER_TEMP/idx.XXXXXX")/index"
  GIT_INDEX_FILE="$idx" tgit read-tree "$1" || return 1
  GIT_INDEX_FILE="$idx" tgit clean -fdq -- . ':(exclude)factory-work' || return 1
  GIT_INDEX_FILE="$idx" tgit checkout-index -a -f -q
}
# The review inputs of the pushed tip RTIP, in $RD: its diff against the default branch and its changed files (both
# excluding factory-evidence/), from the merge base. The reviewer runs no git, so the factory writes them. The merge base
# is found in the full workspace clone, which gets the authenticated tip first ($FR holds only the tip's history and a
# shallow base); the diff itself is read in $FR, where the merge base is fetched by SHA if missing. 2: no merge base.
review_diff() {
  local mb
  tgit fetch -q --no-tags "$FR" "$RTIP" || return 1
  if ! mb="$(tgit merge-base "$BASE_SHA" "$RTIP")" || ! [[ "$mb" =~ ^[0-9a-f]{40}$ ]]; then return 2; fi
  { fgit cat-file -e "$mb^{commit}" 2> /dev/null || fgit fetch -q --no-tags "$ORIGIN_URL" "$mb"; } || return 1
  # Paths as they are (no octal quoting of non-ASCII names), so a finding's file matches the changed path.
  fgit -c core.quotePath=false diff --no-color --no-ext-diff --no-renames "$mb" "$RTIP" -- . ':(exclude)factory-evidence' > "$RD/diff.patch" || return 1
  fgit -c core.quotePath=false diff --name-only --no-renames "$mb" "$RTIP" -- . ':(exclude)factory-evidence' > "$RD/changed-files.txt" || return 1
}
review_open() {
  local j rc=0
  # The reviewer (and the app) see exactly the PUSHED code: an earlier run's uncommitted or unpushed edits are
  # discarded first (fail closed), and the record is bound to the CODE SIG of that tip.
  if ! sync_to_pushed; then
    comment "Factory stopped: the work tree could not be brought to the code pushed to factory/$ID before the AI review. The reviewer was not run."
    return 1
  fi
  if [ -n "$DISCARDED" ]; then echo "::warning::before the AI review these files not pushed to factory/$ID were discarded: $DISCARDED"; fi
  TIP_CODE="$(code_sig "$RTIP")" || return 1
  mkdir -p factory-work/review || return 1
  # The trusted e2e log: the wrappers and the e2e command append a line per call to a file under RUNNER_TEMP, outside the
  # repository and factory-work/ (the reviewer's write tools cannot reach it). review record reads it from this job.
  : > "$RD/review-log.jsonl" || return 1
  export FACTORY_REVIEW_LOG="$RD/review-log.jsonl"
  rm -f -- factory-work/review/replies.json factory-work/review/findings.json factory-work/review/e2e.json factory-work/review/e2e.md factory-work/review/e2e-start-findings.json
  review_diff || rc=$?
  if [ "$rc" -eq 2 ]; then comment "Factory stopped: factory/$ID has no common history with $DEFAULT_BRANCH, so the AI review has no diff. The reviewer was not run."; fi
  [ "$rc" -eq 0 ] || return 1
  cp -- "$RD/diff.patch" factory-work/review/diff.patch || return 1
  cp -- "$RD/changed-files.txt" factory-work/changed-files.txt || return 1
  # The test-integrity counts of the factory's own diff, made now, before the app starts (d,r,s,b or unknown).
  REVIEW_INTEGRITY="$(tcli review integrity --patch-file "$RD/diff.patch")" || REVIEW_INTEGRITY=unknown
  [[ "$REVIEW_INTEGRITY" =~ ^[0-9]+,[0-9]+,[0-9]+,[0-9]+$ ]] || REVIEW_INTEGRITY=unknown
  j="$(tcli harness-args --stage ai-review --harness ${ai.harness} --config "$FACTORY_CONFIG"${tier} \${FACTORY_CREDENTIAL_ENV:+--secret-env "$FACTORY_CREDENTIAL_ENV"})" || return 1
  REVIEW_HARNESS="$j"
  REVIEW_APP_STARTED=yes
  REVIEW_START_FINDING=""
  printf '%s' "$j" | FACTORY_PROMPT="$FACTORY_PROMPT" node -e '${REVIEW_ARGV}' > "$RD/argv" || { echo "::error::harness-args gave no usable reviewer command"; return 1; }
  mapfile -d '' -t REVIEW_CMD < "$RD/argv"
  REVIEW_TREE="$(tree_sig)" || return 1
}
# After the app start (and the e2e command): the reviewer's prompt gets the factory-computed Review facts (whether the app
# is up, the previous round's open finding ids), built by the trusted CLI from the config and the last record; none of
# the agent's own text goes into it. The same text a local run gives (review facts). The test-integrity counts were made
# by review_open from the factory's own diff, before the app started.
review_prompt() {
  local facts argv
  facts="$(tcli review facts --change "$ID" --app-started "$REVIEW_APP_STARTED" --config "$FACTORY_CONFIG"${tier} --integrity "$REVIEW_INTEGRITY")" || return 1
  [ -n "$facts" ] || return 0
  argv="$(mktemp "$RUNNER_TEMP/argv.XXXXXX")" || return 1
  printf '%s' "$REVIEW_HARNESS" | FACTORY_PROMPT="$FACTORY_PROMPT $facts" node -e '${REVIEW_ARGV}' > "$argv" || { rm -f -- "$argv"; echo "::error::harness-args gave no usable reviewer command"; return 1; }
  mapfile -d '' -t REVIEW_CMD < "$argv"
  rm -f -- "$argv"
}
${ai.e2eStart || ai.e2eCommand ? `# The app (PR code) and the e2e command start inside the runner-file bracket, before the reviewer; a failure is data.
review_e2e() {
${ai.e2eStart ? `  local so rc=0
  so="$(tcli review e2e start${as})" || rc=$?
  [ -z "$so" ] || printf '%s\\n' "$so"
  if [ "$rc" -ne 0 ]; then echo "::warning::the app could not be started"
  # The fact comes from the trusted command's own stdout (its fixed last line), held in memory: the app is PR code and can
  # delete or rewrite any file the command wrote under the work tree or $RD.
  elif [ "$(printf '%s\\n' "$so" | tail -n 1)" = app-started=no ]; then
    REVIEW_APP_STARTED=no
    REVIEW_START_FINDING="$(printf '%s\\n' "$so" | sed -n 's/^start-finding=//p' | head -n 1)"
  fi
${net ? '' : `  # Kept where the reviewer cannot change it: the app's pid.
  if [ -f factory-work/e2e/app.pid ] && [ ! -L factory-work/e2e/app.pid ]; then cp -- factory-work/e2e/app.pid "$RD/app.pid"; fi
`}` : ''}${ai.e2eCommand ? `  tcli review e2e command${as} || echo "::warning::the e2e command could not be run"\n` : ''}${net ? `  # The app's log and the command's output, where the skill names them. factory-work/ is ours: the app cannot reach it.
  local o
  mkdir -p factory-work/e2e || true
  for o in app.log command.txt; do
    rm -f -- "factory-work/e2e/$o"
    if [ -f "$RD/app/$o" ] && [ ! -L "$RD/app/$o" ]; then ln -T -- "$RD/app/$o" "factory-work/e2e/$o" 2> /dev/null || cp -- "$RD/app/$o" "factory-work/e2e/$o" || true; fi
  done
` : ''}  tools_dirty
}
` : ''}# After the run, before factory-work/ goes: stop the app, keep the outputs (regular files only) under RUNNER_TEMP.
review_take() {
  local w=factory-work/review f pid
${ai.secondLook === true ? '  if [ -n "$SL_FROZEN" ]; then return 0; fi\n' : ''}  unset FACTORY_REVIEW_LOG
${ai.e2eStart && !net ? `  # The app was started in its own session (review e2e start), its pid kept in $RD: every process of that session is
  # killed (one that left the process group too), without writing anything through factory-work/.
  if [ "$1" = ai-review ] && [ -f "$RD/app.pid" ]; then
    pid="$(head -c 32 -- "$RD/app.pid")"
    pid="\${pid//[^0-9]/}"
    if [[ "$pid" =~ ^[1-9][0-9]{0,9}$ ]] && [ "$pid" -gt 1 ]; then kill_session "$pid" || return 1; fi
  fi
` : ''}  if [ -L factory-work ]; then return 0; fi
  # The reviewer's screenshots (regular files of at most 5 MiB named review-e2e-<n>.png, n 1 to 99), for the evidence.
  if [ "$1" = ai-review ] && [ -d factory-work/e2e ] && [ ! -L factory-work/e2e ]; then
    mkdir -p -- "$RD/shots" || return 1
    for f in factory-work/e2e/review-e2e-*.png; do
      [[ "\${f##*/}" =~ ^review-e2e-[1-9][0-9]?\\.png$ ]] || continue
      if [ -f "$f" ] && [ ! -L "$f" ] && [ "$(stat -c %s -- "$f")" -le 5242880 ]; then cp -- "$f" "$RD/shots/\${f##*/}" || return 1; fi
    done
  fi
  if [ -L "$w" ] || [ ! -d "$w" ]; then return 0; fi
  for f in findings.json e2e.json replies.json e2e.md; do
    if [ -f "$w/$f" ] && [ ! -L "$w/$f" ]; then head -c 5242880 -- "$w/$f" > "$RD/$f" || return 1; fi
  done
}
${ai.secondLook === true ? `# The second look (aiReview.secondLook): one more short run in the reviewer's bracket, after the reviewer's outputs were
# taken to RUNNER_TEMP and the app was stopped. Nothing it writes changes those outputs. 1: the run could not be
# contained. Any other failure is a warning: every finding then stands (review record gets no verdict file). Its cost
# is recorded by run_harness after the tamper check (SL_RESULT): cost record writes into factory-evidence/.
second_look() {
  local n j p code=0 pid src w=factory-work/review skill=factory-second-look sl="$RD/second-look-result.json"
  local -a cmd=()
  review_take ai-review || return 1
  SL_FROZEN=1
  # The reviewer could have rewritten the trusted copy.
  export GH_CONFIG_DIR="$(mktemp -d "$RUNNER_TEMP/gh.XXXXXX")"
  extract_trusted || return 1
  if [ -L factory-work ] || [ -L "$w" ] || [ ! -d "$w" ] || [ ! -f "$RD/findings.json" ]; then return 0; fi
  n="$(tcli review second-look --change "$ID" --findings "$RD/findings.json" --diff "$RD/diff.patch" --changed-files "$RD/changed-files.txt" --out "$RD/second-look-input.json" --config "$FACTORY_CONFIG")" || { echo "::warning::the second look was not run: its list of findings could not be made"; return 0; }
  [[ "$n" =~ ^[1-9][0-9]?$ ]] || return 0
  rm -rf -- "$w/data" "$w/second-look-input.json" || return 1
  cp -- "$RD/second-look-input.json" "$w/second-look-input.json" || return 1
  j="$(tcli harness-args --stage second-look --harness ${ai.harness} --config "$FACTORY_CONFIG"${tier} \${FACTORY_CREDENTIAL_ENV:+--secret-env "$FACTORY_CREDENTIAL_ENV"})" || { echo "::warning::the second look was not run: harness-args gave no command"; return 0; }
  p="${SHELL_PROMPT}${SECOND_LOOK_NOTE}"
  printf '%s' "$j" | FACTORY_PROMPT="$p" node -e '${REVIEW_ARGV}' > "$RD/second-look-argv" || { echo "::warning::the second look was not run: harness-args gave no usable command"; return 0; }
  mapfile -d '' -t cmd < "$RD/second-look-argv" || return 0
  [ "\${#cmd[@]}" -gt 0 ] || { echo "::warning::the second look was not run: no command"; return 0; }
  setsid timeout -k 30 600 env -u GH_TOKEN -u GITHUB_TOKEN -u FACTORY_REVIEW_LOG GIT_CONFIG_GLOBAL=/dev/null${limit ? ' "\${REVIEW_ENV[@]}"' : ''} "\${cmd[@]}" > "$sl" &
  pid=$!
  wait "$pid" || code=$?
  SL_RESULT="$sl"
  kill_session "$pid" || return 1
  tools_dirty
  # A tool check that refuses ends the step: the agent's lines in the runner's files are gone before it.
  rf_restore || true
  if [ "$code" -ne 0 ] || ! node -e '${outputCheck()}' "$sl" 2> /dev/null; then echo "::warning::the second look failed (exit status $code); every finding stands"; return 0; fi
  src="$w/data/second-look.json"
  if [ -L factory-work ] || [ -L "$w" ] || [ -L "$w/data" ] || [ -L "$src" ] || [ ! -f "$src" ]; then echo "::warning::the second look wrote no verdict file; every finding stands"; return 0; fi
  head -c 1048576 -- "$src" > "$RD/second-look.json" || return 1
  SL_OUT="$RD/second-look.json"
}
` : ''}# After review_check: the reviewer's e2e notes (scrubbed by evidence write) and screenshots, kept by review_take, become
# this round's review-e2e.md and review-e2e-<n>.png in the evidence folder (an earlier round's leave the work tree; on
# the branch a name this round does not write again stays).
review_evidence() {
  local f
  if [ -L "$EV" ] || [ ! -d "$EV" ]; then return 0; fi
  rm -f -- "$EV/review-e2e.md" "$EV"/review-e2e-*.png
  if [ -f "$RD/e2e.md" ]; then tcli evidence write --change "$ID" --name review-e2e.md --config "$FACTORY_CONFIG" < "$RD/e2e.md" > /dev/null || return 1; fi
  for f in "$RD"/shots/review-e2e-*.png; do
    if [ -f "$f" ]; then cp -- "$f" "$EV/\${f##*/}" || return 1; fi
  done
}
# After guard_after (git state restored): anything the reviewer changed outside factory-work/ is discarded.
review_check() {
  local now
  REVIEW_TAMPER=""
  now="$(tree_sig)" || now=unreadable
  [ "$now" = "$REVIEW_TREE" ] && return 0
  REVIEW_TAMPER=1
  echo "::warning::the reviewer changed files outside factory-work/; the changes were discarded"
  tree_restore "$REVIEW_TREE"
}
review_record() {
  local f="$RD/findings.json" changed=no
  local -a facts=()
  if [ -n "$REVIEW_TAMPER" ]; then
    changed=yes
${ai.secondLook === true ? '    SL_OUT=""\n' : ''}    printf '%s\\n' '{"findings":[]}' > "$f"
    printf '{"passed":0,"failed":0}\\n' > "$RD/e2e.json"
  fi
  if [ ! -f "$f" ]; then
    echo "::error::the reviewer wrote no factory-work/review/findings.json"
    return 1
  fi
  [ -f "$RD/e2e.json" ] || printf '{"passed":0,"failed":0}\\n' > "$RD/e2e.json"
  # The factory's own findings (the app start, the reviewer's changes outside factory-work/) are opened and closed by
  # review record from these facts, never from the reviewer's file. A round a member ran carries them in its findings file.
  # $1 = local: a round a member ran (local_review). Else: the agent run of this job.
  if [ "\${1:-}" = local ]; then facts=(--local-facts); else facts=(--reviewer-changed-files "$changed" --app-started "$REVIEW_APP_STARTED" --start-findings "$RD/start-findings.json"); rm -f -- "$RD/start-findings.json"; if [ "$REVIEW_APP_STARTED" = no ] && [ -n "$REVIEW_START_FINDING" ]; then printf '%s\\n' "$REVIEW_START_FINDING" > "$RD/start-findings.json" || return 1; fi; fi
  [[ "$TIP_CODE" =~ ^[0-9a-f]{64}$ ]] || { echo "::error::no CODE SIG of the reviewed code"; return 1; }
  # The e2e that ran, from the trusted log (a local run's, taken from its commit; none when absent): never the agent's counts.
  tcli review record --change "$ID" --findings "$f" --e2e "$RD/e2e.json" --diff "$RD/diff.patch" --changed-files "$RD/changed-files.txt" --code "$TIP_CODE" --config "$FACTORY_CONFIG"${tier} --e2e-log "$RD/review-log.jsonl" "\${facts[@]}"${ai.secondLook === true ? ' \${SL_OUT:+--second-look "$SL_OUT"}' : ''}
}
# An ai-fix run that left the pushed code as it was ($1: the CODE SIG before the run) and recorded no replies ($2: the
# replies record before it) is marked with review fix-noop: the next stage is await-ai-review-help, never another ai-fix.
review_fix_noop() {
  local tip now
  [ "$(cat -- "$EV/ai-review-replies.json" 2> /dev/null || true)" = "$2" ] || return 0
  [[ "$1" =~ ^[0-9a-f]{64}$ ]] || return 0
  fresh_repo
  tip="$(own_sha)" || return 1
  [[ "$tip" =~ ^[0-9a-f]{40}$ ]] || return 1
  fgit fetch -q --no-tags "$ORIGIN_URL" "$tip" || return 1
  now="$(code_sig "$tip")" || return 1
  [ "$now" = "$1" ] || return 0
  tcli review fix-noop --change "$ID" --code "$now" \${FIX_LOST:+--lost} --config "$FACTORY_CONFIG"
}
# The builder's replies to low findings (ai-fix), then the input is gone.
review_replies() {
  [ -f "$RD/replies.json" ] || return 0
  tcli review replies --change "$ID" --from "$RD/replies.json" --config "$FACTORY_CONFIG" || echo "::warning::the builder's replies could not be recorded"
  rm -f -- "$RD/replies.json"
}
`;
}

/**
 * The part of every trusted step's prelude that is the same in all of them (no render parameter). The workflow does not
 * carry it in each step: the installer writes it to .factory/prelude.sh, the config step copies it from the DEFAULT
 * branch to RUNNER_TEMP, and each step loads it only when its sha256 is the one rendered into the workflow (see
 * PRELUDE_LOADER below). It needs TRUSTED_TOOLS first; FX_AI ('1' or '') and TRUSTED_RECORDS come from the
 * step's own head.
 */
export const PRELUDE_CORE = `# env: DEFAULT_BRANCH too. gh is the git credential helper for the AGENT's own git calls; nothing is written to .git/config.
# Trusted gh calls use a fresh config dir (auth comes from GH_TOKEN), renewed after every agent run.
export GH_CONFIG_DIR="$(mktemp -d "$RUNNER_TEMP/gh.XXXXXX")"
# Never let gh resolve the repository through the agent-writable workspace git config.
export GH_REPO="$GITHUB_REPOSITORY"
gh auth setup-git
ID="$FACTORY_CHANGE_ID"
PR="\${FACTORY_PR:-}"
${TRAP}${RUNNER_FILES}${GIT_ROOTS}${PRELUDE_TGIT}${NET_TRY}${FGIT}${TCLI}EV="factory-evidence/$ID"
RUNS="$RUNNER_TEMP/factory-runs"
mkdir -p "$RUNS"
# The network limit: the accounts that run repository code must not list or read the run's files (row N21).
[ "\${FACTORY_NET:-}" != on ] || chmod 700 "$RUNS"
ITER=0
TIER=""
FACTS=""
PRE_HEAD=""
PRE_REMOTE_TIP=""
SPEC_AT=""
PLAN_AT=""
PERSISTED=""
PERSIST_CREATED=""
PERSIST_LEASE_FAIL=""
REWIND_DROPPED=""
REVOKE_TEXT=""
TESTS_RAN=""
TESTED_SIG=""
TESTS_FAILED=""
LINKS_BAD=""
SYNC_FAILED=""
DISCARDED=""
PERSIST_VCODE=""
PERSIST_FORGED=""
# The commit of a push whose answer was lost; "-" while a loop of attempts runs and none was, empty outside one.
PERSIST_SENT=""
VERIFIED_AT=""
TIP_CODE=""
CODE_OK=no
REVIEW_COMMITS=""
STAGE=""
# Trusted commits (evidence persistence) always carry the real current date.
unset GIT_AUTHOR_DATE GIT_COMMITTER_DATE
FR=""
TDIR=""
TSUM=""
HARNESS_TIMEOUT=1200
# Paths the agent must never change; nonexistent ones are fine as pathspecs.
# The OpenCode paths stay although its support was removed (2026-12-16): a member's local OpenCode would read them.
PROTECTED=(.factory factory-packs .claude .github/workflows .github/actions .github/skills .github/agents .github/hooks .github/copilot .github/instructions .agents .opencode opencode.json opencode.jsonc .github/copilot-instructions.md .github/mcp.json .mcp.json AGENTS.md CLAUDE.md factory.yaml CODEOWNERS .github/CODEOWNERS docs/CODEOWNERS .github/dependabot.yml .github/dependabot.yaml .npmrc .gitattributes .gitmodules '.yarnrc*' bunfig.toml .github/scripts .github/renovate.json .github/renovate.json5 renovate.json renovate.json5 .renovaterc .renovaterc.json .github/zizmor.yml .github/zizmor.yaml zizmor.yml zizmor.yaml .github/actionlint.yml .github/actionlint.yaml)
PROTECTED_RE=$'\\t(\\\\.factory/|factory-packs/|\\\\.claude/|\\\\.github/workflows/|\\\\.github/actions/|\\\\.github/(skills|agents|hooks|copilot|instructions)/|\\\\.agents/|\\\\.opencode/|opencode\\\\.jsonc?$|\\\\.github/copilot-instructions\\\\.md$|\\\\.github/mcp\\\\.json$|\\\\.mcp\\\\.json$|AGENTS\\\\.md$|CLAUDE\\\\.md$|factory\\\\.yaml$|CODEOWNERS$|\\\\.github/CODEOWNERS$|docs/CODEOWNERS$|\\\\.github/dependabot\\\\.ya?ml$|\\\\.npmrc$|\\\\.gitattributes$|\\\\.gitmodules$|bunfig\\\\.toml$|\\\\.yarnrc[^/]*$|\\\\.github/scripts/|\\\\.github/renovate\\\\.json5?$|renovate\\\\.json5?$|\\\\.renovaterc(\\\\.json)?$|\\\\.github/zizmor\\\\.ya?ml$|zizmor\\\\.ya?ml$|\\\\.github/actionlint\\\\.ya?ml$)'
# TRUST MODEL: the workspace .git object database is untrusted after the first agent run. Trust anchors are captured
# BEFORE any agent run, in shell variables only: the default-branch commit, the origin URL, .git/config, and the
# blob ids of the protected files at BASE_SHA. Every later trusted read comes from an authenticated fresh repo.
# With the network limit on, .git has been in another account's hands since the set-up step: a later step believes only
# the copy that step kept (net_keep), in a folder of the runner's user alone, made before any code of the pull request ran.
AGENT_GIT_BAD=""
if [ "\${FACTORY_NET:-}" = on ]; then
  NET_KEEP="${NET_KEEP_DIR}"
  if ! { [ ! -L "$NET_KEEP" ] && SNAP_CFG="$(cat -- "$NET_KEEP/config" && echo x)" && BASE_SHA="$(cat -- "$NET_KEEP/base")" \\
    && ORIGIN_URL="$(git config -f "$NET_KEEP/config" --get remote.origin.url)" && [[ "$BASE_SHA" =~ ^[0-9a-f]{40}$ ]]; }; then
    echo "::error::the copy of .git/config kept for the network limit is missing"
    exit 1
  fi
else
  BASE_SHA="$(tgit rev-parse "origin/$DEFAULT_BRANCH")"
  ORIGIN_URL="$(git config --get remote.origin.url)"
  SNAP_CFG="$(cat "$GITDIR/config"; echo x)"
fi
# New bare repo; everything in it arrives through git fetch, which verifies every object's hash.
fresh_repo() {
  if [ -n "$FR" ]; then rm -rf "\${FR:?}"; fi
  FR="$(mktemp -d "$RUNNER_TEMP/fresh.XXXXXX")" || return 1
  fgit init -q --bare "$FR"
}
fetch_base() {
  fgit fetch -q --no-tags --depth=1 "$ORIGIN_URL" "$BASE_SHA"
}
# c6: BASE_SHA with its full history in $FR (unshallowed), as every scan scoped with --not "$BASE_SHA" (M1) needs.
base_full() {
  if [ -f "$FR/shallow" ]; then fgit fetch -q --no-tags --unshallow "$ORIGIN_URL" "$BASE_SHA"
  elif ! fgit cat-file -e "$BASE_SHA^{commit}" 2> /dev/null; then fgit fetch -q --no-tags "$ORIGIN_URL" "$BASE_SHA"; fi
}
# Protected-path signature of a commit: its ls-tree records for the protected paths. NUL-terminated (-z) so quoted or
# non-ASCII names are never mangled; converted to lines only for storing in a variable (a newline in a file name
# makes the comparison fail, i.e. closed).
prot_sig() {
  fgit ls-tree -r -z "$1" | { grep -z -E "$PROTECTED_RE" || true; } | tr '\\0' '\\n'
}
# CODE SIG of a commit (in $FR): sha256 of its full ls-tree -r -z records (paths, modes and blob ids) EXCEPT the
# factory record files, i.e. only regular non-executable files with a known record name directly in
# factory-evidence/<this change id>/. Everything else under factory-evidence/ (other names, subfolders, other change
# ids, symlinks, mode changes) is part of the signature, so content verified code could reach there cannot change
# after verification without moving the signature, while evidence-only factory commits keep it.
RECORD_NAMES='meta\\.json|spec\\.md|plan\\.md|review\\.md|security\\.md|test-output\\.txt|test-result\\.json|cost\\.json|checkpoints\\.json|deploy\\.json|pr\\.md|ticket\\.md|baseline\\.json|ai-review\\.json|ai-review-replies\\.json|ai-review-decisions\\.json|ai-review-posted\\.json|review-findings\\.json|review-e2e\\.md|review-e2e\\.json|review-e2e-log\\.jsonl|review-replies-input\\.json|review-fix-empty\\.json|network\\.json|review-e2e-[0-9]+\\.png'
code_sig() {
  local idre="\${ID//./\\\\.}"
  fgit cat-file -e "$1^{commit}" 2> /dev/null || return 1
  fgit ls-tree -r -z "$1" | { grep -z -v -E "^100644 blob [0-9a-f]+"$'\\t'"factory-evidence/$idre/($RECORD_NAMES)\\$" || true; } | sha256sum | cut -c1-64
}
# Symlinks of commit $1 (in $FR) that resolve into factory-evidence/ (chains and relative paths followed lexically,
# component by component; an absolute target, or one leaving the repository, counts when it names factory-evidence),
# and every symlink inside factory-evidence/. Prints the offending paths (at most 10, sanitised); empty when none.
ev_links() {
  local meta path mode type blob
  if ! fgit cat-file -e "$1^{commit}" 2> /dev/null; then
    echo "(commit-unreadable)"
    return 0
  fi
  while IFS=$'\\t' read -r -d '' meta path; do
    read -r mode type blob <<< "$meta"
    [ "$mode" = 120000 ] || continue
    printf '%s\\0%s\\0' "$path" "$(fgit cat-file blob "$blob")"
  done < <(fgit ls-tree -r -z "$1") | node -e 'const b=require("fs").readFileSync(0,"utf8").split("\\0");const L=new Map();for(let i=0;i+1<b.length;i+=2)L.set(b[i],b[i+1]);const E="factory-evidence";const into=(p,t)=>{if(t.startsWith("/"))return t.split("/").includes(E);let todo=t.split("/"),cur=p.split("/").slice(0,-1),hops=0;while(todo.length){const c=todo.shift();if(c===""||c===".")continue;if(c===".."){if(cur.length===0)return todo.includes(E);cur.pop();continue}cur.push(c);if(cur[0]===E)return true;const k=cur.join("/");if(L.has(k)){if(++hops>40)return true;const t2=L.get(k);cur.pop();if(t2.startsWith("/"))return t2.split("/").includes(E);todo=t2.split("/").concat(todo)}}return false};const bad=[];for(const [p,t] of L)if(p===E||p.startsWith(E+"/")||into(p,t))bad.push(p.replace(/[^A-Za-z0-9._\\/-]/g,"?"));process.stdout.write(bad.slice(0,10).join(" "))'
}
# Value of the newest Factory-Verified-Code trailer on this change's own commits up to $1 ($1 --not BASE_SHA, M1: a
# commit merged in from the default branch never counts; in $FR, which must hold BASE_SHA's history; topological order,
# so a descendant always wins): a CODE SIG, or none (also when no commit carries one or its value is malformed). Every trusted persist commit
# carries one, so a trailer the agent pushed itself is always superseded by its run's persist commit. A person with push
# access can still write one: a RECORD, not a security boundary against them (the deploy job compares the run job's
# output instead).
verified_trailer() {
  local v
  base_full || true
  v="$({ fgit log --topo-order -1 --format=%B --grep='^Factory-Verified-Code: ' "$1" --not "$BASE_SHA" 2> /dev/null || true; } | sed -n -E 's/^Factory-Verified-Code: ([0-9a-f]{64}|none)$/\\1/p' | tail -1)"
  printf '%s' "\${v:-none}"
}
# Time (ISO) the CODE SIG $1 became verified on refs/remotes/tip (in $FR): walking the change's own commits (--not
# BASE_SHA, M1) newest first (topological order) over the commits that carry a Factory-Verified-Code trailer (valued as verified_trailer does: the last valid
# value, else none), the committer date of the OLDEST one in the unbroken run whose value is $1; empty when the newest
# trailer differs, when there is none, or on any read error (fail closed: no deploy approval then counts). A code
# change verified again starts a new run, so the time moves forward and an earlier approval is stale; evidence-only
# commits (the deploy agent's run included) carry the value forward and keep it. Hardening: the result is the LATEST
# committer date among that oldest commit and every older commit down to and including the one that ends the run (the
# code pushes since the previous verification), so a backdated trailer commit cannot pull the time before them.
verified_since() {
  base_full || true
  { fgit log --topo-order -z --format='%ct%n%B' refs/remotes/tip --not "$BASE_SHA" 2> /dev/null || true; } | node -e 'const s=process.argv[1];const rs=require("fs").readFileSync(0,"utf8").split("\\0");let o=false,mx=0,bad=false;for(const r of rs){if(r.trim()==="")continue;const i=r.indexOf("\\n");const ct=Number(i<0?r:r.slice(0,i));if(!Number.isFinite(ct)||ct<=0){bad=true;break}const ls=(i<0?"":r.slice(i+1)).split("\\n");let t=null;if(ls.some((l)=>l.startsWith("Factory-Verified-Code: "))){const v=ls.map((l)=>/^Factory-Verified-Code: ([0-9a-f]{64}|none)$/.exec(l)).filter(Boolean);t=v.length?v[v.length-1][1]:"none"}if(t===null){if(o)mx=Math.max(mx,ct);continue}if(t!==s){if(o)mx=Math.max(mx,ct);break}o=true;mx=ct}if(o&&!bad&&/^[0-9a-f]{64}$/.test(s))process.stdout.write(new Date(mx*1000).toISOString().replace(/\\.\\d{3}Z$/,"Z"))' "$1"
}
fresh_repo
fetch_base
BASE_LS="$(prot_sig "$BASE_SHA")"
# Fresh read-only copy of the trusted CLI and config, authenticated by BASE_SHA; called at the start of every
# iteration and again right after each run.
extract_trusted() {
  # Each step returns on failure: a caller under \`if !\` has errexit off. TDIR and FACTORY_CONFIG stay empty until
  # both files were read, so a failed call never leaves an earlier copy (a later run's code could have rewritten it).
  # TSUM (sha256sum -c lines for tcli; never exported or written) takes its sums from the git blobs, not the files.
  local d cli cfg
  TDIR=""
  TSUM=""
  export FACTORY_CONFIG=""
  fresh_repo || return 1
  fetch_base || return 1
  d="$(mktemp -d "$RUNNER_TEMP/factory-trusted.XXXXXX")" || return 1
  fgit cat-file blob "$BASE_SHA:.factory/factory.mjs" > "$d/factory-trusted.mjs" || return 1
  fgit cat-file blob "$BASE_SHA:factory.yaml" > "$d/factory.yaml" || return 1
  # An empty CLI would exit 0 and do nothing.
  [ -s "$d/factory-trusted.mjs" ] && [ -s "$d/factory.yaml" ] || return 1
  chmod 0444 "$d/factory-trusted.mjs" "$d/factory.yaml" || return 1
  chmod 0555 "$d" || return 1
  cli="$(fgit cat-file blob "$BASE_SHA:.factory/factory.mjs" | sha256sum)" || return 1
  cfg="$(fgit cat-file blob "$BASE_SHA:factory.yaml" | sha256sum)" || return 1
  TSUM="\${cli%-}$d/factory-trusted.mjs"$'\\n'"\${cfg%-}$d/factory.yaml"
  TDIR="$d"
  export FACTORY_CONFIG="$TDIR/factory.yaml"
}
extract_trusted
# meta.json's tier, or low when it is missing or unreadable. Only ever used as a FLOOR: meta.json is a record the
# agent can write, so the effective tier is always re-derived from trusted sources (effective_tier).
meta_tier() {
  node -e 'let t;try{t=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).tier}catch{}process.stdout.write(["low","medium","high"].includes(t)?t:"low")' "$EV/meta.json"
}
# A change id issue-<n> names the issue it came from; its labels are a trusted classification input.
ISSUE=""
if [[ "$ID" =~ ^issue-([0-9]+)$ ]]; then ISSUE="\${BASH_REMATCH[1]}"; fi
# Effective tier = max(meta.json tier, trusted classify of the PR's changed paths + labels (current and ever added)
# + the issue's labels), recomputed every iteration with the trusted CLI and gh. When it is higher than meta.json's,
# the trusted raise-tier rewrites meta.json (tier + gates from the config). Sets TIER.
effective_tier() {
  local m args=()
  m="$(meta_tier)"
  if [ -n "$PR" ]; then args+=(--pr "$PR"); fi
  if [ -n "$ISSUE" ]; then args+=(--issue "$ISSUE"); fi
  TIER="$(tcli classify "\${args[@]}" --repo "$GITHUB_REPOSITORY" --floor "$m" --config "$FACTORY_CONFIG")" || return 1
  if [ "$TIER" != "$m" ] || [ ! -f "$EV/meta.json" ]; then
    if [ -f "$EV/meta.json" ]; then
      tcli evidence raise-tier --change "$ID" --tier "$TIER" --config "$FACTORY_CONFIG" > /dev/null || return 1
    else
      tcli evidence init --change "$ID" --tier "$TIER" --config "$FACTORY_CONFIG" > /dev/null || return 1
    fi
  fi
}
# Trusted spec/plan timestamps: the newest committer date among this change's own commits on the REMOTE factory/<id>
# branch (read in a fresh authenticated repo; --not BASE_SHA, M1: the trailer names files, not the change, so another
# change's persist commit merged in from the default branch must never count) that touched the file or that a trusted
# persist commit names in its Factory-Evidence-Changed trailer. Sets SPEC_AT and PLAN_AT (ISO, empty when unknown). The guard refuses history
# rewrites of the own branch, so a later backdated commit cannot hide an earlier trusted one.
path_time() {
  local t f="$1"
  base_full || true
  shift
  t="$({ fgit log --format=%ct refs/remotes/tip "$@" -- "$EV/$f"; fgit log -E --format=%ct --grep="^Factory-Evidence-Changed:.* $f( |\$)" refs/remotes/tip "$@"; } | sort -n | tail -1)"
  if [ -n "$t" ]; then date -u -d "@$t" +%Y-%m-%dT%H:%M:%SZ; fi
}
# spec.md / plan.md on the remote tip must be absent or a regular file of at most 5 MiB: a symlink, directory or
# oversized file is never persisted (so never named in a trusted trailer) and would hide a change behind a
# backdated agent commit. Returns 1 (fail closed) otherwise.
spec_plan_ok() {
  local n meta mode type blob
  for n in spec.md plan.md; do
    meta="$(fgit ls-tree refs/remotes/tip -- "$EV/$n")" || return 1
    [ -n "$meta" ] || continue
    read -r mode type blob <<< "\${meta%%$'\t'*}"
    if [ "$type" != blob ] || { [ "$mode" != 100644 ] && [ "$mode" != 100755 ]; }; then
      echo "::error::$n on the remote branch is not a regular file"
      return 1
    fi
    if [ "$(fgit cat-file -s "$blob")" -gt 5242880 ]; then
      echo "::error::$n on the remote branch is larger than 5 MiB"
      return 1
    fi
  done
}
# The newest Factory-Ticket-Sig on this change's own commits (refs/remotes/tip, not those of the default branch tip: M1),
# in $FR; empty when none.
ticket_snap() {
  base_full || true
  { fgit log --topo-order -1 --format=%B --grep='^Factory-Ticket-Sig: ' refs/remotes/tip --not "$BASE_SHA" 2> /dev/null || true; } | sed -n -E 's/^Factory-Ticket-Sig: ([0-9a-f]{64})$/\\1/p' | tail -1
}
# Also the code facts: TIP_CODE (CODE SIG of the remote tip) and CODE_OK=yes iff the newest Factory-Verified-Code
# trailer on the branch equals it (this exact code passed a trusted verify-stage test run). And the ticket: TICKET_SNAP
# (the snapshot's signature) and TICKET_CHANGED_AT (the issue's updatedAt when the live ticket the ticket step read,
# FACTORY_TICKET_SIG, differs from the snapshot).
evidence_times() {
  local own
  SPEC_AT=""
  PLAN_AT=""
  TIP_CODE=""
  CODE_OK=no
  VERIFIED_AT=""
  TICKET_SNAP=""
  TICKET_DIFF=""
  TICKET_CHANGED_AT=""
  CI_COMMITS=""
  CI_ROUNDS=0
  fresh_repo
  own="$(own_sha)" || return 1
  if [ -n "$own" ]; then
    fgit fetch -q --no-tags "$ORIGIN_URL" "+refs/heads/factory/$ID:refs/remotes/tip" || return 1
    base_full || return 1
    TICKET_SNAP="$(ticket_snap)"
    if [ -n "$TICKET_SNAP" ] && [[ "\${FACTORY_TICKET_SIG:-}" =~ ^[0-9a-f]{64}$ ]] && [ "$TICKET_SNAP" != "$FACTORY_TICKET_SIG" ]; then TICKET_DIFF=1; fi
    # The time of the latest record of the ticket on this change's own commits (I1): a spec approval must be later.
    TICKET_CHANGED_AT="$(path_time ticket.md --not "$BASE_SHA")"
    spec_plan_ok || { comment "Factory stopped: spec.md or plan.md on the branch is a symlink, not a regular file, or larger than 5 MiB."; return 1; }
    SPEC_AT="$(path_time spec.md --not "$BASE_SHA")"
    PLAN_AT="$(path_time plan.md --not "$BASE_SHA")"
    TIP_CODE="$(code_sig refs/remotes/tip)" || return 1
    if [ "$(verified_trailer refs/remotes/tip)" = "$TIP_CODE" ]; then
      CODE_OK=yes
      VERIFIED_AT="$(verified_since "$TIP_CODE")"
    fi
    review_commits
    # The client's CI (FACTORY_CI=1): the commits whose checks count, and the fix rounds spent.
    if [ "\${FACTORY_CI:-}" = 1 ] && [ "$CODE_OK" = yes ]; then
      ci_commits
      ci_rounds
    fi
  fi
}
# The client's CI: CI_COMMITS (comma-separated, newest first, at most 50): the first-parent commits of the remote tip that
# carry the tip's CODE SIG, up to the first commit with other code. So an evidence-only factory commit, or a person's empty
# commit that starts the client's CI, keeps the checks of the code they were made for. A commit the factory made (a Factory-*
# trailer, or a subject starting "factory: " or "format: ") is listed as <sha>:f: its green run never clears a failure, only
# a report on a commit without that marker does (src/checks/state.ts). The marker is read from the message, so a commit
# the builder agent pushes itself (no trailer) counts as ordinary.
ci_commits() {
  local c s m first list=""
  CI_COMMITS=""
  while IFS= read -r c; do
    [[ "$c" =~ ^[0-9a-f]{40}$ ]] || continue
    s="$(code_sig "$c")" || break
    [ "$s" = "$TIP_CODE" ] || break
    m="$(fgit log -1 --format=%B "$c" 2> /dev/null || true)"
    IFS= read -r first <<< "$m" || true
    if printf '%s\n' "$m" | grep -Eq '^Factory-[A-Za-z-]+: ' || [[ "$first" =~ ^(factory|format):\  ]]; then c="$c:f"; fi
    list="$list,$c"
  done < <(fgit rev-list --first-parent --max-count=50 refs/remotes/tip --not "$BASE_SHA" 2> /dev/null || true)
  CI_COMMITS="\${list#,}"
}
# CI_ROUNDS: the Factory-Ci-Fix claims on this change's own commits (every claim counts, also two for one code; a round that
# ran on the current code and left it unchanged makes it 2, see below). In local mode no round is automatic: 2 means the rounds are used up, so the stage is await-ci and /factory fix runs the round.
ci_rounds() {
  CI_ROUNDS="$(fgit log --format=%B refs/remotes/tip --not "$BASE_SHA" 2> /dev/null | grep -Ec '^Factory-Ci-Fix: [0-9a-f]{64}$' || true)"
  [[ "$CI_ROUNDS" =~ ^[0-9]{1,6}$ ]] || CI_ROUNDS=2
  if [ "$CI_ROUNDS" -gt 99 ]; then CI_ROUNDS=99; fi
  # A round that ran on this very code and left it unchanged is not repeated by the next event. Its proof is the builder's
  # evidence commit after the claim (the first "ai-fix" one; later ones belong to later runs) with the same code. A claim
  # without one never got its builder run or its evidence, also when other commits came after it: that round is retried.
  local hit c
  if [[ "$TIP_CODE" =~ ^[0-9a-f]{64}$ ]]; then
    while IFS= read -r hit; do
      [ -n "$hit" ] || continue
      c=""
      IFS= read -r c < <(fgit log --topo-order --reverse --format=%H --grep="^factory: evidence for $ID (ai-fix)\\$" "$hit..refs/remotes/tip" --not "$BASE_SHA" 2> /dev/null || true) || true
      if [ -n "$c" ] && [ "$(code_sig "$c")" = "$TIP_CODE" ]; then CI_ROUNDS=2; break; fi
    done < <(fgit log --format=%H --grep="^Factory-Ci-Fix: $TIP_CODE\\$" refs/remotes/tip --not "$BASE_SHA" 2> /dev/null || true)
  fi
  if [ -n "\${LOCAL_MODE:-}" ]; then CI_ROUNDS=2; fi
}
# High tier: the commits PR reviews were made on (REST commit_id) whose CODE SIG equals TIP_CODE, comma-separated in
# REVIEW_COMMITS (facts --review-commits). A commit is read from the fresh repo (fetched by SHA when it is not on the
# branch, so it is authenticated by its hash); an unfetchable commit or a review without commit_id does not count.
# Evidence-only commits after the review keep the CODE SIG, so they do not invalidate it.
review_commits() {
  local json c s
  REVIEW_COMMITS=""
  [ -n "$PR" ] || return 0
  if ! json="$(gh api "repos/$GITHUB_REPOSITORY/pulls/$PR/reviews" --paginate --slurp)"; then
    echo "::warning::could not read the pull request reviews; no review approval counts"
    return 0
  fi
  while IFS= read -r c; do
    [[ "$c" =~ ^[0-9a-f]{40}$ ]] || continue
    if ! fgit cat-file -e "$c^{commit}" 2> /dev/null; then
      fgit fetch -q --no-tags "$ORIGIN_URL" "$c" 2> /dev/null || continue
    fi
    s="$(code_sig "$c")" || continue
    if [ "$s" = "$TIP_CODE" ]; then REVIEW_COMMITS="$REVIEW_COMMITS,$c"; fi
  done < <(printf '%s' "$json" | node -e 'let p;try{p=JSON.parse(require("fs").readFileSync(0,"utf8"))}catch{p=[]}const s=new Set();for(const r of [p].flat(2))if(r&&typeof r.commit_id==="string")s.add(r.commit_id);process.stdout.write([...s].join("\\n")+"\\n")')
  REVIEW_COMMITS="\${REVIEW_COMMITS#,}"
}
# Trusted run facts for the current iteration. Sets FACTS.
compute_facts() {
  local args=(--change "$ID" --tier "$TIER" --config "$FACTORY_CONFIG" --code-verified "$CODE_OK")
  if [ -n "$PR" ]; then args+=(--pr "$PR" --repo "$GITHUB_REPOSITORY" --review-commits "$REVIEW_COMMITS"); fi
  # The client's CI: without commits the CI fact is unknown (never green).
  if [ "\${FACTORY_CI:-}" = 1 ] && [ -n "$PR" ] && [ -n "\${CI_COMMITS:-}" ]; then args+=(--ci-commits "$CI_COMMITS" --ci-rounds "\${CI_ROUNDS:-0}" --ci-waited "\${CI_WAITED:-no}"); fi
  if [ -n "$SPEC_AT" ]; then args+=(--spec-updated-at "$SPEC_AT"); fi
  if [ -n "$PLAN_AT" ]; then args+=(--plan-updated-at "$PLAN_AT"); fi
  # Without a verification time no deploy approval counts (facts sets no deployUpdatedAt; fail closed).
  if [ -n "\${VERIFIED_AT:-}" ]; then args+=(--code-verified-at "$VERIFIED_AT"); fi
  if [ -n "\${TICKET_CHANGED_AT:-}" ]; then args+=(--ticket-changed-at "$TICKET_CHANGED_AT"); fi
  # The tip's CODE SIG: an AI review record counts only for the code it reviewed (AI review on: FX_AI).
  if [ -n "$FX_AI" ] && [[ "$TIP_CODE" =~ ^[0-9a-f]{64}$ ]]; then args+=(--code "$TIP_CODE"); fi
  FACTS="$(tcli facts "\${args[@]}")"
}
# EVIDENCE PERSISTENCE (the only way trusted evidence reaches the remote). In a fresh authenticated repo: start
# from the remote factory/<id> tip (or BASE_SHA when the branch does not exist), add every flat regular file of the
# WORKSPACE evidence folder (no symlinks, no subdirectories, names matching the evidence-name rule, at most 5 MiB
# each) via hash-object + update-index, write the tree and, when it differs (or a file changed since $2, the pre-run
# tip), commit it as factory-bot with the real current date and push with a lease on the observed tip. The
# workspace branch is then moved (mixed reset: work tree untouched) to the pushed commit, so the agent's next
# next push of the PR branch fast-forwards. Each persisted file is also staged for the evidence artifact.
FLAT_RE='^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$'
persist_evidence() {
  local stage="$1" ref="$2" tip base idx tree commit f name blob old changed="" art msg n bsig vcode now
  # A symlinked evidence folder (or factory-evidence) is refused: its files would come from elsewhere.
  if [ -L factory-evidence ] || [ -L "$EV" ]; then
    echo "::error::the evidence folder is a symlink"
    return 1
  fi
  PERSIST_CREATED=""
  PERSIST_LEASE_FAIL=""
  PERSIST_NET_FAIL=""
  # A missing evidence folder fails: the run must not end with remote changes that no trusted commit covers.
  if [ ! -d "$EV" ]; then
    echo "::error::the evidence folder is missing"
    return 1
  fi
  fresh_repo
  # A retry after a push whose fate is unknown may meet the same outage: that is one more attempt, not the end.
  if ! tip="$(own_sha)"; then
    [ -z "\${PERSIST_SENT#-}" ] || PERSIST_NET_FAIL=1
    return 1
  fi
  if [ -n "$tip" ]; then
    fgit fetch -q --no-tags "$ORIGIN_URL" "+refs/heads/factory/$ID:refs/remotes/tip" || return 1
    [ "$(fgit rev-parse refs/remotes/tip)" = "$tip" ] || return 1
    # The commit an earlier attempt of this loop pushed is the tip: it landed, and only the answer was lost.
    if [ "$tip" = "\${PERSIST_SENT#-}" ]; then
      persist_landed "$tip"
      return
    fi
    # BASE_SHA's history: the trailer scans read only this change's own commits (M1).
    base_full || return 1
    base="$tip"
  else
    fetch_base || return 1
    base="$BASE_SHA"
  fi
  local lost=""
  if [ -z "$ref" ]; then ref="$base"; fi
  # A pre-run tip that cannot be fetched leaves no range to check for forged trailers (below).
  fgit cat-file -e "$ref^{commit}" 2> /dev/null || fgit fetch -q --no-tags "$ORIGIN_URL" "$ref" 2> /dev/null || { ref="$base"; lost=1; }
  # The Factory-Verified-Code trailer (the durable verification record): verify records TESTED_SIG only when its
  # trusted tests passed on a work tree whose code equals the code persisted here; build never records (review.md is
  # produced at verify); every other stage carries the pre-run record forward only while the code is unchanged.
  bsig="$(code_sig "$base")" || return 1
  case "$stage" in
    verify)
      vcode=none
      if [ -n "$TESTED_SIG" ] && [ "$TESTED_SIG" = "$bsig" ]; then vcode="$bsig"; fi
      ;;
    build) vcode=none ;;
    *)
      vcode="$(verified_trailer "$ref")"
      [ "$vcode" = "$bsig" ] || vcode=none
      ;;
  esac
  # Only the trusted persist commits carry a Factory-Verified-Code line. One on any commit pushed since the pre-run tip
  # (ref..base: the agent's pushes, or a push that raced this run) is a forgery, possibly backdated to make an earlier
  # deploy approval count (verified_since): this commit then records none, in every stage, so the forged line never
  # starts or extends a verified run; the next run verifies again on top. An unreadable range, or a pre-run tip that
  # cannot be fetched, counts as forged.
  PERSIST_FORGED=""
  PERSIST_HANDLED=""
  if [ -n "$lost" ]; then
    PERSIST_FORGED=1
    vcode=none
  elif [ "$ref" != "$base" ]; then
    if ! n="$(fgit log --format=%B "$ref..$base" --not "$BASE_SHA")" || grep -q '^Factory-Verified-Code' <<< "$n"; then
      PERSIST_FORGED=1
      vcode=none
    fi
    # I2: a commit pushed during an agent run that carries a Factory-Command-Handled or Factory-Ticket-Sig line (only the
    # factory writes them; factory run refuses them too) fails the persist, and the run is rewound.
    if [ -z "\${LOCAL_MODE:-}" ] && grep -Eq '^Factory-(Command-Handled|Ticket-Sig):' <<< "\${n:-}"; then
      echo "::error::a commit pushed during the run carries a Factory-Command-Handled or Factory-Ticket-Sig line"
      PERSIST_HANDLED=1
      return 1
    fi
  fi
  idx="$(mktemp -d "$RUNNER_TEMP/idx.XXXXXX")/index"
  art="$RUNNER_TEMP/factory-evidence-artifact/$ID"
  mkdir -p "$art"
  GIT_INDEX_FILE="$idx" fgit read-tree "$base" || return 1
  for f in "$EV"/*; do
    name="\${f##*/}"
    if [ ! -e "$f" ] && [ ! -L "$f" ]; then continue; fi
    if ! [[ "$name" =~ $FLAT_RE ]] || [[ "$name" == *. ]] || [[ "$name" == *..* ]]; then
      echo "::warning::evidence file skipped (invalid name)"
      continue
    fi
    # spec.md and plan.md are approval-gated: one that cannot be persisted fails the persist (never skipped).
    if [ "$name" = spec.md ] || [ "$name" = plan.md ]; then
      if [ -L "$f" ]; then echo "::error::evidence $name is a symlink"; return 1; fi
      if [ ! -f "$f" ]; then echo "::error::evidence $name is not a regular file"; return 1; fi
      if [ "$(stat -c %s -- "$f")" -gt 5242880 ]; then echo "::error::evidence $name is larger than 5 MiB"; return 1; fi
    fi
    if [ -L "$f" ] || [ ! -f "$f" ]; then
      echo "::warning::evidence $name skipped (not a regular file)"
      continue
    fi
    if { [ "$name" = test-output.txt ] || [ "$name" = test-result.json ]; } && [ -z "$TESTS_RAN" ]; then
      echo "::notice::evidence $name not persisted (only a trusted test run's result is)"
      continue
    fi
    if [ "$(stat -c %s -- "$f")" -gt 5242880 ]; then
      echo "::warning::evidence $name skipped (larger than 5 MiB)"
      continue
    fi
    blob="$(fgit hash-object -w --no-filters --stdin < "$f")" || return 1
    GIT_INDEX_FILE="$idx" fgit update-index --add --cacheinfo "100644,$blob,$EV/$name" || return 1
    cp -- "$f" "$art/$name" || true
    old="$(fgit rev-parse -q --verify "$ref:$EV/$name" 2> /dev/null || true)"
    if [ "$old" != "$blob" ]; then changed="$changed $name"; fi
  done
  # The trusted records come only from the workspace, where only trusted steps write them (records_restore): one missing
  # there (or not a regular file) is removed, so a copy an agent pushed never stays on the branch.
  for n in "\${TRUSTED_RECORDS[@]}"; do
    if [ ! -f "$EV/$n" ] || [ -L "$EV/$n" ]; then GIT_INDEX_FILE="$idx" fgit update-index --force-remove -- "$EV/$n" || return 1; fi
  done
  if [ -n "$FX_AI" ]; then
    # A local fix's replies input, once review replies consumed it (local_review), leaves the branch.
    if [ ! -e "$EV/review-replies-input.json" ]; then GIT_INDEX_FILE="$idx" fgit update-index --force-remove -- "$EV/review-replies-input.json" || return 1; fi
    # So is its empty-fix marker (review-fix-empty.json): consumed by review_fix_noop in local_review.
    if [ ! -e "$EV/review-fix-empty.json" ]; then GIT_INDEX_FILE="$idx" fgit update-index --force-remove -- "$EV/review-fix-empty.json" || return 1; fi
  fi
  # Evidence files changed ON THE REMOTE since the pre-run tip (agent pushes, skipped files included) are named in
  # the trailer too, so their trusted time is this commit's real date whatever date the agent's commit carries.
  while IFS= read -r n; do
    n="\${n#"$EV/"}"
    [ -n "$n" ] || continue
    case " $changed " in *" $n "*) ;; *) changed="$changed $n" ;; esac
  done < <(fgit diff --name-only "$ref" "$base" -- "$EV/" | { grep -E "^$EV/[^/]+\$" || true; })
  # Without the pre-run tip a change to spec.md or plan.md cannot be seen: both are named, so their approvals go stale.
  if [ -n "$lost" ]; then
    for n in spec.md plan.md; do
      case " $changed " in *" $n "*) ;; *) changed="$changed $n" ;; esac
    done
  fi
  tree="$(GIT_INDEX_FILE="$idx" fgit write-tree)" || return 1
  # Nothing to persist AND the remote did not move since the pre-run tip: no commit. When the remote moved (agent
  # pushes), a trusted commit is always created on top, so the pushed range is covered with the real date.
  PERSIST_VCODE="$vcode"
  PERSIST_CODE="$bsig"
  if [ "$tree" = "$(fgit rev-parse "$base^{tree}")" ] && [ -z "$changed" ] && [ "$base" = "$ref" ] && [ "$(verified_trailer "$base")" = "$vcode" ]; then
    PERSISTED="$base"
    return 0
  fi
  msg="factory: evidence for $ID ($stage)"$'\\n'
  if [ -n "$changed" ]; then msg="$msg"$'\\n'"Factory-Evidence-Changed:$changed"; fi
  msg="$msg"$'\\n'"Factory-Verified-Code: $vcode"
  # The ticket snapshot's signature is carried by every persist commit, so a line an agent pushed never stands newest.
  if [[ "\${TICKET_SNAP:-}" =~ ^[0-9a-f]{64}$ ]]; then msg="$msg"$'\\n'"Factory-Ticket-Sig: $TICKET_SNAP"; fi
  PERSIST_VCODE="$vcode"
  commit="$(printf '%s\n' "$msg" | GIT_AUTHOR_NAME=factory-bot GIT_AUTHOR_EMAIL=factory-bot@users.noreply.github.com \
    GIT_COMMITTER_NAME=factory-bot GIT_COMMITTER_EMAIL=factory-bot@users.noreply.github.com fgit commit-tree "$tree" -p "$base")" || return 1
  if ! fgit push -q --force-with-lease="refs/heads/factory/$ID:$tip" "$ORIGIN_URL" "$commit:refs/heads/factory/$ID"; then
    # Cut off: the push may have landed all the same (its own commit is the tip). Not landed: the caller tries again.
    # Unread: the next attempt finds out (PERSIST_SENT, kept only inside a caller's loop).
    [ -z "\${PERSIST_SENT:-}" ] || PERSIST_SENT="$commit"
    now="$(own_sha)" || now="$tip"
    if [ "$now" != "$commit" ]; then
      if [ "$now" = "$tip" ]; then PERSIST_NET_FAIL=1; else PERSIST_LEASE_FAIL=1; fi
      return 1
    fi
  fi
  persist_landed "$commit"
}
# The trusted commit $1 (in $FR) is on the remote.
persist_landed() {
  PERSISTED="$1"
  PERSIST_CREATED="$1"
  tgit fetch -q --no-tags "$FR" "$1" || return 1
  tgit update-ref "refs/remotes/origin/factory/$ID" "$1" || return 1
  tgit reset -q --mixed "$1" || return 1
}
# The work tree's code (everything outside factory-evidence/) equals commit $1 (in $FR): every tracked file re-hashed
# with a fresh index and no untracked, non-ignored file. Ignored files (dependencies, build output) are not compared.
worktree_code_is() {
  local idx
  idx="$(mktemp -d "$RUNNER_TEMP/idx.XXXXXX")/index"
  GIT_INDEX_FILE="$idx" fgit read-tree "$1" || return 1
  GIT_INDEX_FILE="$idx" GIT_WORK_TREE="$WORKTREE" fgit update-index -q --refresh > /dev/null || true
  GIT_INDEX_FILE="$idx" GIT_WORK_TREE="$WORKTREE" fgit diff-files --quiet -- . ':(exclude)factory-evidence' || return 1
  [ -z "$(GIT_INDEX_FILE="$idx" GIT_WORK_TREE="$WORKTREE" fgit ls-files --others --exclude-standard -- . ':(exclude)factory-evidence')" ]
}
# I-2: right before the trusted tests of a build or verify run the work tree is brought to the PUSHED code: tracked
# files outside factory-evidence/ are written from the authenticated remote tip and untracked, non-ignored files
# outside it are removed; ignored files (installed dependencies) and the evidence folder (the run's unpersisted
# records) stay. Sets DISCARDED (the names that were discarded, at most 20); returns 1 when it could not.
sync_to_pushed() {
  local idx list
  DISCARDED=""
  fetch_tip || return 1
  idx="$(mktemp -d "$RUNNER_TEMP/idx.XXXXXX")/index"
  GIT_INDEX_FILE="$idx" fgit read-tree "$RTIP" || return 1
  GIT_INDEX_FILE="$idx" GIT_WORK_TREE="$WORKTREE" fgit update-index -q --refresh > /dev/null || true
  list="$({ GIT_INDEX_FILE="$idx" GIT_WORK_TREE="$WORKTREE" fgit diff-files --name-only -- . ':(exclude)factory-evidence' \
    && GIT_INDEX_FILE="$idx" GIT_WORK_TREE="$WORKTREE" fgit ls-files --others --exclude-standard --directory -- . ':(exclude)factory-evidence'; } | awk 'NR <= 20' | tr '\\n' ' ')" || return 1
  [ -n "$list" ] || return 0
  DISCARDED="\${list//[^A-Za-z0-9._\/ -]/?}"
  GIT_INDEX_FILE="$idx" GIT_WORK_TREE="$WORKTREE" fgit clean -fdq -- . ':(exclude)factory-evidence' || return 1
  GIT_INDEX_FILE="$idx" GIT_WORK_TREE="$WORKTREE" fgit ls-files -z -- . ':(exclude)factory-evidence' \
    | GIT_INDEX_FILE="$idx" GIT_WORK_TREE="$WORKTREE" fgit checkout-index -f -q -z --stdin || return 1
}
# 0 iff the remote tip (RTIP, from sync_to_pushed) changes something outside factory-evidence/ since the default
# branch. Anything that cannot be compared counts as no code.
branch_has_code() {
  local rc=0
  [ -n "$RTIP" ] || return 1
  # Before the first build the branch is never merged with the default branch, so BASE_SHA can be missing from the fresh repo.
  # The fresh repo holds only factory/<id>: when the default branch moved ahead and was never merged in, BASE_SHA is
  # not there and the three-dot diff (which needs the merge base) would fail with 128.
  base_full || return 1
  fgit diff --quiet "$BASE_SHA...$RTIP" -- . ':(exclude)factory-evidence' > /dev/null 2>&1 || rc=$?
  [ "$rc" -eq 1 ]
}
# Right before the trusted test run of a verify stage: TESTED_SIG := CODE SIG of the remote tip when the work tree's
# code equals it (no tested-but-unpushed and no pushed-but-untested code); empty otherwise (nothing is recorded).
tested_code() {
  TESTED_SIG=""
  LINKS_BAD=""
  fetch_tip || { echo "::warning::cannot read the remote tip; the verification is not recorded"; return 0; }
  if ! worktree_code_is "$RTIP"; then
    echo "::warning::the tested work tree differs from the code on the remote branch (uncommitted, unpushed or unpulled code); the verification is not recorded"
    return 0
  fi
  # A symlink into factory-evidence/ (or inside it) would let verified code reach content outside the signature's
  # reach or a record file: such a tree is never recorded as verified (LINKS_BAD names them for the PR comment).
  LINKS_BAD="$(ev_links "$RTIP")"
  if [ -n "$LINKS_BAD" ]; then
    echo "::warning::symlinks into or inside factory-evidence/: $LINKS_BAD; the verification is not recorded"
    return 0
  fi
  TESTED_SIG="$(code_sig "$RTIP")" || TESTED_SIG=""
}
# Trusted test run (stack.testCommand, then stack.buildCommand): the agent's test files are removed first, so a
# missing result can never leave a forged one behind; if run-tests writes no result, a FAILED record is written.
# Sets TESTS_RAN=1 (persist_evidence persists test-output.txt / test-result.json only then). 0 iff the tests passed.
# EVIDENCE HIDING (I-1). The CODE SIG excludes factory-evidence/, so content there can change after verification and
# after the high-tier review. Untrusted code run by trusted steps (the trusted tests, the deploy command, the install)
# must therefore never read it: the whole factory-evidence/ folder (every change id, every subfolder) is moved out of
# the work tree into a fresh directory under RUNNER_TEMP with mode 000 for the duration, so a path, a require() or a
# symlink into it fails. Whatever appears at factory-evidence/ meanwhile is discarded when it is put back. The CLI
# writes its own outputs into OUT_DIR (a fresh directory created right before the call, never populated from branch
# content); the trusted shell copies them into the evidence folder afterwards. Same-UID limit: code that deliberately
# chmods and searches RUNNER_TEMP, or reads the git objects in .git, can still find branch content (documented).
EV_HOLD=""
# EV_HOLD is set only once the move succeeded (or there was nothing to move), so a failed hide never makes
# unhide_evidence (or the EXIT trap) remove the live evidence folder.
hide_evidence() {
  local h
  h="$(mktemp -d "$RUNNER_TEMP/evhold.XXXXXX")" || return 1
  if [ -e factory-evidence ] || [ -L factory-evidence ]; then
    if ! mv -T -- factory-evidence "$h/fe"; then
      rmdir -- "$h" 2> /dev/null || true
      return 1
    fi
  fi
  EV_HOLD="$h"
  chmod 000 "$EV_HOLD"
}
unhide_evidence() {
  [ -n "$EV_HOLD" ] || return 0
  chmod 700 "$EV_HOLD" || return 1
  # Whatever untrusted code created at factory-evidence/ meanwhile must go; if it cannot be removed (e.g. made
  # read-only), fail closed: it must never become the evidence folder (and mv -T never nests into it).
  rm -rf -- factory-evidence 2> /dev/null || true
  if [ -e factory-evidence ] || [ -L factory-evidence ]; then
    echo "::error::could not remove the factory-evidence/ that untrusted code created while the evidence folder was hidden; failing closed"
    return 1
  fi
  if [ -e "$EV_HOLD/fe" ] || [ -L "$EV_HOLD/fe" ]; then mv -T -- "$EV_HOLD/fe" factory-evidence || return 1; fi
  rmdir -- "$EV_HOLD" || true
  EV_HOLD=""
}
# A fresh evidence root for the CLI's own outputs: <dir>/<id>/ with a meta.json written here (never branch content).
# Sets OUT_DIR.
out_dir() {
  OUT_DIR="$(mktemp -d "$RUNNER_TEMP/evout.XXXXXX")" || return 1
  mkdir -- "$OUT_DIR/$ID" || return 1
  printf '{"tier":"%s"}\n' "\${TIER:-low}" > "$OUT_DIR/$ID/meta.json"
}
# Copy the named CLI outputs (regular files only) from OUT_DIR into the evidence folder.
take_outputs() {
  local n
  for n in "$@"; do
    rm -f -- "$EV/$n"
    if [ -f "$OUT_DIR/$ID/$n" ] && [ ! -L "$OUT_DIR/$ID/$n" ]; then cp -- "$OUT_DIR/$ID/$n" "$EV/$n" || return 1; fi
  done
}
# trusted_tests baseline: the same run, recorded as baseline.json only (run-tests --baseline); TESTS_RAN is left alone.
# trusted_tests install: stack.installCommand again (C3, after an update merge), the same way, recording nothing.
trusted_tests() {
  local rc=0 outs=(test-output.txt test-result.json) flag=() phase=tests
  if [ "\${1:-}" = baseline ]; then outs=(baseline.json) flag=(--baseline) phase=baseline; elif [ "\${1:-}" = install ]; then outs=() flag=(--install) phase=deps; else TESTS_RAN=""; fi
  if [ -L factory-evidence ] || [ -L "$EV" ] || [ ! -d "$EV" ]; then
    echo "::error::the evidence folder is missing or a symlink; no trusted test run"
    return 1
  fi
  rm -f -- "\${outs[@]/#/$EV/}"
  out_dir || return 1
  if ! hide_evidence; then
    echo "::error::could not hide the evidence folder; no trusted test run"
    # Only when the move happened (EV_HOLD set) is there anything to put back; the live folder is never removed.
    unhide_evidence || exit 1
    return 1
  fi
  rf_snap
  # With the network limit on: this kind of run's list, the tree to factory-code, the self-check (net_begin stops the step
  # when any of them fails); NET_ARGS makes run-tests start the client's command as that account.
  net_begin "$phase"
  # The values removed from the test run must still be masked in what it saves: run-tests reads them from a pipe on
  # fd 3 (never argv, a file or its env). The loop runs before the unset; printf is a builtin. A plain pipeline, not
  # <(...), which would leave a second descriptor on the pipe open in the test processes.
  for _factory_n in GH_TOKEN GITHUB_TOKEN \${UNSET_FOR_TESTS:-}; do printf '%s\\0' "\${!_factory_n:-}"; done |
    ( unset GH_TOKEN GITHUB_TOKEN \${UNSET_FOR_TESTS:-}; tcli run-tests "\${flag[@]}" "\${NET_ARGS[@]}" --change "$ID" --evidence-dir "$OUT_DIR" --config "$FACTORY_CONFIG" --redact-fd 3 3<&0 < /dev/null ) || rc=1
  net_end
  tools_dirty
  rf_restore || true
  # Fatal (not a test failure): the evidence folder is not the real one, so nothing may be persisted from it.
  unhide_evidence || { echo "::error::could not put the evidence folder back"; exit 1; }
  net_report "\${STAGE:-run}" "$phase" proxy
  take_outputs "\${outs[@]}" || return 1
  if [ -n "\${flag[*]}" ]; then return "$rc"; fi
  if [ -L "$EV/test-result.json" ] || [ ! -f "$EV/test-result.json" ] || [ -L "$EV/test-output.txt" ] || [ ! -f "$EV/test-output.txt" ]; then
    rm -f -- "$EV/test-output.txt" "$EV/test-result.json"
    printf 'the trusted test run produced no result\\n' > "$EV/test-output.txt"
    printf '{"command":"run-tests","exitCode":-1,"error":"the trusted test run produced no result"}\\n' > "$EV/test-result.json"
    rc=1
  fi
  TESTS_RAN=1
  return "$rc"
}
# Fetch the remote factory/<id> tip into a fresh repo. Sets RTIP.
fetch_tip() {
  RTIP=""
  fresh_repo
  RTIP="$(own_sha)" || return 1
  [ -n "$RTIP" ] || return 1
  fgit fetch -q --no-tags "$ORIGIN_URL" "+refs/heads/factory/$ID:refs/remotes/tip" || return 1
  [ "$(fgit rev-parse refs/remotes/tip)" = "$RTIP" ] || return 1
  net_tip_ok "$RTIP" || { RTIP=""; return 1; }
}
# Work tree := the authenticated remote tip: every untracked and ignored file removed, every tracked file written
# from the fresh repo (never from the workspace object database), and the branch moved to the tip.
restore_tree() {
  local idx
  fetch_tip || return 1
  # Without an index every file is untracked, so the clean removes EVERYTHING outside .git (also files the agent
  # force-added to the index and ignored ones); the tracked files are then written from the fresh repo.
  rm -f -- "$GITDIR/index"
  tgit clean -ffdxq || return 1
  idx="$(mktemp -d "$RUNNER_TEMP/idx.XXXXXX")/index"
  GIT_INDEX_FILE="$idx" fgit read-tree "$RTIP" || return 1
  GIT_INDEX_FILE="$idx" GIT_WORK_TREE="$WORKTREE" fgit checkout-index -a -f -q || return 1
  tgit fetch -q --no-tags "$FR" "$RTIP" || return 1
  tgit update-ref "refs/remotes/origin/factory/$ID" "$RTIP" || return 1
  tgit reset -q --mixed "$RTIP" || return 1
}
# The protected paths of commit $1 (in $FR) equal BASE_SHA's. 1 when they differ or cannot be compared.
protected_as_default() {
  fgit cat-file -e "$BASE_SHA^{commit}" 2> /dev/null || fetch_base || return 1
  fgit diff --quiet "$BASE_SHA" "$1" -- "\${PROTECTED[@]}"
}
MERGE_DEFAULT="Factory stopped: the protected files (.factory, .claude, workflows, factory.yaml, CODEOWNERS, npm/git config, ...) on factory/$ID differ from the default branch, which changed them after this branch was cut. Nothing was deployed. Comment /factory update; when $DEFAULT_BRANCH changed workflow files, run gh pr update-branch \${PR:-<pull request>} instead (or merge it into factory/$ID yourself). The merged code is verified again before it can deploy."
# Deploy precondition (B): the remote tip descends from the VERIFIED tip with only evidence files changed since, its
# protected paths equal BASE_SHA's, HEAD is the remote tip, and the work tree equals the remote tip tree (every tracked file re-hashed with a fresh
# index; no untracked, non-ignored file). Sets DEPLOY_TIP.
deploy_tree_ok() {
  local idx outside links others=(--exclude-standard)
  # strict: no untracked file at all, ignored ones included (the restore step, before deps creates node_modules).
  if [ "\${1:-}" = strict ]; then others=(); fi
  DEPLOY_TIP=""
  [[ "\${FACTORY_VERIFIED_TIP:-}" =~ ^[0-9a-f]{40}$ ]] || { echo "::error::no verified tip from predeploy"; return 1; }
  [[ "\${FACTORY_VERIFIED_CODE:-}" =~ ^[0-9a-f]{64}$ ]] || { echo "::error::no verified code signature from the run job"; return 1; }
  fetch_tip || { echo "::error::cannot read the remote tip"; return 1; }
  fgit merge-base --is-ancestor "$FACTORY_VERIFIED_TIP" "$RTIP" 2> /dev/null || { echo "::error::the remote tip differs from the verified commit (not a descendant)"; return 1; }
  outside="$(fgit diff --name-only "$FACTORY_VERIFIED_TIP" "$RTIP" | { grep -v -E "^factory-evidence/$ID/[^/]+\\$" || true; })" || return 1
  if [ -n "$outside" ]; then
    echo "::error::the remote tip differs from the verified commit outside the evidence folder"
    return 1
  fi
  # The protected paths of the deployed tip must equal the default branch (BASE_SHA), whether or not an agent ran in
  # this job: a push after verification (e.g. .npmrc) is otherwise never compared with the trusted state.
  if ! protected_as_default "$RTIP"; then
    echo "::error::protected paths on the remote tip differ from the default branch"
    comment "$MERGE_DEFAULT"
    return 1
  fi
  # The run job's verified CODE SIG (a job output, never read from agent-writable files) must be the deployed tip's.
  if [ "$(code_sig "$RTIP")" != "$FACTORY_VERIFIED_CODE" ]; then
    echo "::error::the code on the remote tip is not the code the run job verified"
    return 1
  fi
  links="$(ev_links "$RTIP")"
  if [ -n "$links" ]; then
    echo "::error::the tree to deploy has symlinks into or inside factory-evidence/: $links"
    comment "Factory stopped: the tree to deploy has a symlink that resolves into factory-evidence/, or a symlink inside it ($links); code must not reach the evidence folder, so nothing was deployed. Remove it and push again (the change is then verified again)."
    return 1
  fi
  [ "$(tgit rev-parse HEAD)" = "$RTIP" ] || { echo "::error::HEAD differs from the verified commit's remote tip"; return 1; }
  idx="$(mktemp -d "$RUNNER_TEMP/idx.XXXXXX")/index"
  GIT_INDEX_FILE="$idx" fgit read-tree "$RTIP" || return 1
  GIT_INDEX_FILE="$idx" GIT_WORK_TREE="$WORKTREE" fgit update-index -q --refresh > /dev/null || true
  if ! GIT_INDEX_FILE="$idx" GIT_WORK_TREE="$WORKTREE" fgit diff-files --quiet; then
    echo "::error::the work tree differs from the verified commit (uncommitted changes)"
    return 1
  fi
  if [ -n "$(GIT_INDEX_FILE="$idx" GIT_WORK_TREE="$WORKTREE" fgit ls-files --others "\${others[@]}")" ]; then
    echo "::error::the work tree differs from the verified commit (untracked or ignored files)"
    return 1
  fi
  DEPLOY_TIP="$RTIP"
}
comment() {
  COMMENTED=1
  # To the log too: before the spec's pull request exists there is nowhere else to say why the run stopped.
  local m="\${1//[$'\\r\\n']/ }"
  m="\${m//::/ }"
  printf 'factory: %s\\n' "\${m//##\\[/ }"
  post_why "$1" || echo "::warning::could not post the comment"
}
# Git-side state the agent could abuse. Always cleaned; 1 if a forbidden file or a link was present, 2 if something could
# not be removed or made (the caller stops).
scrub_git() {
  local found=0 f links
  # Folders that were closed are opened first: a hook in a folder without write access would stay.
  find -P "\${GITDIR:?}" -type d ! -perm -u+rwx -exec chmod u+rwx -- {} \\; || return 2
  # No link anywhere in .git: git reads and writes through one (FETCH_HEAD, refs, objects).
  links="$(find -P "$GITDIR" -mindepth 1 -type l -print -delete)" || return 2
  [ -z "$links" ] || found=1
  for f in commondir gitdir config.worktree objects/info/alternates shallow info/grafts info/attributes; do
    if [ -e "\${GITDIR:?}/$f" ] || [ -L "\${GITDIR:?}/$f" ]; then
      found=1
      rm -rf "\${GITDIR:?}/\${f:?}" || return 2
    fi
  done
  # logs: git writes reflogs through a link that is there.
  rm -rf "\${GITDIR:?}/hooks" "\${GITDIR:?}/info" "\${GITDIR:?}/logs" "\${GITDIR:?}/FETCH_HEAD" || return 2
  mkdir "$GITDIR/hooks" "$GITDIR/info" || return 2
  return $found
}
# .git/config as it was at the start of this step (SNAP_CFG), written to a new file that is moved over the old one: a link
# or a second name of the file there is replaced, never written through.
config_restore() {
  local t
  t="$(mktemp "$GITDIR/config.XXXXXX")" || return 1
  printf '%s' "\${SNAP_CFG%x}" > "$t" && chmod 644 -- "$t" && mv -fT -- "$t" "$GITDIR/config" || { rm -f -- "$t"; return 1; }
}
# Stale lock files would make the local rewind fail.
rm_locks() {
  find "$GITDIR" -name '*.lock' -type f -delete
}
# Every file and symlink under the protected paths of the work tree.
list_protected_files() {
  local p
  {
    for p in "\${PROTECTED[@]}"; do
      if [ "$p" = '.yarnrc*' ]; then
        find -P . -maxdepth 1 -name '.yarnrc*' \\( -type f -o -type l \\) -print0 | sed -z 's|^\\./||'
      elif [ -e "$p" ] || [ -L "$p" ]; then
        find -P "$p" \\( -type f -o -type l \\) -print0
      fi
    done
  } | tr '\\0' '\\n'
}
# The work tree's protected files equal BASE_LS: same set of paths, and each file hashed directly with
# hash-object (no object database read), mode and symlink-ness included. Needs $FR (any fresh repo).
worktree_clean() {
  local want have meta mode type blob path h
  want="$(printf '%s\\n' "$BASE_LS" | awk -F'\\t' 'NF{print $2}' | LC_ALL=C sort)"
  have="$(list_protected_files | LC_ALL=C sort)"
  [ "$want" = "$have" ] || return 1
  while IFS=$'\\t' read -r meta path; do
    [ -n "$meta" ] || continue
    read -r mode type blob <<< "$meta"
    case "$mode" in
      120000)
        [ -L "$path" ] || return 1
        h="$(printf '%s' "$(readlink -- "$path")" | fgit hash-object --stdin)"
        ;;
      100644 | 100755)
        if [ -L "$path" ] || [ ! -f "$path" ]; then return 1; fi
        h="$(fgit hash-object --no-filters -- "$path")"
        if [ "$mode" = 100755 ]; then [ -x "$path" ] || return 1; else [ ! -x "$path" ] || return 1; fi
        ;;
      *) return 1 ;;
    esac
    [ "$h" = "$blob" ] || return 1
  done <<< "$BASE_LS"
}
no_replace_refs() {
  [ -z "$(tgit for-each-ref refs/replace)" ]
}
# find -P never follows symlinks; only real dirs and files are touched, and a symlinked top-level path is skipped.
chmod_protected() {
  local mode="$1" p rc=0
  # Locks EVERY protected path (files too): the same PROTECTED array the identity check uses. Any failing chmod or
  # find makes the whole call fail (rc accumulator): the caller fails closed instead of running with a partial lock.
  for p in "\${PROTECTED[@]}"; do
    if [ "$p" = '.yarnrc*' ]; then
      find -P . -maxdepth 1 -name '.yarnrc*' -type f -exec chmod "$mode" {} + || rc=1
    elif [ -e "$p" ] && [ ! -L "$p" ]; then
      find -P "$p" -type d -exec chmod "$mode" {} + || rc=1
      find -P "$p" -type f -exec chmod "$mode" {} + || rc=1
    fi
  done
  return "$rc"
}
# After the run: kill every process of the agent's session; none may survive into the trusted steps.
kill_session() {
  local sid="$1" n
  for n in 1 2 3; do
    pkill -KILL -s "$sid" 2> /dev/null || true
    sleep 0.2
    if ! pgrep -s "$sid" > /dev/null 2>&1; then return 0; fi
  done
  echo "::error::processes of the agent session survived"
  return 1
}
# Remote heads and tags (sorted, peeled tag lines dropped), read through the hardened env.
remote_refs() {
  fgit ls-remote --heads --tags "$ORIGIN_URL" | grep -v '\\^{}$' | LC_ALL=C sort
}
ref_sha() {
  printf '%s\\n' "$1" | awk -F'\\t' -v r="$2" '$2==r{print $1}'
}
# The tip of factory/$ID on the remote, nothing when there is no such branch; 1 when the remote could not be read.
own_sha() {
  local refs
  refs="$(remote_refs)" || return 1
  ref_sha "$refs" "refs/heads/factory/$ID"
}
guard_before() {
  local rc=0
  scrub_git || rc=$?
  if [ "$rc" -eq 2 ]; then comment "Factory stopped: could not clean .git. The agent was not run."; return 1; fi
  rm_locks
  # Code of the change may have run since the step began (trusted tests): the agent's git must not read what it left in
  # .git/config (core.fsmonitor and the like run programs). guard_after compares with the same snapshot.
  if [ -L "$GITDIR/config" ] || [ "$(cat "$GITDIR/config" 2> /dev/null; echo x)" != "$SNAP_CFG" ]; then
    echo "::warning::.git/config differs from what it was when this step began; it was put back"
    if ! config_restore; then comment "Factory stopped: could not put .git/config back. The agent was not run."; return 1; fi
  fi
  if ! no_replace_refs; then
    tgit for-each-ref --format='%(refname)' refs/replace | while read -r r; do tgit update-ref -d "$r"; done
    comment "Factory stopped: unexpected replace refs were found and removed. The agent was not run."
    return 1
  fi
  fresh_repo
  if ! worktree_clean; then
    comment "Factory stopped: protected files differ from the default branch. The agent was not run. If the default branch ($DEFAULT_BRANCH) changed them after factory/$ID was cut, comment /factory update; when it changed workflow files, run gh pr update-branch \${PR:-<pull request>} instead (or merge the default branch into factory/$ID)."
    return 1
  fi
  REFS_BEFORE="$(remote_refs)" || return 1
  PRE_REMOTE_TIP="$(ref_sha "$REFS_BEFORE" "refs/heads/factory/$ID")"
  PRE_HEAD="$(tgit rev-parse HEAD)" || return 1
  # Set before locking: a partial lock is undone by the EXIT trap (and by this failure path) as well.
  LOCKED=1
  if ! chmod_protected a-w; then
    chmod_protected u+w || true
    LOCKED=""
    comment "Factory stopped: could not lock the protected paths read-only. The agent was not run."
    return 1
  fi
}
# Make a commit (or tag) object available in the fresh repo: by SHA, else by fetching the ref's history.
fetch_obj() {
  if fgit cat-file -e "$1^{object}" 2> /dev/null; then return 0; fi
  fgit fetch -q --no-tags --depth=1 "$ORIGIN_URL" "$1" 2> /dev/null && return 0
  fgit fetch -q --no-tags "$ORIGIN_URL" "$1" 2> /dev/null && return 0
  fgit fetch -q --no-tags "$ORIGIN_URL" "+$2:refs/chk/x" 2> /dev/null && fgit cat-file -e "$1^{object}" 2> /dev/null
}
sig_hash() {
  printf '%s' "$1" | sha1sum | cut -d' ' -f1
}
# Hashes of the protected-path signatures of BASE_SHA and of the last 200 commits reachable from the default branch
# tip: content that merely matches an earlier (or current) state of the default branch is benign.
build_history() {
  local c
  HIST_HASHES=" $(sig_hash "$BASE_LS") "
  if fgit fetch -q --no-tags --depth=200 "$ORIGIN_URL" "+refs/heads/$DEFAULT_BRANCH:refs/remotes/def"; then
    while read -r c; do
      [ -n "$c" ] || continue
      HIST_HASHES="$HIST_HASHES$(sig_hash "$(prot_sig "$c")") "
    done < <(fgit log --format=%H -200 refs/remotes/def)
  else
    REMOTE_UNREADABLE=1
  fi
  HIST_READY=1
}
in_history() {
  [ "$HIST_READY" -eq 1 ] || build_history
  case "$HIST_HASHES" in *" $(sig_hash "$1") "*) return 0 ;; esac
  return 1
}
# REPORT-ONLY for every ref except the run's own factory/<id> branch: this workflow never deletes or rewrites any
# other ref. A changed ref (new or moved, default branch skipped, removed refs not examined) whose protected paths
# equal BASE_SHA's, its own pre-run tip's, or any recent default-branch state is benign; otherwise it is named in
# REF_REPORT. A failing ls-remote or fetch sets REMOTE_UNREADABLE (fail closed). The own branch tip must equal
# BASE_SHA on protected paths (OWN_BAD). Compared in the fresh repo. Needs $FR.
remote_check() {
  local after tip sha ref old newsig name
  OWN_BAD=0
  REF_REPORT=""
  REMOTE_UNREADABLE=0
  HIST_READY=0
  after="$(remote_refs)" || { REMOTE_UNREADABLE=1; return 1; }
  while IFS=$'\\t' read -r sha ref; do
    [ -n "$ref" ] || continue
    [ "$ref" = "refs/heads/factory/$ID" ] && continue
    [ "$ref" = "refs/heads/$DEFAULT_BRANCH" ] && continue
    old="$(ref_sha "$REFS_BEFORE" "$ref")"
    [ "$old" = "$sha" ] && continue
    if ! fetch_obj "$sha" "$ref"; then REMOTE_UNREADABLE=1; continue; fi
    newsig="$(prot_sig "$sha")"
    if [ -n "$old" ]; then
      if ! fetch_obj "$old" "$ref"; then REMOTE_UNREADABLE=1; continue; fi
      [ "$newsig" = "$(prot_sig "$old")" ] && continue
    fi
    if in_history "$newsig"; then continue; fi
    name="\${ref//[^A-Za-z0-9._\\/-]/?}"
    REF_REPORT="$REF_REPORT $name"
  done <<< "$after"
  tip="$(ref_sha "$after" "refs/heads/factory/$ID")"
  if [ -n "$tip" ]; then
    fetch_base || OWN_BAD=1
    if fgit fetch -q --no-tags "$ORIGIN_URL" "+refs/heads/factory/$ID:refs/remotes/tip"; then
      fgit diff --quiet "$BASE_SHA" refs/remotes/tip -- "\${PROTECTED[@]}" || OWN_BAD=1
      # The own branch only moves forward: a rewrite could drop trusted evidence commits (spec/plan timestamps).
      if [ -n "$PRE_REMOTE_TIP" ] && ! fgit merge-base --is-ancestor "$PRE_REMOTE_TIP" refs/remotes/tip 2> /dev/null; then OWN_BAD=1; fi
    else
      OWN_BAD=1
    fi
  elif [ -n "$PRE_REMOTE_TIP" ]; then
    OWN_BAD=1
  fi
  [ -z "$REF_REPORT" ] && [ "$OWN_BAD" -eq 0 ] && [ "$REMOTE_UNREADABLE" -eq 0 ]
}
# Rewind: the local checkout best-effort (the job fails anyway), the REMOTE from a fresh authenticated repo:
# a branch that did not exist before the run is deleted, an existing one is reset to its pre-run tip.
rewind() {
  local fail=0 now
  REWIND_DROPPED=""
  # A locally run change: no agent ran in this step, so every commit on the branch is a person's push. Never rewound.
  if [ -n "\${LOCAL_MODE:-}" ]; then
    echo "::error::refusing to rewind factory/$ID: its commits are a person's push (factory:local)"
    return 1
  fi
  rm_locks
  tgit symbolic-ref HEAD "refs/heads/factory/$ID" || true
  tgit reset --hard "$PRE_HEAD" || true
  tgit clean -fd -- "\${PROTECTED[@]}" || true
  fresh_repo
  now="$(own_sha)" || fail=1
  if [ -z "$PRE_REMOTE_TIP" ]; then
    if [ -n "$now" ]; then
      fgit fetch -q --no-tags "$ORIGIN_URL" "+refs/heads/factory/$ID:refs/remotes/tip" || true
      REWIND_DROPPED="$(dropped_since "$BASE_SHA")"
      fgit push -q --force-with-lease="refs/heads/factory/$ID:$now" "$ORIGIN_URL" --delete "refs/heads/factory/$ID" || fail=1
    fi
  elif [ "$now" != "$PRE_REMOTE_TIP" ]; then
    fgit fetch -q --no-tags "$ORIGIN_URL" "+refs/heads/factory/$ID:refs/remotes/tip" || true
    if ! fgit cat-file -e "$PRE_REMOTE_TIP^{commit}" 2> /dev/null; then
      fgit fetch -q --no-tags "$ORIGIN_URL" "$PRE_REMOTE_TIP" 2> /dev/null \\
        || fgit -c uploadpack.allowAnySHA1InWant=true fetch -q --no-tags "$GITDIR" "$PRE_REMOTE_TIP" 2> /dev/null || fail=1
    fi
    if ! fgit cat-file -e "$PRE_REMOTE_TIP^{commit}" 2> /dev/null; then fail=1; fi
    REWIND_DROPPED="$(dropped_since "$PRE_REMOTE_TIP")"
    fgit push -q --force-with-lease="refs/heads/factory/$ID:$now" "$ORIGIN_URL" "$PRE_REMOTE_TIP:refs/heads/factory/$ID" || fail=1
  fi
  now="$(own_sha)" || fail=1
  [ "$now" = "$PRE_REMOTE_TIP" ] || fail=1
  if [ -n "$REWIND_DROPPED" ]; then echo "::warning::rewind dropped commits (restore by hand if they were human work): $REWIND_DROPPED"; fi
  # A failed rewind (e.g. a lease rejected by a concurrent push) never forces; approvals are revoked instead (fail closed).
  if [ "$fail" -ne 0 ]; then revoke_approvals; fi
  return $fail
}
# SHAs (at most 20) on the fetched remote tip that are not reachable from $1: what a rewind drops.
dropped_since() {
  { fgit rev-list --max-count=20 refs/remotes/tip --not "$1" 2> /dev/null || true; } | tr '\n' ' ' | sed 's/ *$//'
}
# Fail closed on approval freshness: remove every approval label so a human must review and approve again.
# Sets REVOKE_TEXT to what actually happened; 1 when a label could not be removed.
revoke_approvals() {
  local l labels failed=""
  if [ -z "\${PR:-}" ]; then
    REVOKE_TEXT="there is no pull request, so no approval label exists"
    return 0
  fi
  for l in factory:spec-approved factory:plan-approved factory:deploy-approved; do
    gh pr edit "$PR" --remove-label "$l" > /dev/null 2>&1 && continue
    # With deploy.approval: environment the repository need not have factory:deploy-approved, and removing an unknown
    # label is an error (seen: acceptance/phase1-results.md 0.xxi). Nothing is left to remove when the pull request's labels can be
    # read and do not include it; a label it carries, or an unreadable list, is a failed removal.
    if [ "$l" = factory:deploy-approved ] && labels="$(gh pr view "$PR" --json labels --jq '.labels[].name')" && ! grep -qxF "$l" <<< "$labels"; then
      continue
    fi
    echo "::warning::could not remove the label $l"
    failed="$failed $l"
  done
  if [ -n "$failed" ]; then
    REVOKE_TEXT="the approval labels could NOT be removed ($failed ); the revocation marker in this comment makes every earlier approval stale instead"
    return 1
  fi
  REVOKE_TEXT="the approval labels were removed, and the revocation marker in this comment makes every earlier approval stale"
}
# The DURABLE fail-closed record: a workflow comment carrying the revocation marker. facts --pr treats every approval
# older than the newest such comment (by github-actions[bot]) as stale, whatever happened to the labels.
REVOKE_MARK='<!-- factory:revoke-approvals -->'
# Before the pull request exists post_why puts it on the ticket issue: the reason is seen, but approvals live on the
# pull request, so only a pull request comment is the durable revocation.
revoke_comment() {
  if [ -n "\${PR:-}\${ISSUE:-}" ] && post_why "$REVOKE_MARK
Factory stopped: $1. Approvals: \${REVOKE_TEXT:-not revoked}. Review the branch and approve again." > /dev/null; then
    COMMENTED=1
    [ -z "\${PR:-}" ] || return 0
  fi
  echo "::error::NO durable approval revocation could be recorded (\${REVOKE_TEXT:-not revoked}); treat every existing approval of change $ID as void"
}
# After the run (agent already finished): unlock, restore git-side state, re-check; on violation rewind and fail.
guard_after() {
  local viol=0 soft=0
  export GH_CONFIG_DIR="$(mktemp -d "$RUNNER_TEMP/gh.XXXXXX")"
  if chmod_protected u+w; then LOCKED=""; else viol=1; fi
  rm_locks
  scrub_git || viol=1
  # A link counts as a change; the file is replaced, never written through.
  if [ -L "$GITDIR/config" ] || [ ! -f "$GITDIR/config" ] || [ "$(cat "$GITDIR/config"; echo x)" != "$SNAP_CFG" ]; then viol=1; fi
  # What net_agent_end already found and put back.
  [ -z "\${AGENT_GIT_BAD:-}" ] || viol=1
  AGENT_GIT_BAD=""
  config_restore || viol=1
  if ! no_replace_refs; then
    viol=1
    tgit for-each-ref --format='%(refname)' refs/replace | while read -r r; do tgit update-ref -d "$r"; done
  fi
  [ "$(tgit symbolic-ref -q HEAD || true)" = "refs/heads/factory/$ID" ] || viol=1
  fresh_repo
  fetch_base || viol=1
  worktree_clean || viol=1
  remote_check || true
  [ "$OWN_BAD" -eq 0 ] || viol=1
  if [ "$REMOTE_UNREADABLE" -ne 0 ]; then
    soft=1
    echo "::error::could not read the remote refs after the run"
    comment "Factory stopped: could not read the remote refs after the run; failing closed."
  fi
  if [ -n "$REF_REPORT" ]; then
    soft=1
    echo "::error::protected paths changed on other remote refs:$REF_REPORT"
    comment "Factory stopped: refs$REF_REPORT changed protected paths during this run; this may be concurrent human activity or the agent; no ref outside factory/<id> was modified by this workflow."
  fi
  if [ "$viol" -eq 0 ]; then
    return $soft
  fi
  echo "::error::protected files or git state were modified during the run; rewinding"
  REWIND_PENDING=""
  if rewind; then
    comment "Factory stopped: the agent modified protected files or git state (.factory, .claude, workflows, factory.yaml, CODEOWNERS, npm/git config or .git). The changes were rewound. Dropped commits: \${REWIND_DROPPED:-none}."
  else
    echo "::error::REWIND FAILED"
    revoke_comment "the agent modified protected files or git state and the automatic rewind FAILED (nothing was forced). Treat the branch as untrusted and review it manually"
  fi
  return 1
}
# A failure after an agent run and before its evidence was persisted: rewind the own branch to its pre-run tip
# (deleted when the run created it), so nothing the agent pushed survives without a trusted persist commit.
rewind_unpersisted() {
  [ -n "$REWIND_PENDING" ] || return 0
  REWIND_PENDING=""
  echo "::error::$1; rewinding factory/$ID to its pre-run state"
  if rewind; then
    comment "Factory stopped: $1. The branch was rewound to its state before this run. Dropped commits: \${REWIND_DROPPED:-none} (restore by hand any that were human work)."
  else
    echo "::error::REWIND FAILED"
    revoke_comment "$1, and the automatic rewind FAILED (nothing was forced). Treat the branch as untrusted and review it manually"
  fi
}
# Persist lost a lease race against a concurrent push (possibly a human's): never force over it. Fail closed on
# approval freshness instead: revoke the approvals and name the commits that are on the branch since the run began.
concurrent_push_stop() {
  local list
  REWIND_PENDING=""
  revoke_approvals || true
  fresh_repo
  list=""
  if fgit fetch -q --no-tags "$ORIGIN_URL" "+refs/heads/factory/$ID:refs/remotes/tip" 2> /dev/null; then
    list="$(dropped_since "\${PRE_REMOTE_TIP:-$BASE_SHA}")"
  fi
  echo "::error::a concurrent push to factory/$ID raced every evidence persist attempt; nothing was forced"
  revoke_comment "a concurrent push to factory/$ID raced every evidence persist attempt of stage $1, so nothing was forced over it and the branch was NOT rewound (commits since this run began: \${list:-unknown})"
}
# The run's invariant: the remote branch is either unchanged since before the run, or its tip is the trusted commit
# persist_evidence created in this run (which names every evidence change since the pre-run tip).
remote_settled() {
  local now
  fresh_repo
  now="$(own_sha)" || return 1
  [ "$now" = "$PRE_REMOTE_TIP" ] && return 0
  [ -n "$PERSIST_CREATED" ] && [ "$now" = "$PERSIST_CREATED" ]
}
# Trusted next-stage for the current facts. Sets STAGE.
compute_stage() {
  if [ -n "$PR" ]; then
    STAGE="$(tcli next-stage --tier "$TIER" --facts "$FACTS" --pr "$PR" --repo "$GITHUB_REPOSITORY" --config "$FACTORY_CONFIG")"
  else
    STAGE="$(tcli next-stage --tier "$TIER" --facts "$FACTS" --approvals '[]' --config "$FACTORY_CONFIG")"
  fi
}
${NET_FUNCTIONS}net_resume
`;

/** Where the config step puts .factory/prelude.sh, and the file the installer writes. */
export const PRELUDE_PATH = '.factory/prelude.sh';
/** sha256 of PRELUDE_CORE as the loader reads it (command substitution drops the trailing newlines). */
export const PRELUDE_SHA256 = createHash('sha256').update(PRELUDE_CORE.replace(/\n+$/, '')).digest('hex');
/**
 * Stands in for PRELUDE_CORE in the rendered workflow (the workflow file has a size limit). The copy is read ONCE into
 * shell memory, its sha256 checked against the one rendered here, and only that text is run: a copy changed or swapped
 * by anyone (the agent can write RUNNER_TEMP) is never run, and a missing or older one stops the step.
 */
export const PRELUDE_LOADER = `FX_PRELUDE="$(cat -- "$RUNNER_TEMP/factory-prelude.sh" 2> /dev/null)" || FX_PRELUDE=""
if [ "$(printf '%s' "$FX_PRELUDE" | sha256sum | cut -d' ' -f1)" != "${PRELUDE_SHA256}" ]; then
  echo "::error::${PRELUDE_PATH} on the default branch is missing or is not the one this workflow was rendered with; run the factory install again and commit all its files (on a pull request: gh pr update-branch)"
  exit 1
fi
eval "$FX_PRELUDE"
unset FX_PRELUDE
`;

/**
 * In front of a project command in a shell step: what the install step installed (RESOLVE_TOOLS). For that process
 * only; with the variables unset (an older config step) the step's own PATH applies.
 */
const STACK_ENV = 'env PATH="${FACTORY_STACK_PATH:-$PATH}"';

/**
 * `agent`: the script runs an agent (the run job's loop, the deploy job's harness step), so it gets run_harness and the
 * functions only it uses; the deploy job's other steps run none and leave them out (the workflow size limit).
 */
function prelude(command: string, head = '', projectCommands: string[] = [], format = false, ai: AiReviewRender | null = null, loop = false, agent = false, envNames: readonly string[] = [], ci = false, net = false): string {
  // For the agent's prompt only. Single-quoted into a variable, so a quote or backslash in a command stays text.
  const commands = shellQuote(projectCommandsText(projectCommands));
  const rv = ai !== null && loop ? ai : null;
  // Network limits with an app under review: its own account and copy, the report at the end.
  const appNet = net && rv !== null && (rv.e2eStart || rv.e2eCommand);
  const costTier = tierArg(rv);
  // harnessCommand: the program's name, then its arguments.
  const [program = ''] = command.split(' ');
  const programArgs = command.slice(program.length);
  return `set -euo pipefail
PROJECT_COMMANDS=${commands}
${head}FORMAT_NOTE=${shellQuote((format ? FORMAT_NOTE : '') + envNote(envNames))}
FX_AI=${ai === null ? '""' : '1'}
${net ? 'FX_NET=1\n' : ''}${trustedRecords(ai !== null, net)}${TRUSTED_TOOLS}${PRELUDE_CORE}${format ? trustedFormat(net) : ''}${agent ? `# The agent program comes from the trusted PATH, never the stack PATH (a package install can plant one there); a node
# script is started with the trusted node, not with the first node of the stack PATH.
agent_program() {
  local p l=""
  p="$(command -v "$1")" || { echo "::error::$1 was not found on the trusted PATH"; return 1; }
  AGENT=("$p")
  IFS= read -r -n 128 l < "$p" 2> /dev/null || true
  case "$l" in '#!'*node*) tool_ok NODE; AGENT=("$FACTORY_NODE" "$p") ;; esac
}
# factory-work/ is the agent's place inside the repository: the ticket copy and its drafts. Git ignores it, and it
# exists only while the agent runs, so tests and deploy never see it.
work_close() {
  # Unlock real directories only (find does not follow links), each before it is read.
  if [ -d factory-work ] && [ ! -L factory-work ]; then find factory-work -type d -exec chmod u+rwx {} \\; 2> /dev/null || true; fi
  rm -rf -- factory-work
}
work_open() {
  if [ -n "$(tgit ls-tree --name-only HEAD -- factory-work)" ]; then
    comment "Factory stopped: factory-work/ is tracked by git. It is reserved for a run's temporary files; remove it from factory/$ID (and from $DEFAULT_BRANCH). The agent was not run."
    return 1
  fi
  # Item 5: a part of a feature gets the feature's context (the ticket step wrote it, under its UNTRUSTED header).
  if ! { work_close && mkdir factory-work && printf '*\\n' > factory-work/.gitignore && cp -- "$FACTORY_TICKET" factory-work/ticket.md \\
    && { [ ! -f "$RUNNER_TEMP/feature.md" ] || cp -- "$RUNNER_TEMP/feature.md" factory-work/feature.md; }; }; then
    comment "Factory stopped: could not prepare factory-work/. The agent was not run."
    return 1
  fi
  # What this change touches, for the checkpoint reviewer: without it, files already on $DEFAULT_BRANCH were taken
  # for part of the change. Three dots: what the default branch gained since the branch was cut is not listed.
  if ! tgit diff --name-only --no-renames "$BASE_SHA...HEAD" -- . ':(exclude)factory-evidence' > factory-work/changed-files.txt; then
    comment "Factory stopped: could not list the files this change touches. The agent was not run."
    return 1
  fi
}
${RECORD_FUNCTIONS}${rv === null ? '' : reviewFunctions(rv, appNet, net)}${KEEP_UNPUSHED}run_harness() {
  local stage="$1" skill="$2" result rc=0 bad=0 viol=0 pid pok attempt why built raced
  FIX_LOST=""
  result="$RUNS/run-$ITER-$stage.json"
  LAST_RESULT="$result"
  if [ -n "\${LOCAL_MODE:-}" ]; then
    echo "::error::no agent runs for a locally run change"
    return 1
  fi
${command.includes(MODEL_ARGS) ? READ_MODEL : ''}  # Verify runs for code that is not verified yet: an earlier pre-deploy record was about other code (checkpoint drop).
  if [ "$stage" = verify ] && [ -e "$EV/checkpoints.json" ] && ! tcli checkpoint drop --change "$ID" --id pre-deploy --config "$FACTORY_CONFIG" > /dev/null; then
    comment "Factory stopped: $EV/checkpoints.json on factory/$ID cannot be read as a list of checkpoints (it was changed by hand or by the agent). The agent was not run. Restore the file from an earlier commit of the branch, or delete it, and comment /factory."
    return 1
  fi
  agent_program ${program} || return 1
  guard_before || return 1
  records_save || return 1
  work_open || return 1
  # A person's command (items 4 and 6): its input, under its UNTRUSTED header, where the prompt's note names it.
  if [ -n "\${CMD_IN:-}" ]; then
    { [ ! -f "$CMD_IN/feedback.md" ] || cp -- "$CMD_IN/feedback.md" factory-work/; } && { [ ! -f "$CMD_IN/human-findings.json" ] || { mkdir -p factory-work/review && cp -- "$CMD_IN/human-findings.json" factory-work/review/; }; }${ci ? ' && { [ ! -f "$CMD_IN/ci-results.md" ] || cp -- "$CMD_IN/ci-results.md" factory-work/; }' : ''} || return 1
  fi
  export FACTORY_STAGE="$stage"
  FACTORY_PROMPT="${SHELL_PROMPT}"
${net ? '  net_prompt\n' : ''}${rv === null ? '' : `  if [ "$stage" = ai-review ] || [ "$stage" = ai-fix ]; then
    RD="$RUNS/review-$ITER"
    rm -rf -- "$RD"
    mkdir -p -- "$RD"
${net ? '    chmod 700 -- "$RD" || return 1\n' : ''}${rv.secondLook === true ? '    SL_FROZEN=""\n    SL_OUT=""\n    SL_RESULT=""\n' : ''}  fi
  if [ "$stage" = ai-review ]; then review_open || return 1; fi
  # What an ai-fix run starts from: the pushed code and the trusted replies record (review_fix_noop).
  if [ "$stage" = ai-fix ]; then
    FIX_CODE="$TIP_CODE"
    FIX_REPLIES="$(cat -- "$EV/ai-review-replies.json" 2> /dev/null || true)"
  fi
`}  # Own session (setsid) under a timeout, so everything it started can be killed afterwards.
${net ? '  net_agent_begin "$stage" || return 1\n' : ''}  rf_snap
  # From the launch until the evidence is persisted, any failure rewinds the own branch to its pre-run tip.
  REWIND_PENDING=1
${rv !== null && (rv.e2eStart || rv.e2eCommand) ? '  if [ "$stage" = ai-review ]; then review_e2e; fi\n' : ''}${rv === null ? '' : '  if [ "$stage" = ai-review ]; then review_prompt || viol=1; fi\n'}  set +e
${rv === null ? `  ${net ? '"\${AGENT_CMD[@]}" setsid -w' : 'setsid'} timeout -k 30 "$HARNESS_TIMEOUT" ${STACK_ENV} "\${AGENT[@]}"${programArgs} > "$result" &
` : `  # The reviewer's command line comes from the trusted CLI (harness-args), never from the builder's allowance.
  if [ "$stage" = ai-review ]; then
    # No GitHub token and no git credential helper reach the reviewer: it never talks to GitHub.
    setsid timeout -k 30 "$HARNESS_TIMEOUT" env -u GH_TOKEN -u GITHUB_TOKEN GIT_CONFIG_GLOBAL=/dev/null${net ? ' "\${REVIEW_ENV[@]}"' : ''} "\${REVIEW_CMD[@]}" > "$result" &
  else
    ${net ? '"\${AGENT_CMD[@]}" setsid -w' : 'setsid'} timeout -k 30 "$HARNESS_TIMEOUT" ${STACK_ENV} "\${AGENT[@]}"${programArgs} > "$result" &
  fi
`}  pid=$!
  wait "$pid"
  rc=$?
  set -e
${net ? '  net_agent_end "$stage" || viol=1\n' : ''}  kill_session "$pid" || viol=1
${rv === null || rv.secondLook !== true ? '' : `  tools_dirty\n  rf_restore || true\n  if [ "$stage" = ai-review ] && [ "$rc" -eq 0 ] && [ "$viol" -eq 0 ] && node -e '${outputCheck()}' "$result" 2> /dev/null; then second_look || viol=1; fi\n`}${rv === null ? '' : '  if [ "$stage" = ai-review ] || [ "$stage" = ai-fix ]; then review_take "$stage" || viol=1; fi\n'}  work_close || viol=1
  tools_dirty
  # The agent's writes to GITHUB_ENV / GITHUB_PATH / GITHUB_OUTPUT never reach a later step.
  rf_restore || true
  guard_after || viol=1
  # A failed re-read leaves no trusted CLI: nothing below runs it, and the run is rewound.
  extract_trusted || viol=1
  records_restore || viol=1
${net ? '  net_agent_report "$stage"\n' : ''}${rv === null ? '' : '  if [ "$stage" = ai-review ] && [ "$viol" -eq 0 ]; then review_check || viol=1; fi\n'}${appNet ? '  if [ "$stage" = ai-review ] && [ "$viol" -eq 0 ]; then net_review_report; fi\n' : ''}  if [ "$rc" -ne 0 ]; then bad=1; fi
  # Claude: one JSON object. Copilot: JSONL (undocumented schema). Bad: no JSON object at all, or an error marker.
  if ! node -e '${outputCheck()}' "$result" 2> /dev/null; then bad=1; fi
  if [ "$bad" -ne 0 ]; then
    echo "::error::the $stage agent run failed (exit status $rc); what it reported follows"
    node -e '${reportSay(600)}${REPORT_ERROR}' "$result" 2> /dev/null || echo "agent: no readable output"
  fi
  if [ -n "$TDIR" ] && ! tcli cost record --change "$ID" --from "$result" --config "$FACTORY_CONFIG" --stage "$stage"${costTier}; then
    if [ "$bad" -eq 0 ] && [ "$viol" -eq 0 ]; then
      echo "::error::cost record failed after a successful run"
      bad=1
    else
      echo "::warning::cost record refused the failed run (its message says whether the cost was recorded); the failure stands"
    fi
  fi
${rv === null || rv.secondLook !== true ? '' : '  if [ -n "$SL_RESULT" ] && [ -n "$TDIR" ]; then tcli cost record --change "$ID" --from "$SL_RESULT" --config "$FACTORY_CONFIG" --stage second-look' + costTier + ' || echo "::warning::the cost of the second look could not be recorded"; fi\n'}  if [ "$viol" -ne 0 ]; then
    rewind_unpersisted "the agent run could not be contained"
    return 1
  fi
  if [ "$stage" = ai-fix ]; then keep_unpushed "$bad"; fi
${rv === null ? '' : `  # The reviewer's findings (or the builder's replies) become trusted records before the persist below.
  if [ "$stage" = ai-review ] && [ "$bad" -eq 0 ] && [ -z "$REVIEW_TAMPER" ]; then review_evidence || bad=1; fi
  REVIEW_SUM=""
  if [ "$stage" = ai-review ] && [ "$bad" -eq 0 ]; then review_record || bad=1; fi
  # The record as review record wrote it: it must be the same when it is persisted (nothing may rewrite it in between).
  if [ "$stage" = ai-review ] && [ "$bad" -eq 0 ]; then REVIEW_SUM="$( { sha256sum < "$EV/ai-review.json"; } 2> /dev/null || echo missing)"; fi
  # A person's /factory fix (HUMAN_FIX) has no replies and is no AI fix: the review records stay as they are (M5).
  if [ "$stage" = ai-fix ] && [ -z "\${HUMAN_FIX:-}" ]; then review_replies; fi
  if [ "$stage" = ai-fix ] && [ -z "\${HUMAN_FIX:-}" ] && [ "$bad" -eq 0 ]; then review_fix_noop "$FIX_CODE" "$FIX_REPLIES" || bad=1; fi
`}  # The AUTHORITATIVE test-output.txt / test-result.json: after EVERY build or verify run, whatever the agent's exit
  # status, the trusted CLI runs the configured test (and build) command with a minimal environment. Only a result of
  # this run is ever persisted (TESTS_RAN). A failing test is recorded, not fatal. A failed or empty build gets none.
  TESTS_RAN=""
  TESTED_SIG=""
  TESTS_FAILED=""
  SYNC_FAILED=""
${format ? `  # Set only by this run's own format step (a skipped step must not inherit an earlier run's commit).
  FMT_COMMITTED=""
` : ''}  if [ "$stage" = build ] || [ "$stage" = verify ]; then
    if ! sync_to_pushed; then
      SYNC_FAILED=1
      echo "::warning::the work tree could not be brought to the pushed code"
    elif [ -n "$DISCARDED" ]; then
      comment "Factory: before the trusted tests of stage $stage the work tree was brought to the code pushed to factory/$ID. These uncommitted, unpushed or untracked files were discarded (push them if they were meant to be part of the change): $DISCARDED"
    fi
    # A saved test result is what marks a change as built: a build run that failed, or left no code on the branch,
    # gets none, so the next run builds again instead of verifying nothing.
    built=1
    if [ "$stage" = build ] && { [ "$bad" -ne 0 ] || ! branch_has_code; }; then built=""; fi
${format ? `    if [ -z "$SYNC_FAILED" ] && [ -n "$built" ]; then trusted_format; fi
` : ''}    if [ "$stage" = verify ]; then tested_code; fi
    if [ "$stage" = verify ] && [ -n "\${DEPS_STALE:-}" ]; then
      TESTED_SIG=""
      echo "::warning::$DEFAULT_BRANCH was merged in this job and the dependencies could not be installed again; no verification is recorded"
    fi
${format ? `    # Owner's ruling: formatting committed after the verify run reviewed the code is not verified by that run.
    if [ "$stage" = verify ] && [ -n "$FMT_COMMITTED" ]; then
      TESTED_SIG=""
      echo "format: a format commit was made after the verify run reviewed the code; no verification is recorded for this run"
      [ -n "$FMT_AGAIN" ] || FMT_AGAIN=1
    fi
` : ''}
${format ? `    # The formatter could have rewritten the trusted copy. No new one: tcli runs nothing and the test run fails.
    extract_trusted || :
` : ''}    if [ -z "$built" ]; then
      echo "::warning::the build run failed or left no code on factory/$ID; it is not counted as built"
    elif ! trusted_tests; then
      TESTED_SIG=""
      TESTS_FAILED=1
      echo "::warning::tests failed or produced no result; recorded in test-result.json"
    fi
  fi
  # A branch created by this run is compared with BASE_SHA, so everything the agent pushed is named in the trailer.
  # A lease lost to a concurrent push is retried ON TOP of the new tip (never forcing): the trusted commit then names
  # every evidence change since the pre-run tip, the other push's included, so approvals go stale whatever happens
  # to the labels. Only when every attempt loses does the run stop with a durable revocation (concurrent_push_stop).
${rv === null ? '' : `  if [ -n "$REVIEW_SUM" ] && [ "$( { sha256sum < "$EV/ai-review.json"; } 2> /dev/null || echo missing)" != "$REVIEW_SUM" ]; then
    echo "::error::ai-review.json changed after review record wrote it; it is not persisted"
    rewind_unpersisted "the review record changed after it was recorded"
    return 1
  fi
`}  pok=0
  raced=""
  PERSIST_SENT=-
  for attempt in 1 2 3; do
    if persist_evidence "$stage" "\${PRE_REMOTE_TIP:-$BASE_SHA}"; then
      pok=1
      break
    fi
    if [ -n "$PERSIST_LEASE_FAIL" ]; then
      raced=1
      echo "::warning::a concurrent push raced the evidence persist (attempt $attempt); retrying on top of the new tip"
    elif [ -n "\${PERSIST_NET_FAIL:-}" ]; then
      echo "::warning::the evidence could not be pushed and the branch is unchanged (attempt $attempt of 3)"
    else
      break
    fi
  done
  PERSIST_SENT=""
  if [ "$pok" -eq 1 ] && [ -n "$raced" ]; then
    comment "Factory: a concurrent push to factory/$ID raced the evidence persist of stage $stage; the evidence was persisted on top of it (nothing was forced), so any spec or plan change in that range makes the matching approval stale."
  fi
  if [ "$pok" -eq 0 ]; then
    echo "::error::could not persist the evidence"
    if [ -n "$PERSIST_LEASE_FAIL" ]; then
      concurrent_push_stop "$stage"
    elif [ -n "\${PERSIST_HANDLED:-}" ]; then
      rewind_unpersisted "a commit pushed during the run carries a Factory-Command-Handled or Factory-Ticket-Sig line, which only the factory's own commits may carry"
    else
      rewind_unpersisted "could not persist the evidence of stage $stage"
    fi
    return 1
  fi
  # Cleared ONLY when the remote is provably covered; otherwise rewind (no list of failure paths to keep in sync).
  if ! remote_settled; then
    rewind_unpersisted "the remote branch is not covered by a trusted evidence commit after stage $stage"
    return 1
  fi
  REWIND_PENDING=""
  # A verify run whose verification could not be recorded says why (the next iteration repeats verify).
  FORGED_WHY="a commit pushed during the run carries a Factory-Verified-Code line, which only the factory's own evidence commits may carry (or the commits pushed during the run could not be read); it was not trusted and the code is verified again by a later run"
  if [ "$stage" != verify ] && [ -n "\${PERSIST_FORGED:-}" ]; then
    comment "Factory: the verification record of stage $stage was cleared: $FORGED_WHY."
  fi
  if [ "$stage" = verify ] && [ "\${PERSIST_VCODE:-none}" = none ]; then
    ${format ? `if [ -n "$FMT_COMMITTED" ]; then why="the factory's format step committed formatting changes after the verify run reviewed the code, so that review does not cover them; verify runs again on the formatted code"
    el` : ''}if [ -n "\${DEPS_STALE:-}" ]; then why="$DEFAULT_BRANCH was merged in this job and stack.installCommand failed afterwards, so the tests ran on the dependencies of the earlier code"
    elif [ -n "\${PERSIST_FORGED:-}" ]; then why="$FORGED_WHY"
    elif [ -n "\${LINKS_BAD:-}" ]; then why="the tree has a symlink that resolves into factory-evidence/, or a symlink inside it ($LINKS_BAD); remove it (code must not reach the evidence folder) and push again"
    elif [ -n "$TESTS_FAILED" ]; then why="the trusted tests failed (see factory-evidence/$ID/test-output.txt)"
    elif [ -n "$SYNC_FAILED" ] || [ -z "$TESTED_SIG" ]; then why="the work tree could not be brought to, or compared with, the code pushed to factory/$ID"
    else why="code was pushed during the verify run, so the tested code is no longer the code on factory/$ID; comment /factory to verify the new code"; fi
    comment "Factory: the verification of stage verify was not recorded: $why."
  fi
  if [ "$bad" -ne 0 ]; then
    comment "Factory run failed at stage $stage (iteration $ITER). See $GITHUB_SERVER_URL/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID"
    return 1
  fi
}
` : ''}`;
}

/**
 * A local ai-review or ai-fix run (LOCAL_COMMIT, run by a member with `factory run`; aiReview on). Its outputs are read
 * from that commit (regular files of at most 5 MiB), never from the work tree, and copied out of the evidence folder
 * (review record refuses inputs inside it). ai-review: the findings (review-findings.json, the app-start finding merged
 * in by `factory run`) and the e2e counts (review-e2e.json; 0/0 when absent) are recorded by the trusted CLI for the
 * tip's CODE SIG, validated there again (green is computed, never taken from the file), persisted, and the round is
 * posted. ai-fix: the builder's replies (review-replies-input.json) go to `review replies`; the input is consumed (removed
 * from the branch by the persist). The member never posts.
 */
const localReviewFunctions = (ai: AiReviewRender): string => `LOCAL_TAKEN=""
# The builder's replies of a member's local ai-fix (review-replies-input.json on the remote tip, whichever local commit
# carries it: a fix that also changed code goes to verify next, not back to ai-review) go to review replies before the
# facts are computed (from a copy under RUNNER_TEMP, never the evidence folder), and the input leaves the branch through
# the persist, so it is consumed once. A missing, oversized or non-regular file is only removed. Moves the remote tip:
# evidence_times is read again.
local_replies() {
  local meta mode type blob d tip
  meta="$(fgit ls-tree refs/remotes/tip -- "$EV/review-replies-input.json" 2> /dev/null || true)"
  [ -n "$meta" ] || return 0
  tip="$(fgit rev-parse refs/remotes/tip)" || return 1
  d="$RUNS/replies-$ITER"
  rm -rf -- "$d"
  mkdir -p -- "$d"
  read -r mode type blob <<< "\${meta%%$'\t'*}"
  if [ "$type" = blob ] && [ "$mode" = 100644 ] && [ "$(fgit cat-file -s "$blob")" -le 5242880 ]; then
    fgit cat-file blob "$blob" > "$d/replies.json" || return 1
    tcli review replies --change "$ID" --from "$d/replies.json" --config "$FACTORY_CONFIG" || echo "::warning::the builder's replies could not be recorded"
  else
    echo "::warning::review-replies-input.json on factory/$ID is not a regular file of at most 5 MiB; it is removed"
  fi
  rm -f -- "$EV/review-replies-input.json"
  TESTS_RAN=""
  local_persist ai-fix "$tip" || return 1
  evidence_times
}
# $1 of LOCAL_COMMIT's evidence folder into $2; 1 when it is missing, not a regular file or larger than 5 MiB.
local_blob() {
  local meta mode type blob
  meta="$(fgit ls-tree "$LOCAL_COMMIT" -- "$EV/$1")" || return 1
  [ -n "$meta" ] || return 1
  read -r mode type blob <<< "\${meta%%$'\t'*}"
  if [ "$type" != blob ] || [ "$mode" != 100644 ]; then return 1; fi
  [ "$(fgit cat-file -s "$blob")" -le 5242880 ] || return 1
  fgit cat-file blob "$blob" > "$2"
}
local_review() {
  local stage="$1" rc=0 before
  RD="$RUNS/review-$ITER"
  rm -rf -- "$RD"
  mkdir -p -- "$RD"
  if [ "$stage" = ai-fix ]; then
    before="$(cat -- "$EV/ai-review-replies.json" 2> /dev/null || true)"
    if local_blob review-replies-input.json "$RD/replies.json"; then review_replies; fi
    rm -f -- "$EV/review-replies-input.json" "$EV/review-fix-empty.json"
    # The stage is ai-fix only while the tip's code is the reviewed code: a local fix that recorded no replies did nothing.
    review_fix_noop "$TIP_CODE" "$before" || return 1
    local_persist ai-fix "$RTIP"
    return
  fi
  # Code pushed since the local review: that review does not cover it.
  if [ "$(code_sig "$RTIP" || true)" != "$TIP_CODE" ]; then
    local_ready ai-review
    return 2
  fi
  if ! local_blob review-findings.json "$RD/findings.json"; then
    comment "Factory stopped: the local ai-review run carries no factory-evidence/$ID/review-findings.json (a regular file of at most 5 MiB). Run the stage locally again: node .factory/factory.mjs run $ID"
    return 1
  fi
  local_blob review-e2e.json "$RD/e2e.json" || rm -f -- "$RD/e2e.json"
  local_blob review-e2e-log.jsonl "$RD/review-log.jsonl" || : > "$RD/review-log.jsonl"
  review_diff || rc=$?
  if [ "$rc" -ne 0 ]; then
    comment "Factory stopped: the diff of factory/$ID against $DEFAULT_BRANCH could not be computed, so the local AI review was not recorded."
    return 1
  fi
  REVIEW_TAMPER=""
${ai.secondLook === true ? '  SL_OUT="$RD/findings.json"\n' : ''}  if ! review_record local; then
    comment "Factory stopped: the findings of the local ai-review run could not be recorded (see the workflow logs). Run the stage locally again: node .factory/factory.mjs run $ID"
    return 1
  fi
  local_persist ai-review "$RTIP" || return 1
  ai_post
}
`;

/**
 * LOCAL MODE of the run job's loop: a change labelled factory:local (FACTORY_LOCAL=1), or a factory with no CI agent.
 * The step holds no model credential and starts no agent. For each agent stage the member ran with `factory run`, CI does
 * the trusted part exactly as after a CI run (sync_to_pushed, trusted_tests, persist_evidence, the verified-code record);
 * a stage not run yet gets one comment per branch tip naming the local command. Every commit on the branch is a person's
 * push, so nothing is ever rewound: a failed check comments and fails. With the AI reviewer on (ai), a local ai-review
 * run's findings are recorded by the trusted CLI and posted, and a local ai-fix run's replies recorded (localReview).
 */
const localFunctions = (format: boolean, ai: AiReviewRender | null): string => `LOCAL_MARK='<!-- factory:local-ready -->'
# The stage waits for a member's local run: say so once per branch tip (and stage), on the pull request, else the issue.
local_ready() {
  local tip n text jq
  tip="$(fgit rev-parse -q --verify 'refs/remotes/tip^{commit}' 2> /dev/null || true)"
  [[ "$tip" =~ ^[0-9a-f]{40}$ ]] || tip="$BASE_SHA"
  text="Stage $1 is ready for a local run: node .factory/factory.mjs run $ID"
  jq="[.comments[].body | select(contains(\\"$LOCAL_MARK\\") and contains(\\"$text\\") and contains(\\"$tip\\"))] | length"
  if [ -n "$PR" ]; then
    n="$(gh pr view "$PR" --json comments --jq "$jq" || echo 0)"
    if [ "\${n:-0}" = "0" ]; then
      comment "$LOCAL_MARK
$text
Branch tip: $tip."
    fi
  else
    printf 'factory: %s\\n' "$text"
    if [ -n "$ISSUE" ]; then
      n="$(gh issue view "$ISSUE" --json comments --jq "$jq" || echo 0)"
      if [ "\${n:-0}" = "0" ]; then
        COMMENTED=1
        gh issue comment "$ISSUE" --body "$LOCAL_MARK
$text
Branch tip: $tip." > /dev/null || echo "::warning::could not post the issue comment"
      fi
    fi
  fi
}
# The protected paths on the remote tip (refs/remotes/tip, when the branch exists) must equal BASE_SHA's. A person's push
# is never rewound: the files are named and the run stops.
local_protected_ok() {
  local list
  fgit rev-parse -q --verify 'refs/remotes/tip^{commit}' > /dev/null 2>&1 || return 0
  if protected_as_default refs/remotes/tip; then return 0; fi
  list="$({ fgit diff --name-only "$BASE_SHA" refs/remotes/tip -- "\${PROTECTED[@]}" 2> /dev/null || true; } | awk 'NR <= 20' | tr '\\n' ' ')"
  list="\${list//[^A-Za-z0-9._\/ -]/?}"
  list="\${list% }"
  echo "::error::protected paths on factory/$ID differ from the default branch: \${list:-unreadable}"
  comment "Factory stopped: the protected files on factory/$ID (\${list:-unreadable}) differ from the default branch ($DEFAULT_BRANCH). Nothing was run, and the branch was not changed (a person's push is never rewound). Revert them on factory/$ID, or, if $DEFAULT_BRANCH changed them after the branch was cut, merge $DEFAULT_BRANCH into factory/$ID; then push again."
  return 1
}
# LOCAL_COMMIT := the newest evidence commit on refs/remotes/tip (subject "factory: evidence for ...", topological order;
# the ticket's records, "(ticket...)", are skipped: they are no stage and must not hide a member's run, N2)
# when it is a local run's commit of stage $1: subject exactly "factory: evidence for <id> ($1)", a Factory-Local-Run line
# and no Factory-Verified-Code line (only the workflow's own persist commits carry one). Empty otherwise.
local_pushed() {
  local c b
  LOCAL_COMMIT=""
  base_full || true
  c="$({ fgit log --topo-order --format='%H %s' refs/remotes/tip --not "$BASE_SHA" 2> /dev/null || true; } | awk -v t="factory: evidence for $ID (ticket" '{ s = $0; sub(/^[0-9a-f]+ /, "", s); if (index(s, "factory: evidence for ") == 1 && index(s, t) != 1) { print $1; exit } }')"
  [[ "$c" =~ ^[0-9a-f]{40}$ ]] || return 0
  [ "$(fgit log -1 --format=%s "$c" 2> /dev/null || true)" = "factory: evidence for $ID ($1)" ] || return 0
  b="$(fgit log -1 --format=%B "$c" 2> /dev/null || true)"
  grep -q '^Factory-Local-Run: ' <<< "$b" || return 0
  if grep -q '^Factory-Verified-Code' <<< "$b"; then return 0; fi
  LOCAL_COMMIT="$c"
}
# persist_evidence with the run loop's lease retries; never rewinds. $2: the tip the trusted tests ran on.
local_persist() {
  local stage="$1" ref="$2" attempt pok=0 raced=""
  PERSIST_SENT=-
  for attempt in 1 2 3; do
    if persist_evidence "$stage" "$ref"; then
      pok=1
      break
    fi
    if [ -n "$PERSIST_LEASE_FAIL" ]; then
      raced=1
      echo "::warning::a concurrent push raced the evidence persist (attempt $attempt); retrying on top of the new tip"
    elif [ -n "\${PERSIST_NET_FAIL:-}" ]; then
      echo "::warning::the evidence could not be pushed and the branch is unchanged (attempt $attempt of 3)"
    else
      break
    fi
  done
  PERSIST_SENT=""
  if [ "$pok" -eq 1 ] && [ -n "$raced" ]; then
    comment "Factory: a concurrent push to factory/$ID raced the evidence persist of stage $stage; the evidence was persisted on top of it (nothing was forced), so any spec or plan change in that range makes the matching approval stale."
  fi
  if [ "$pok" -eq 0 ]; then
    echo "::error::could not persist the evidence"
    if [ -n "$PERSIST_LEASE_FAIL" ]; then
      concurrent_push_stop "$stage"
    else
      comment "Factory stopped: the trusted results of the local $stage run could not be persisted (see the workflow logs). Nothing was rewound. Comment /factory to try again."
    fi
    return 1
  fi
}
${ai === null ? '' : localReviewFunctions(ai)}# One agent stage of a local change. 0: CI checked the member's pushed run of it (the loop goes on); 2: the stage waits
# for a local run (commented); 1: a check failed (commented).
local_stage() {
  local stage="$1" why
  local_protected_ok || return 1
  LOCAL_COMMIT=""
  if [ "$stage" = build ] || [ "$stage" = verify ]; then local_pushed "$stage"; fi
  # A local verify counts only for the code it reviewed: the tip's code must be that commit's.
  if [ "$stage" = verify ] && [ -n "$LOCAL_COMMIT" ]; then
    LOCAL_SIG="$(code_sig "$LOCAL_COMMIT" || true)"
    if [ -z "$TIP_CODE" ] || [ "$LOCAL_SIG" != "$TIP_CODE" ]; then LOCAL_COMMIT=""; fi
  fi
${ai === null ? '' : `  # A local AI review counts only for the code it reviewed, as a verify. A local run is taken once per job: a fix that
  # recorded nothing would otherwise be taken again on every iteration.
  if [ "$stage" = ai-review ] || [ "$stage" = ai-fix ]; then
    local_pushed "$stage"
    if [ "$stage" = ai-review ] && [ -n "$LOCAL_COMMIT" ] && { [ -z "$TIP_CODE" ] || [ "$(code_sig "$LOCAL_COMMIT" || true)" != "$TIP_CODE" ]; }; then LOCAL_COMMIT=""; fi
    if [ -n "$LOCAL_COMMIT" ] && [ "$LOCAL_COMMIT" = "$LOCAL_TAKEN" ]; then LOCAL_COMMIT=""; fi
    # A commit made by the workflow bot (a CI agent run, e.g. before the change was switched to local mode) is never a
    # member's local run.
    if [ -n "$LOCAL_COMMIT" ] && grep -q 'github-actions\\[bot\\]' <<< "$(fgit log -1 --format='%an%n%ae%n%cn%n%ce' "$LOCAL_COMMIT" 2> /dev/null || echo 'github-actions[bot]')"; then
      echo "::warning::$LOCAL_COMMIT was made by the workflow bot, not by a member's local run; it is not taken"
      LOCAL_COMMIT=""
    fi
  fi
`}  if [ -z "$LOCAL_COMMIT" ]; then
    # Item 9: CI measures the baseline before the member's first build, and persists it.
    if [ "$stage" = build ] && [ "$BASELINE_ON" = true ] && [ ! -e "$EV/baseline.json" ]; then
      baseline || return 1
      local_persist baseline "\${RTIP:-$BASE_SHA}" || return 1
    fi
    local_ready "$stage"
    return 2
  fi
  echo "the local $stage run $LOCAL_COMMIT is checked (trusted tests and evidence)"
  TESTS_RAN=""
  TESTED_SIG=""
  TESTS_FAILED=""
  SYNC_FAILED=""
${format ? `  FMT_COMMITTED=""
` : ''}  if ! sync_to_pushed; then
    comment "Factory stopped: the work tree could not be brought to the code pushed to factory/$ID, so the local $stage run was not tested. Comment /factory to try again."
    return 1
  fi
  if [ -n "$DISCARDED" ]; then
    comment "Factory: before the trusted tests of stage $stage the work tree was brought to the code pushed to factory/$ID. These uncommitted, unpushed or untracked files were discarded (push them if they were meant to be part of the change): $DISCARDED"
  fi
${ai === null ? '' : `  if [ "$stage" = ai-review ] || [ "$stage" = ai-fix ]; then
    LOCAL_TAKEN="$LOCAL_COMMIT"
    local_review "$stage"
    return
  fi
`}  # Code pushed since the local verify reviewed it: that review does not cover it.
  if [ "$stage" = verify ] && [ "$(code_sig "$RTIP" || true)" != "$LOCAL_SIG" ]; then
    local_ready verify
    return 2
  fi
  if [ "$stage" = build ] && ! branch_has_code; then
    comment "Factory stopped: the local build run left no code on factory/$ID; it is not counted as built. Run the stage locally again: node .factory/factory.mjs run $ID"
    return 1
  fi
${format ? `  trusted_format
` : ''}  if [ "$stage" = verify ]; then tested_code; fi
${format ? `  if [ "$stage" = verify ] && [ -n "$FMT_COMMITTED" ]; then TESTED_SIG=""; fi
` : ''}
${format ? `  # As in run_harness: a new copy after the formatter.
  extract_trusted || :
` : ''}  if ! trusted_tests; then
    TESTED_SIG=""
    TESTS_FAILED=1
    echo "::warning::tests failed or produced no result; recorded in test-result.json"
  fi
  local_persist "$stage" "$RTIP" || return 1
${format ? `  # Owner's ruling: formatting committed after the local verify reviewed the code is not covered by that review.
  if [ "$stage" = verify ] && [ -n "$FMT_COMMITTED" ]; then
    comment "Factory: the factory's format step committed formatting changes to the code the local verify run reviewed, so that review does not cover them and no verification was recorded. Run the stage locally again: node .factory/factory.mjs run $ID"
    return 2
  fi
` : ''}  if [ "$stage" != verify ] && [ -n "\${PERSIST_FORGED:-}" ]; then
    comment "Factory: the verification record of stage $stage was cleared: a commit pushed while CI checked the local run carries a Factory-Verified-Code line (or that range could not be read)."
  fi
  if [ "$stage" = verify ] && [ "\${PERSIST_VCODE:-none}" = none ]; then
    if [ -n "\${PERSIST_FORGED:-}" ]; then why="a commit pushed while CI checked it carries a Factory-Verified-Code line, which only the factory's own evidence commits may carry (or that range could not be read)"
    elif [ -n "\${LINKS_BAD:-}" ]; then why="the tree has a symlink that resolves into factory-evidence/, or a symlink inside it ($LINKS_BAD); remove it (code must not reach the evidence folder)"
    elif [ -n "$TESTS_FAILED" ]; then why="the trusted tests failed (see factory-evidence/$ID/test-output.txt)"
    else why="the code on factory/$ID changed while CI checked it, or the work tree could not be compared with it"; fi
    comment "Factory stopped: the verification of the local verify run was not recorded: $why. Run the stage locally again: node .factory/factory.mjs run $ID"
    return 1
  fi
  if [ -n "$TESTS_FAILED" ]; then
    comment "Factory stopped: the trusted tests failed on the code of the local $stage run (see factory-evidence/$ID/test-output.txt). Fix it and run the stage locally again: node .factory/factory.mjs run $ID"
    return 1
  fi
}
# The spec.md, plan.md and ticket.md blob ids CI last stamped: the newest record comment on the pull request whose author
# is github-actions[bot] (no one else posts as it). Prints "<spec> <plan> <ticket>", none for each when there is no record
# (a record written before ticket.md was stamped says unset: its ticket blob is not compared, b4).
stamped_ids() {
  local json
  json="$(gh api "repos/$GITHUB_REPOSITORY/issues/$PR/comments" --paginate --slurp)" || return 1
  printf '%s' "$json" | node -e 'let p;try{p=JSON.parse(require("fs").readFileSync(0,"utf8"))}catch{process.exit(1)}let s="none none none";for(const c of [p].flat(2)){const m=c&&c.user&&c.user.login==="github-actions[bot]"&&typeof c.body==="string"&&/<!-- factory:stamped spec=([0-9a-f]{40}|none) plan=([0-9a-f]{40}|none)(?: ticket=([0-9a-f]{40}|none))? -->/.exec(c.body);if(m)s=m[1]+" "+m[2]+" "+(m[3]||"unset")}process.stdout.write(s)'
}
# A CI agent comments with the job token, as github-actions[bot] too, so a record counts only when a factory commit on
# the branch (committer factory-bot, no Factory-Local-Run) holds exactly its spec and plan blobs: the commit the stamp
# pushed before posting it. A record the agent made up names blobs no such commit holds, and is ignored.
stamp_backed() {
  local c
  for c in $(fgit log --format=%H --committer='^factory-bot <factory-bot@users\\.noreply\\.github\\.com>' --invert-grep --grep='^Factory-Local-Run:' refs/remotes/tip 2> /dev/null); do
    # Only the stamp and evidence commits (never a format commit, which holds whatever the tip had).
    case "$(fgit log -1 --format=%s "$c" 2> /dev/null || true)" in "factory: stamp for $ID" | "factory: evidence for $ID ("*) ;; *) continue ;; esac
    [ "$(fgit rev-parse -q --verify "$c:$EV/spec.md" 2> /dev/null || echo none) $(fgit rev-parse -q --verify "$c:$EV/plan.md" 2> /dev/null || echo none) $(if [ "$3" = unset ]; then echo unset; else fgit rev-parse -q --verify "$c:$EV/ticket.md" 2> /dev/null || echo none; fi)" != "$1 $2 $3" ] || return 0
  done
  return 1
}
# Before facts, one trusted empty commit when needed, made and pushed like persist_evidence's (factory-bot, the real
# date, a lease on the tip it read; the workspace is moved to it):
# STAMP (by content, never by push range: GitHub cancels a pending run when a later push arrives): spec.md / plan.md / ticket.md
# whose blob on the tip differs from the one CI last stamped (stamped_ids) is named in Factory-Evidence-Changed, so
# path_time takes CI's date; the new ids are then recorded in a comment. Needs the pull request (approvals live there).
# FORGED: when the newest Factory-Verified-Code line equals the tip's CODE SIG but its commit is not a CI persist commit
# (committer factory-bot, subject "factory: evidence for <id> (", no Factory-Local-Run), the commit records
# Factory-Verified-Code: none, so the code is verified again. A person can still mimic a persist commit (documented).
local_records() {
  local rec="none none none" rs rp rt bs bp bt tip names msg c commit attempt
  if [ -n "$PR" ]; then rec="$(stamped_ids)" || return 1; fi
  read -r rs rp rt <<< "$rec"
  for attempt in 1 2 3; do
    fresh_repo
    tip="$(own_sha)" || return 1
    [ -n "$tip" ] || return 0
    fgit fetch -q --no-tags "$ORIGIN_URL" "+refs/heads/factory/$ID:refs/remotes/tip" || return 1
    [ "$(fgit rev-parse refs/remotes/tip)" = "$tip" ] || return 1
    base_full || return 1
    if [ "$rs $rp $rt" != "none none none" ] && [ "$rs $rp $rt" != "none none unset" ] && ! stamp_backed "$rs" "$rp" "$rt"; then
      echo "::warning::a stamp record names blobs no factory commit on factory/$ID holds; it is ignored"
      rs=none rp=none rt=none
    fi
    bs="$(fgit rev-parse -q --verify "refs/remotes/tip:$EV/spec.md" 2> /dev/null || echo none)"
    bp="$(fgit rev-parse -q --verify "refs/remotes/tip:$EV/plan.md" 2> /dev/null || echo none)"
    bt="$(fgit rev-parse -q --verify "refs/remotes/tip:$EV/ticket.md" 2> /dev/null || echo none)"
    names=""
    if [ -n "$PR" ]; then
      [ "$bs" = "$rs" ] || names="$names spec.md"
      [ "$bp" = "$rp" ] || names="$names plan.md"
      # n6: a ticket record a member's commit wrote takes its time from this stamp, never from the member's clock (one
      # CI's persist wrote already has CI's date: stamping it again would make an approval given since then stale).
      c="$(fgit log -1 --format=%H refs/remotes/tip -- "$EV/ticket.md" 2> /dev/null || true)"
      if [ "$bt" != "$rt" ] && [ -n "$c" ] && { [ "$(fgit log -1 --format='%cn %ce' "$c")" != "factory-bot factory-bot@users.noreply.github.com" ] || grep -q '^Factory-Local-Run:' <<< "$(fgit log -1 --format=%B "$c")"; }; then names="$names ticket.md"; fi
    fi
    msg=""
    if [ -n "$names" ]; then msg=$'\n'"Factory-Evidence-Changed:$names"; fi
    c="$(fgit log --topo-order -1 --format=%H --grep='^Factory-Verified-Code: ' refs/remotes/tip --not "$BASE_SHA" 2> /dev/null || true)"
    if [ -n "$c" ] && [ "$(verified_trailer refs/remotes/tip)" = "$(code_sig refs/remotes/tip || true)" ]; then
      if [ "$(fgit log -1 --format='%cn %ce' "$c")" != "factory-bot factory-bot@users.noreply.github.com" ] || [[ "$(fgit log -1 --format=%s "$c")" != "factory: evidence for $ID ("* ]] || grep -q '^Factory-Local-Run:' <<< "$(fgit log -1 --format=%B "$c")"; then
        echo "::warning::a Factory-Verified-Code line on $c was not written by the factory; it is cleared"
        msg="$msg"$'\n'"Factory-Verified-Code: none"
      fi
    fi
    [ -n "$msg" ] || return 0
    commit="$(printf 'factory: stamp for %s\\n%s\\n' "$ID" "$msg" | GIT_AUTHOR_NAME=factory-bot GIT_AUTHOR_EMAIL=factory-bot@users.noreply.github.com \\
      GIT_COMMITTER_NAME=factory-bot GIT_COMMITTER_EMAIL=factory-bot@users.noreply.github.com fgit commit-tree "$tip^{tree}" -p "$tip")" || return 1
    if fgit push -q --force-with-lease="refs/heads/factory/$ID:$tip" "$ORIGIN_URL" "$commit:refs/heads/factory/$ID"; then
      tgit fetch -q --no-tags "$FR" "$commit" || return 1
      tgit update-ref "refs/remotes/origin/factory/$ID" "$commit" || return 1
      tgit reset -q --mixed "$commit" || return 1
      if [ -n "$names" ]; then comment "<!-- factory:stamped spec=$bs plan=$bp ticket=$bt -->
Factory: stamped$names with the date of this run; an approval given before it is stale."; fi
      return 0
    fi
    [ "$(own_sha || printf '%s' "$tip")" != "$tip" ] || return 1
    echo "::warning::a concurrent push raced the stamp (attempt $attempt); retrying on top of the new tip"
  done
  return 1
}
`;

/**
 * First thing a harness step's body does, in both jobs that run an agent: the sign-in rendered into the step must be
 * the one the default branch's factory.yaml configures now (see signInFingerprint).
 */
const SIGN_IN_CHECK = `if ! tcli sign-in-check --config "$FACTORY_CONFIG" --fingerprint="\${FACTORY_SIGN_IN:-}"; then
  comment "Factory stopped: the agent was not run. agents (or harness) in factory.yaml on the default branch changed since the workflow was installed: re-run the factory install and commit the workflow."
  exit 1
fi
`;

/**
 * Step `harness` of the run job: ONE step, a bounded loop (at most 6 iterations).
 *
 * Each iteration: refresh the trusted CLI, find the PR, re-derive the effective tier (effective_tier: the first
 * iteration of a new change runs `evidence init` with it), read the trusted spec/plan timestamps from the remote
 * branch, compute facts and ask next-stage, then map the stage to a skill. After a run the workflow persists the
 * evidence (persist_evidence) and, after an intake run with no PR yet, opens the PR itself. await-review requests the
 * configured reviewers and posts one comment; await-deploy-approval (deploy.approval: label) posts one comment per
 * verified code; the other await-* stages and done end the loop; deploy sets the job
 * output stage=deploy. A stage that repeats back to back made no progress and fails the job.
 */
/**
 * How the run loop treats agent stages. agent: it runs the agent (and refuses a change labelled factory:local). local: it
 * never runs an agent (no CI agent configured). either: local mode when resolve set FACTORY_LOCAL=1, else agent; the
 * workflow then gives the step an empty credential for a local change (see workflow.ts) and the step refuses to go on
 * when one arrives anyway.
 */
export type LoopMode = 'agent' | 'local' | 'either';

function loopModeHead(mode: LoopMode, credential: string | null): string {
  if (mode === 'local') return 'LOCAL_MODE=1\n';
  if (mode === 'agent') {
    return `LOCAL_MODE=""
if [ "\${FACTORY_LOCAL:-0}" = 1 ]; then
  echo "::error::factory/$ID is run locally (label factory:local): the agent step must not run"
  exit 1
fi
`;
  }
  return `LOCAL_MODE=""
if [ "\${FACTORY_LOCAL:-0}" = 1 ]; then LOCAL_MODE=1; fi
${credential === null ? '' : `if [ -n "$LOCAL_MODE" ] && [ -n "\${${credential}:-}" ]; then
  echo "::error::the agent credential reached the step of a locally run change; refusing"
  exit 1
fi
`}`;
}

/**
 * The run loop's AI review functions (aiReview on). ai_answers (start of every iteration): `review answers` records the
 * decision answers and the /dismiss commands on the pull request, persists them when new, and posts when a dismissal
 * changed the review record. ai_post: `review post` of the latest round on the
 * remote tip, for the tip's CODE SIG. ai_wait (await-decision, await-ai-review-help): posts (which reads decision
 * answers), posts the paused comment once per CODE SIG, and when new answers were recorded persists them and computes
 * the stage again (AI_AGAIN). ai_round_open: when the loop ran out of iterations or time while the review round is open (the next stage
 * is ai-review or ai-fix, or the verify of a fix), sets the job outputs the restart job reads.
 */
const aiLoopFunctions = (jiraStart: boolean): string => `AI_RAN=""
AI_AGAIN=""
OUT_OF_TIME=""
AT_CAP=""
AI_REVIEWED=""
# Seconds of this step after which no new review-loop run starts (the run job allows 90 minutes; a run and its tests
# can take 40).
AI_TIME_BUDGET=1800
remote_tip() {
  fresh_repo
  own_sha
}
# The decision answers and builder replies as recorded now (a review round done since they changed is progress).
ai_answers_sig() {
  cat -- "$EV/ai-review-decisions.json" "$EV/ai-review-replies.json" 2> /dev/null || true
}
# The records a post writes: the decision answers it read and what it posted (ai-review-posted.json).
ai_post_sig() {
  cat -- "$EV/ai-review-decisions.json" "$EV/ai-review-posted.json" 2> /dev/null || true
}
# Persists the evidence when ai_post_sig is no longer $1 (the job may end at a wait right after a post).
ai_persist_posts() {
  local tip
  [ "$(ai_post_sig)" != "$1" ] || return 0
  TESTS_RAN=""
  tip="$(remote_tip)" || return 1
  [[ "$tip" =~ ^[0-9a-f]{40}$ ]] || { echo "::error::cannot read the remote tip of factory/$ID"; return 1; }
  persist_evidence await-decision "$tip" || return 1
  evidence_times
}
ai_post() {
  local head before rc=0
  [ -n "$PR" ] || { echo "::error::no pull request to post the AI review on"; return 1; }
  head="$(remote_tip)" || return 1
  [[ "$head" =~ ^[0-9a-f]{40}$ ]] || { echo "::error::cannot read the remote tip of factory/$ID"; return 1; }
  before="$(ai_post_sig)"
  tcli review post --change "$ID" --pr "$PR" --repo "$GITHUB_REPOSITORY" --head "$head" --code "$TIP_CODE" --config "$FACTORY_CONFIG" || rc=$?
  # What it posted (recorded post by post) and the answers it read are persisted at once, also when it failed half way.
  ai_persist_posts "$before" || return 1
  return "$rc"
}
# Decision answers and /dismiss commands given since the last post are read and recorded (review answers) and persisted
# before the facts of every iteration, so the stage and the reviewer see them. Moves the remote tip: evidence_times is read again.
ai_answers() {
  local before after rec tip
  [ -f "$EV/ai-review.json" ] || return 0
  before="$(cat -- "$EV/ai-review-decisions.json" 2> /dev/null || true)"
  rec="$( { sha256sum < "$EV/ai-review.json"; } 2> /dev/null || true)"
  tcli review answers --change "$ID" --pr "$PR" --repo "$GITHUB_REPOSITORY" --config "$FACTORY_CONFIG" || return 1
  after="$(cat -- "$EV/ai-review-decisions.json" 2> /dev/null || true)"
  if [ "$before" = "$after" ] && [ "$rec" = "$( { sha256sum < "$EV/ai-review.json"; } 2> /dev/null || true)" ]; then return 0; fi
  TESTS_RAN=""
  tip="$(remote_tip)" || return 1
  [[ "$tip" =~ ^[0-9a-f]{40}$ ]] || { echo "::error::cannot read the remote tip of factory/$ID"; return 1; }
  persist_evidence await-decision "$tip" || return 1
  evidence_times
  # A /dismiss changed the review record: its note, the resolved thread and the approved comment go on the pull request
  # now, whatever stage comes next.
  if [ "$rec" != "$( { sha256sum < "$EV/ai-review.json"; } 2> /dev/null || true)" ]; then ai_post || return 1; fi
}
ai_wait() {
  local before after posts rc=0
  AI_AGAIN=""
  before="$(cat -- "$EV/ai-review-decisions.json" 2> /dev/null || true)"
  # Posts, and persists what it posted and the answers it read.
  ai_post || return 1
  if [ "$STAGE" = await-ai-review-help ]; then
    posts="$(ai_post_sig)"
    tcli review paused --change "$ID" --pr "$PR" --repo "$GITHUB_REPOSITORY" --code "$TIP_CODE" \${REQUESTERS:+--mention "$REQUESTERS"} --config "$FACTORY_CONFIG" || rc=$?
    ai_persist_posts "$posts" || return 1
    [ "$rc" -eq 0 ] || return 1
  fi
  after="$(cat -- "$EV/ai-review-decisions.json" 2> /dev/null || true)"
  [ "$before" != "$after" ] || return 0
  AI_AGAIN=1
}
# STAGE must be the NEXT stage (computed at top level after the loop, so a failure fails the job).
ai_round_open() {
  local r="" n="$ITER"
  if [ -n "$OUT_OF_TIME" ] || [ -n "$AT_CAP" ]; then n=$((ITER - 1)); fi
  case "$STAGE" in
    ai-review | ai-fix) r="$STAGE" ;;
    verify) if [ -n "$AI_RAN" ]; then r=ai-fix; fi ;;
  esac
  [ -n "$r" ] || return 1
  {
    echo "ai_stage=$r"
    echo "iterations=$n"
    echo "change=$ID"
    if [ -n "$OUT_OF_TIME" ]; then echo "out_of_time=yes"; else echo "out_of_time=no"; fi
  } >> "$GITHUB_OUTPUT"
}
# A run started by a decision answer (/decide, or a reply in a review thread; FACTORY_ANSWER_RUN from the workflow).
ANSWER_RUN=""
if [ "\${FACTORY_ANSWER_RUN:-}" = true ]; then ANSWER_RUN=1; fi
# A run started by a /dismiss comment (FACTORY_DISMISS_RUN from the workflow).
DISMISS_RUN=""
if [ "\${FACTORY_DISMISS_RUN:-}" = true ]; then DISMISS_RUN=1; fi
# A dispatched run (the restart job's, or a person's) of a change with no open pull request has nothing to review or
# post on (merged or closed meanwhile): it stops here.
if [ "\${GITHUB_EVENT_NAME:-}" = workflow_dispatch ] && [ -z "$PR" ]${jiraStart ? ' && [ -z "${FACTORY_JIRA_START:-}" ]' : ''}; then
  echo "::notice::factory/$ID has no open pull request; the dispatched run stops"
  exit 0
fi
# A run started by the restart job (workflow_dispatch) is counted in ai-review.json.
if [ "\${GITHUB_EVENT_NAME:-}" = workflow_dispatch ]${jiraStart ? ' && [ -z "${FACTORY_JIRA_START:-}" ]' : ''}; then
  tcli review restart --change "$ID" --count --config "$FACTORY_CONFIG" || echo "::warning::the restart could not be counted"
fi
`;

export function runHarnessScript(command: string, head = '', credential: string | null = null, projectCommands: string[] = [], mode: LoopMode = 'agent', format = false, ai: AiReviewRender | null = null, envNames: readonly string[] = [], ci = false, net = false, jiraId = false): string {
  if (credential !== null && !ENV_NAME.test(credential)) throw new Error(`invalid credential env name ${JSON.stringify(credential)}`);
  if (mode === 'local' && credential !== null) throw new Error('the local-mode loop holds no credential');
  return `${prelude(command, head, projectCommands, format, ai, true, true, envNames, ci, net)}
# LOCAL_MODE: the loop of a locally run change (factory:local) or of a factory with no CI agent; no agent runs.
${loopModeHead(mode, credential)}${mode === 'agent' ? '' : localFunctions(format, ai)}${SIGN_IN_CHECK}# The trusted tests run in this step: the agent credential is removed from the process that runs them.
UNSET_FOR_TESTS="${credential ?? ''}"
# Item 2: the requester (the ticket step derives it from the API on every run: the factory label's actor and the
# assignees, each with write access). The only @mentions the factory writes, at most 5, each matched again here.
REQUESTERS=""
if [[ "\${FACTORY_REQUESTERS:-}" =~ ^([A-Za-z0-9][A-Za-z0-9-]{0,38}( |$)){0,5}$ ]]; then REQUESTERS="\${FACTORY_REQUESTERS:-}"; fi
# Gate comments are built and posted by the trusted CLI (factory gate, src/github/gate.ts): factory text, then the
# requester's mentions; each once (its marker). $1: the kind; the rest: its arguments.
gate() {
  [ -n "$PR" ] || return 0
  tcli gate --repo "$GITHUB_REPOSITORY" --pr "$PR" --requesters "$REQUESTERS" --id "$ID" --tier "$TIER" --config "$FACTORY_CONFIG" --kind "$@" || echo "::warning::the $1 comment could not be posted"
}
# The commit a successful deploy.json on the tip names, when its code is not the tip's code; nothing otherwise (also when
# the record or that commit cannot be read).
deployed_older() {
  local c sig
  c="$({ fgit cat-file blob "refs/remotes/tip:factory-evidence/$ID/deploy.json" 2> /dev/null || true; } | node -e 'let r;try{r=JSON.parse(require("fs").readFileSync(0,"utf8"))}catch{}if(r&&r.success===true&&/^[0-9a-f]{40}$/.test(r.commit))process.stdout.write(r.commit)' || true)"
  [[ "$c" =~ ^[0-9a-f]{40}$ ]] || return 0
  sig="$(code_sig "$c" || true)"
  if [[ "$sig" =~ ^[0-9a-f]{64}$ ]] && [ "$sig" != "$TIP_CODE" ]; then printf '%s' "$c"; fi
}
# The review-ready gate comments need the current code verified (M10).
review_gate() {
  local old=""
  if [ "$CODE_OK" = yes ] && [[ "$TIP_CODE" =~ ^[0-9a-f]{64}$ ]]; then
    if [ "$STAGE" = done ]; then old="$(deployed_older || true)"; fi
    gate "$1" --code "$TIP_CODE" --stage "$STAGE" --facts "$FACTS" \${old:+--deployed "$old"}
  fi
}
# A comment of factory text, then the requester's mentions.
notify() {
  if [ -n "$REQUESTERS" ]; then comment "$1

cc @\${REQUESTERS// / @}"; else comment "$1"; fi
}
# Item 9: the baseline before the first build (stack.baselineTests).
BASELINE_ON="$(tcli validate-config --baseline-tests --config "$FACTORY_CONFIG" 2> /dev/null || echo false)"
# Item 1: ticket.md from the snapshot the ticket step took, checked against FACTORY_TICKET_SIG (in GITHUB_ENV before any
# repository code ran); the next persist commit carries its signature. No readable issue: no snapshot.
ticket_take() {
  [[ "\${FACTORY_TICKET_SIG:-}" =~ ^[0-9a-f]{64}$ ]] || return 1
  if ! tcli ticket snapshot --change "$ID" --from "$RUNNER_TEMP/ticket-snapshot.json" --sig "$FACTORY_TICKET_SIG" --config "$FACTORY_CONFIG" > /dev/null; then
    echo "::warning::the ticket snapshot could not be written"
    return 1
  fi
  TICKET_SNAP="$FACTORY_TICKET_SIG"
}
# I1: the live ticket differs from the change's snapshot ($1 non-empty), or a drafted spec has none (m10): the live
# ticket is recorded in a trusted persist commit (stage "ticket", naming ticket.md), whose date is the ticket's time for
# the facts: a spec approval counts only when it is later. A change is then announced, saying re-approval is needed.
ticket_record() {
  local t a own
  t="$(mktemp -d "$RUNNER_TEMP/tk.XXXXXX")"
  cp -- "$EV/ticket.md" "$t/old" 2> /dev/null || true
  # A changed ticket whose snapshot cannot be written fails closed (N1): the snapshot file is in RUNNER_TEMP, which
  # repository code run earlier in the job can reach. Only the first snapshot (m10) may be skipped.
  if ! ticket_take; then [ -z "$1" ] && return 0; return 1; fi
  for a in 1 2 3; do
    PERSIST_SENT="\${PERSIST_SENT:--}"
    if own="$(own_sha)" && persist_evidence "ticket\${1:+-changed}" "$own"; then
      PERSIST_SENT=""
      [ -z "$1" ] || gate ticket-changed --from "$RUNNER_TEMP/ticket-snapshot.json" --sig "$FACTORY_TICKET_SIG" --record "$t/old" \${PLAN_AT:+--planned}
      return 0
    fi
    [ -n "$PERSIST_LEASE_FAIL\${PERSIST_NET_FAIL:-}" ] || { PERSIST_SENT=""; return 1; }
  done
  PERSIST_SENT=""
  return 1
}
# Item 9 (M9): before the first build, the trusted tests on the branch as it is (the base plus evidence), recorded as
# baseline.json. Red: one comment, and the build goes on (its facts say baselineRed). A branch that already has code
# (a person pushed), or a run that did not happen, is recorded as not measured (m2). Afterwards the work tree is the
# pushed code again, so nothing the tests left reaches the build agent (m3).
baseline() {
  local why="" rc=0
  [ ! -e "$EV/baseline.json" ] || return 0
  if ! sync_to_pushed; then why="the work tree could not be brought to the pushed code"
  elif branch_has_code; then why="the branch already had code changes before the first build"
  else
    trusted_tests baseline || rc=$?
    # The tests could have rewritten the trusted copy.
    if ! extract_trusted; then
      comment "Factory stopped: after the baseline tests the trusted copy of the factory CLI could not be made again. The agent was not run. Comment /factory to try again."
      return 1
    fi
    # What the tests left must not reach the build agent: a tree that cannot be brought back stops (m3).
    if ! sync_to_pushed; then
      comment "Factory stopped: after the baseline tests the work tree could not be brought back to the code pushed to factory/$ID. The agent was not run. Comment /factory to try again."
      return 1
    fi
    [ "$rc" -eq 0 ] && return 0
    if [ -f "$EV/baseline.json" ] && grep -Eq '"measured": ?true' "$EV/baseline.json"; then
      notify "Factory: the tests fail on factory/$ID before the build changed anything (see factory-evidence/$ID/baseline.json). The build goes on; those failures are not the change's."
      return 0
    fi
    why="the baseline test run produced no result"
    comment "Factory: the baseline could not be measured ($why). The build goes on."
  fi
  printf '{"measured":false,"reason":"%s"}\n' "$why" > "$EV/baseline.json"
}
# The pull request title and body (PRT/t, PRT/b), built by the trusted CLI from pr.md, spec.md, meta.json,
# test-result.json and baseline.json on the authenticated remote tip, the measured size (no size when it cannot be
# measured), the test-integrity facts of the diff, the ticket's relations (item 5, read from the API) and the base
# (item 8, measured in the fresh repository).
pr_text() {
  local n
  fetch_tip || return 1
  PRT="$(mktemp -d "$RUNNER_TEMP/prt.XXXXXX")" && mkdir "$PRT/$ID" || return 1
  for n in ${PR_SOURCES.join(' ')}${net ? ' network.json' : ''}; do fgit cat-file blob "refs/remotes/tip:$EV/$n" > "$PRT/$ID/$n" 2> /dev/null || rm -f "$PRT/$ID/$n"; done
  fgit fetch -q --no-tags "$ORIGIN_URL" "$BASE_SHA" && fgit diff --numstat "$BASE_SHA...$RTIP" -- . ':(exclude)factory-evidence' > "$PRT/n" 2> /dev/null || rm -f "$PRT/n"
  # The patch for the test-integrity line, in its own statement: a failure removes only "$PRT/p" (the line says unknown).
  # --text: a file with a NUL byte or a -diff attribute shows its lines, so a skip marker in it cannot hide.
  fgit diff -M -U0 --text --no-color --no-ext-diff --no-textconv "$BASE_SHA...$RTIP" -- . ':(exclude)factory-evidence' > "$PRT/p" 2> /dev/null || rm -f "$PRT/p"
  tcli pr-body --change "$ID" --evidence-dir "$PRT" --numstat-file "$PRT/n" --patch-file "$PRT/p" --title-out "$PRT/t" --body-out "$PRT/b" --config "$FACTORY_CONFIG" \\
    --repo "$GITHUB_REPOSITORY" --git-dir "$FR" --tip "$RTIP" --base "$BASE_SHA"${net ? ' --network-file "$PRT/$ID/network.json"' : ''}
}
# Opens the pull request after intake (trusted; the agent never needs gh pr create).
open_pr() {
  local own
  own="$(own_sha)" || return 1
  [ -n "$own" ] || return 0
  local t="Factory change $ID" b=(--body "Factory change $ID\${ISSUE:+ for #$ISSUE}. Tier: $TIER. Evidence: factory-evidence/$ID/.")
  if pr_text; then t="$(cat "$PRT/t")" && b=(--body-file "$PRT/b"); fi
  gh pr create --head "factory/$ID" --base "$DEFAULT_BRANCH" --title "$t" "\${b[@]}" > /dev/null || return 1
  PR="$(${prOfHead('"factory/$ID"')})"
}
# Items 4 and 6 (M4 to M7): the newest /factory revise or /factory fix of a person with write access that no commit of
# this change names in a Factory-Command-Handled line (cmd_claim writes it before the agent starts), and
# that the factory did not refuse, runs now in place of the stage: the redraft of the spec or plan that waits for
# approval, or one fix run on verified code. The CLI refuses one the stage does not allow (one comment). Sets CMD (the
# trailer's value), CMD_IN (its input files), CMD_NOTE (the prompt's note) and HUMAN_FIX. A read that fails: no command.
CMD=""
CMD_IN=""
CMD_NOTE=""
CMD_SEEN=""
CMD_SUM=""
CMD_TIP=""
HUMAN_FIX=""
cmd_pending() {
  local ${ci ? 'out was="$STAGE"' : 'out'}
  CMD=""
  CMD_IN=""
  CMD_NOTE=""
  HUMAN_FIX=""
  out="$(mktemp -d "$RUNNER_TEMP/cmd.XXXXXX")" || return 0
  CMD_TIP="$(fgit rev-parse -q --verify 'refs/remotes/tip^{commit}' 2> /dev/null || true)"
  [[ "$CMD_TIP" =~ ^[0-9a-f]{40}$ ]] || return 0
  base_full && fgit log --format=%B "$CMD_TIP" --not "$BASE_SHA" > "$out/log" 2> /dev/null || return 0
  CMD_IN="$out"
  out="$(tcli command pending --repo "$GITHUB_REPOSITORY" --pr "$PR" --change "$ID" --stage "$STAGE" --facts "$FACTS" --log "$CMD_IN/log" --out "$CMD_IN" \${ISSUE:+\${FACTORY_TICKET_STOP:+--blocked "$FACTORY_TICKET_STOP"}})" || out=none
  # One run per command and job, whatever the branch says (C2: an id counts as seen once it is claimed, or answered by
  # branch_update, so a command read before an update merge runs after it).
  if ! [[ "$out" =~ ^(revise-spec|revise-plan|fix|update|refused)\\ [0-9]{1,19}$ ]] || [[ " $CMD_SEEN " == *" \${out#* } "* ]]; then CMD_IN=""; return 0; fi
  CMD="$out"
  case "\${CMD%% *}" in
    revise-spec) STAGE=draft-spec CMD_NOTE=${shellQuote(COMMAND_NOTES['revise-spec'])} ;;
    revise-plan) STAGE=draft-plan CMD_NOTE=${shellQuote(COMMAND_NOTES['revise-plan'])} ;;
${ci ? `    fix)
      STAGE=ai-fix HUMAN_FIX=1 CMD_NOTE=${shellQuote(COMMAND_NOTES.fix)}
      # A person's fix where the client's CI waits for a decision also gets the failed checks (the builder reads them as findings).
      if [ "$was" = await-ci ] && [ -n "$CI_COMMITS" ] && tcli ci results --repo "$GITHUB_REPOSITORY" --commits "$CI_COMMITS" --out "$CMD_IN" --config "$FACTORY_CONFIG" > /dev/null; then CMD_NOTE="$CMD_NOTE"${shellQuote(CI_RESULTS_NOTE)}; fi
      ;;` : `    fix) STAGE=ai-fix HUMAN_FIX=1 CMD_NOTE=${shellQuote(COMMAND_NOTES.fix)} ;;`}
    # Item 8: no agent; branch_update merges and answers.
    update) return 0 ;;
    # I2: the CLI refused it (its comment is posted): recorded by a trusted claim commit, never by a bot comment alone.
    refused)
      CMD_SEEN="$CMD_SEEN \${CMD#* }"
      cmd_claim || echo "::warning::the refusal of comment \${CMD#* } could not be recorded; the next run answers it again"
      CMD=""
      CMD_IN=""
      return 0
      ;;
  esac
  CMD_SUM="$(sha256sum < "$EV/\${STAGE#draft-}.md" 2> /dev/null || true)"
  # The stage the command runs may be the one that ran last (an AI fix): it is progress, not a repeat.
  LAST=""
  echo "iteration $ITER: answering /factory \${CMD%% *} (comment \${CMD#* }); stage $STAGE"
}
# B1: the command is claimed before the agent starts: a trusted commit with only its Factory-Command-Handled line, on
# the tip whose log cmd_pending read, pushed with a lease on that tip. Another run that answers the same command loses
# the lease (or reads the claim) and acts on no command, so a command runs at most once; the cap counts attempts. The
# subject is outside "factory: evidence for", so no stage or local-run lookup takes it for a run. The guard's pre-run
# tip is taken after it (run_harness), so a rewind keeps the claim.
cmd_claim() {
  local commit
  fresh_repo
  [ "$(own_sha)" = "$CMD_TIP" ] || return 1
  fgit fetch -q --no-tags "$ORIGIN_URL" "+refs/heads/factory/$ID:refs/remotes/tip" || return 1
  [ "$(fgit rev-parse refs/remotes/tip)" = "$CMD_TIP" ] || return 1
  commit="$(printf 'factory: command for %s\\n\\nFactory-Command-Handled: %s\\n' "$ID" "$CMD" | GIT_AUTHOR_NAME=factory-bot GIT_AUTHOR_EMAIL=factory-bot@users.noreply.github.com \\
    GIT_COMMITTER_NAME=factory-bot GIT_COMMITTER_EMAIL=factory-bot@users.noreply.github.com fgit commit-tree "$CMD_TIP^{tree}" -p "$CMD_TIP")" || return 1
  fgit push -q --force-with-lease="refs/heads/factory/$ID:$CMD_TIP" "$ORIGIN_URL" "$commit:refs/heads/factory/$ID" || return 1
  tgit fetch -q --no-tags "$FR" "$commit" || return 1
  tgit update-ref "refs/remotes/origin/factory/$ID" "$commit" || return 1
  tgit reset -q --mixed "$commit" || return 1
}
# A claimed command whose run failed does not run again by itself: one comment asks to comment it again.
cmd_failed() {
  tcli command done --repo "$GITHUB_REPOSITORY" --pr "$PR" --kind "\${CMD%% *}" --comment "\${CMD#* }" --changed failed || echo "::warning::the failure of the /factory command could not be posted"
}
# A file holding $EV/$1 of the remote tip as evidence_times fetched it (empty when there is none).
doc_of() {
  local f
  f="$(mktemp "$RUNNER_TEMP/doc.XXXXXX")" || return 0
  fgit cat-file blob "refs/remotes/tip:$EV/$1" > "$f" 2> /dev/null || : > "$f"
  printf '%s' "$f"
}
# After the run: the replies in the threads a fix was given (the commit that followed), or the comment that a redraft
# left the document as it was. The handled trailer is already on the branch (cmd_claim).
cmd_done() {
  local changed=yes at="$PERSISTED" c
  if [ "$HUMAN_FIX" = 1 ]; then
    [ "\${PERSIST_CODE:-}" != "$TIP_CODE" ] || changed=no
    [ -z "\${FIX_LOST:-}" ] || changed=lost
    # The replies name the commit that changed the code, not the evidence commit on top of it.
    if [ "$changed" = yes ]; then
      # With the history (the persist's repository may be shallow, where its oldest commit seems to change every file).
      c="$(FR=""; trap - EXIT; { fresh_repo && fgit fetch -q --no-tags "$ORIGIN_URL" "$PERSISTED" && base_full; } > /dev/null 2>&1 && fgit log -1 --format=%H "$PERSISTED" --not "$BASE_SHA" -- . ':(exclude)factory-evidence' 2> /dev/null || true; rm -rf -- "\${FR:-/nonexistent}")"
      if [[ "$c" =~ ^[0-9a-f]{40}$ ]]; then at="$c"; fi
    fi
  elif [ "$(sha256sum < "$EV/\${STAGE#draft-}.md" 2> /dev/null || true)" = "$CMD_SUM" ]; then changed=no; fi
  # m1: a person's fix that changed nothing is not a repeat of the stage it replaced.
  LAST=""
  if [[ "$PERSISTED" =~ ^[0-9a-f]{40}$ ]]; then
    tcli command done --repo "$GITHUB_REPOSITORY" --pr "$PR" --kind "\${CMD%% *}" --comment "\${CMD#* }" --commit "$at" --changed "$changed" --threads "$CMD_IN/threads.json" || echo "::warning::the answer to the /factory command could not be posted"
  fi
  CMD=""
  CMD_IN=""
  CMD_NOTE=""
  HUMAN_FIX=""
}
# Item 8 (S5, S6, A4, A5): the default branch merged into factory/<id>, never rebased, before any agent and before the
# guard reads its baseline: for a person's /factory update, or automatically (once per job) when the protected paths
# differ from the default branch's or the stage drafts the plan, builds or verifies while the branch is behind. The CLI
# computes the merge in the fresh repository (merge-tree, checks, a factory-bot commit with Factory-Verified-Code: none)
# and posts the answers; this pushes it with a lease and moves the workspace. Sets UPD: none, merged (read the branch
# again), wait (conflicts: stage await-conflict-help, no agent) or stop (refused).
UPDATED=""
UPD=""
DEPS_STALE=""
# I1: sync_to_pushed leaves factory-evidence/ alone, so the other changes' evidence the merge brought is written into the
# work tree here (from the authenticated merge commit $1, this change's own folder excepted): an agent's git add -A or
# commit -a then finds nothing to delete.
upd_evidence() {
  local idx
  idx="$(mktemp -d "$RUNNER_TEMP/idx.XXXXXX")/index"
  GIT_INDEX_FILE="$idx" fgit read-tree "$1" || return 1
  GIT_INDEX_FILE="$idx" GIT_WORK_TREE="$WORKTREE" fgit ls-files -z -- factory-evidence ":(exclude)$EV" \\
    | GIT_INDEX_FILE="$idx" GIT_WORK_TREE="$WORKTREE" fgit checkout-index -f -q -z --stdin
}
branch_update() {
  local d r c why n cmd="" own
  UPD=none
  [ "\${CMD%% *}" != update ] || cmd="\${CMD#* }"
  own="$(own_sha)" || return 1
  [ -n "$own" ] || return 0
  fetch_tip && base_full && d="$(mktemp -d "$RUNNER_TEMP/upd.XXXXXX")" || return 1
  printf '%s\\0' "\${PROTECTED[@]}" > "$d/p"
  r="$(tcli update plan --git-dir "$FR" --tip "$RTIP" --base "$BASE_SHA" --change "$ID" --stage "$STAGE" --default-branch "$DEFAULT_BRANCH" --protected-file "$d/p" --repo "$GITHUB_REPOSITORY" --pr "$PR" --config "$FACTORY_CONFIG" \${cmd:+--command "$cmd"})" || return 1
  case "$r" in
    "merged "*)
      read -r _ c why n <<< "$r"
      [[ "$c" =~ ^[0-9a-f]{40}$ ]] || return 1
      UPD=merged
      if ! fgit push -q --force-with-lease="refs/heads/factory/$ID:$RTIP" "$ORIGIN_URL" "$c:refs/heads/factory/$ID"; then
        # Another push won the lease: the next iteration reads the branch again. Else the push itself was refused.
        [ "$(own_sha)" = "$RTIP" ] || return 0
        comment "Factory stopped: the merge of $DEFAULT_BRANCH into factory/$ID could not be pushed (a refusal or a lost connection, see the workflow logs). The agent was not run. Comment /factory to try again, or merge $DEFAULT_BRANCH into factory/$ID yourself and push."
        UPD=stop
        return 0
      fi
      tgit fetch -q --no-tags "$FR" "$c" && tgit update-ref "refs/remotes/origin/factory/$ID" "$c" && tgit reset -q --mixed "$c" && sync_to_pushed && upd_evidence "$c" || return 1
      [ "$why" = command ] || UPDATED=1
      # C3: the dependencies the job installed are the pre-merge tree's: they are installed again before the next build or
      # verify of this job (N1: deferred, not skipped); until that passes no verification is recorded (DEPS_STALE).
      DEPS_STALE=1
      tcli update done --repo "$GITHUB_REPOSITORY" --pr "$PR" --change "$ID" --default-branch "$DEFAULT_BRANCH" --commit "$c" --reason "$why" --behind "$n" --verified "$CODE_OK" || echo "::warning::the update comment could not be posted"
      ;;
    conflicts) UPD=wait ;;
    # posted: the CLI said why in this run, so the generic failure comment of on_exit is not added.
    "refused posted") UPD=stop COMMENTED=1 ;;
    refused) UPD=stop ;;
  esac
  # I2: a /factory update answered without a merge (nothing to merge, conflicts, refused, failed) is recorded by a
  # trusted claim commit on the tip it measured.
  if [ -n "$cmd" ] && [ "$UPD" != merged ]; then
    CMD="update $cmd" CMD_TIP="$RTIP"
    cmd_claim || echo "::warning::the answer to /factory update (comment $cmd) could not be recorded"
  fi
}
${ci ? ciFunctions(ai) : ''}${ai === null ? '' : aiLoopFunctions(ai.jiraStart === true)}FAILED=0
DONE=0
LAST=""
if [ -n "$LOCAL_MODE" ] && [ -z "$PR" ]; then PR="$(${prOfHead('"factory/$ID"')})"; fi
if [ -n "$LOCAL_MODE" ] && ! local_records; then
  echo "::error::the spec, plan or verification record of factory/$ID could not be stamped"
  revoke_approvals || true
  revoke_comment "the spec, plan or verification record of factory/$ID could not be stamped with the date of this run, so its approval state cannot be trusted"
  exit 1
fi
for i in ${Array.from({ length: lastIteration(ai, ci) }, (_, k) => k + 1).join(' ')}; do
  ITER="$i"
  extract_trusted
  if [ -z "$PR" ]; then
    PR="$(${prOfHead('"factory/$ID"')})"
  fi
  effective_tier
  evidence_times
${ai === null ? '' : `  # A member's replies to low findings are recorded before the facts, whatever stage comes next.
  if [ -n "$LOCAL_MODE" ]; then local_replies; fi
  # A run started by a /dismiss comment, with a CI agent: it reads and records the dismissals (ai_answers persists and
  # posts) and ends. It starts no stage; the next run of the change goes on. In local mode no agent runs: the loop goes on.
  if [ "$i" = 1 ] && [ -n "$DISMISS_RUN" ] && [ -z "$LOCAL_MODE" ]; then
    if [ -n "$PR" ]; then ai_answers || { FAILED=1; break; }; fi
    echo "::notice::a /dismiss run reads and records dismissals only"
    DONE=1
    break
  fi
  # A run started by an answer reads and persists the answers and goes on only when the stage before them is a
  # decision wait or a pause. At any other stage it ends at once, before it reads or pushes anything: the next run of
  # the change reads the answers from the pull request.
  if [ "$i" = 1 ] && [ -n "$ANSWER_RUN" ]; then
    compute_facts
    compute_stage
    case "$STAGE" in
      await-decision | await-ai-review-help) ;;
      *)
        echo "::notice::stage $STAGE is not a wait for answers: this answer run ends; the change's next iteration reads the answers"
        DONE=1
        break
        ;;
    esac
  fi
  if [ -n "$PR" ]; then ai_answers || { FAILED=1; break; }; fi
`}  compute_facts
  compute_stage
  echo "iteration $i: tier $TIER stage $STAGE"
${ai === null && !ci ? '' : `  # One pass past the cap: a stage that runs no agent (${ci ? 'the CI wait, ' : ''}a wait, deploy, done) still acts; any other ends the loop.
  if [ "$i" -gt ${MAX_ITERATIONS} ]; then
    case "$STAGE" in
      ${ci ? 'ci | ' : ''}await-* | deploy | done) ;;
      *) AT_CAP=1; break ;;
    esac
  fi
`}${ai === null ? '' : `  # A run of the review loop starts only while the job has time for it (AI_TIME_BUDGET); the restart job goes on.
  case "$STAGE" in
    ai-review | ai-fix | verify)
      if [ "$SECONDS" -ge "$AI_TIME_BUDGET" ] && { [ "$STAGE" != verify ] || [ -n "$AI_RAN" ]; }; then
        OUT_OF_TIME=1
        break
      fi
      ;;
  esac
`}  # C1: the snapshot was signed with a parent issue that cannot be read now: the two cannot be compared; no agent.
  if [ -n "$TICKET_DIFF" ] && [ "\${FACTORY_TICKET_PARENT:-}" = unread ] && fgit cat-file blob "refs/remotes/tip:$EV/ticket.md" 2> /dev/null | sed '/^Title: /q' | grep -Eq '^Parent sha256: [0-9a-f]{64}$'; then
    comment "Factory stopped: the parent issue of #$ISSUE could not be read, so the ticket cannot be compared with the one the spec was approved for (it was signed with its parent). The agent was not run. Comment /factory to try again."
    FAILED=1
    break
  fi
  # Item 1 (I1): at any stage after the spec, a ticket that differs from its snapshot is recorded again and announced (an
  # approval must then be later than that record); a drafted spec with no snapshot gets one while it waits (m10).
  if [ "$STAGE" != draft-spec ] && [ -n "$SPEC_AT" ] && [[ "\${FACTORY_TICKET_SIG:-}" =~ ^[0-9a-f]{64}$ ]] \\
    && { [ -n "$TICKET_DIFF" ] || { [ -z "$TICKET_SNAP" ] && [ "$STAGE" = await-spec-approval ]; }; }; then
    if ! ticket_record "$TICKET_DIFF"; then
      comment "Factory stopped: the ticket #$ISSUE changed or has no record yet, and the factory could not record it (see the workflow logs). The agent was not run. Comment /factory to try again."
      FAILED=1
      break
    fi
    evidence_times
    compute_facts
    compute_stage
    echo "iteration $i: the ticket was recorded; stage $STAGE"
  fi
  # n2: the notice of the latest ticket change, posted again (once per signature: its marker) while the spec waits, when
  # an earlier post failed.
  if [ "$STAGE" = await-spec-approval ] && [ -n "$TICKET_SNAP" ] && [ "$TICKET_SNAP" = "\${FACTORY_TICKET_SIG:-}" ] \\
    && [ "$(fgit log -1 --format=%s refs/remotes/tip --not "$BASE_SHA" -- "$EV/ticket.md" 2> /dev/null || true)" = "factory: evidence for $ID (ticket-changed)" ]; then
    gate ticket-changed --from "$RUNNER_TEMP/ticket-snapshot.json" --sig "$FACTORY_TICKET_SIG" --record /dev/null \${PLAN_AT:+--planned}
  fi
  # Items 4 and 6: a person's pending /factory revise or /factory fix runs in place of the stage (cmd_pending).
  if [ -n "$PR" ] && [ -z "$LOCAL_MODE" ]; then cmd_pending; fi
  # b3: a local change's command is answered by the member's factory run; CI says so once.
  if [ -n "$PR" ] && [ -n "$LOCAL_MODE" ] && [ "$i" = 1 ]; then
    fgit log --format=%B refs/remotes/tip --not "$BASE_SHA" > "$RUNNER_TEMP/cmd-local-log" 2> /dev/null \\
      && tcli command pending --repo "$GITHUB_REPOSITORY" --pr "$PR" --change "$ID" --stage "$STAGE" --facts "$FACTS" --log "$RUNNER_TEMP/cmd-local-log" --out "$RUNNER_TEMP" --local --mention "$REQUESTERS" > /dev/null \\
      || echo "::warning::the factory commands could not be read"
  fi
  # Item 8: the default branch merged in first (a /factory update, or automatically once per job); a merge reads the
  # branch again, conflicts wait for a person (await-conflict-help), a refusal stops. A failed measure changes nothing.
  if [ -z "$LOCAL_MODE" ] && [ -n "$PR" ] && { [ "\${CMD%% *}" = update ] || [ -z "$UPDATED" ]; }; then
    branch_update || { echo "::warning::factory/$ID could not be measured against $DEFAULT_BRANCH; not updated"; UPD=none; }
    [ "\${CMD%% *}" != update ] || { CMD_SEEN="$CMD_SEEN \${CMD#* }"; CMD=""; UPD="\${UPD/none/merged}"; }
    case "$UPD" in
      merged) continue ;;
      wait) echo "iteration $i: stage await-conflict-help (no agent)"; DONE=1; break ;;
      stop) FAILED=1; break ;;
    esac
  fi
  case "$STAGE" in
    draft-spec) SKILL=factory-intake ;;
    draft-plan) SKILL=factory-plan ;;
    build) SKILL=factory-build ;;
    verify) SKILL=factory-verify ;;
    # An AI fix, or a person's /factory fix (also with the AI reviewer off).
    ai-fix) SKILL=factory-build ;;
${ai === null ? '' : `    ai-review) SKILL=factory-review ;;
    await-decision | await-ai-review-help)
      ai_wait || { FAILED=1; break; }
      if [ -n "$AI_AGAIN" ]; then continue; fi
      DONE=1
      break
      ;;
`}${ci ? ciArms(ai) : ''}    await-review)
      gate await-review --code "\${TIP_CODE:-unknown}"
      DONE=1
      break
      ;;
    await-deploy-approval)
      review_gate review-ready
      gate deploy-approval --code "\${TIP_CODE:-unknown}" --facts "$FACTS"
      DONE=1
      break
      ;;
    await-spec-approval | await-plan-approval | done)
      # A run that failed after saving the spec leaves the branch without a pull request to approve it on.
      if [ "$STAGE" = await-spec-approval ] && [ -z "$PR" ]; then open_pr || { echo "::error::could not open the pull request"; FAILED=1; break; }; fi
      # The document's open questions are quoted (item 4), from its blob on the authenticated remote tip.
      if [ "$STAGE" = await-spec-approval ]; then gate spec-ready --at "\${SPEC_AT:-unknown}" --doc "$(doc_of spec.md)"; fi
      if [ "$STAGE" = await-plan-approval ]; then gate plan-ready --at "\${PLAN_AT:-unknown}" --doc "$(doc_of plan.md)"; fi
      if [ "$STAGE" = done ]; then review_gate review-ready; fi
      DONE=1
      break
      ;;
    deploy)
      # The verified CODE SIG (trusted shell, computed from the authenticated remote tip in this iteration) is a job
      # output: the deploy job deploys only a tip with exactly this code, whatever is pushed in between.
      if [ "$CODE_OK" != yes ] || ! [[ "$TIP_CODE" =~ ^[0-9a-f]{64}$ ]]; then
        echo "::error::stage deploy without a verified code signature"
        FAILED=1
        break
      fi
      # A tip whose protected paths differ from the default branch can never deploy (deploy_tree_ok): say how to fix
      # it instead of announcing stage deploy (no wasted environment approvals).
      if ! protected_as_default refs/remotes/tip; then
        echo "::warning::protected paths on factory/$ID differ from the default branch; not announcing stage deploy"
        comment "$MERGE_DEFAULT"
        DONE=1
        break
      fi
      review_gate review-ready
      echo "code=$TIP_CODE" >> "$GITHUB_OUTPUT"
      echo "stage=deploy" >> "$GITHUB_OUTPUT"
      DONE=1
      break
      ;;
    *)
      echo "::error::unexpected stage $STAGE"
      FAILED=1
      break
      ;;
  esac
  # Item 5: a blocked ticket, or a feature labelled instead of its parts, runs no agent (the ticket step commented), and is not
  # announced as ready for a local run either (factory run refuses it too).
  if [ -n "$ISSUE" ] && [[ "\${FACTORY_TICKET_STOP:-}" =~ ^(blocked|parts)$ ]]; then
    echo "::notice::ticket #$ISSUE: $FACTORY_TICKET_STOP (see the comment on the issue); the agent was not run"
    DONE=1
    break
  fi
  # A locally run stage: CI checks what the member pushed, or says the stage is ready for a local run. No agent.
  if [ -n "$LOCAL_MODE" ]; then
    LRC=0
    local_stage "$STAGE" || LRC=$?
    if [ "$LRC" -eq 0 ]; then
      LAST="$STAGE"
      continue
    fi
    if [ "$LRC" -eq 2 ]; then DONE=1; else FAILED=1; fi
    break
  fi
${format ? `  # The repeat a formatting verify run granted holds for the very next pass only.
  if [ "$STAGE" != "$LAST" ] && [ "$FMT_AGAIN" = 1 ]; then FMT_AGAIN=used; fi
${ai === null ? '' : `  # An ai-fix run changes the code: the verify after it may make a format commit and run once more, as the first did.
  if [ "$STAGE" = ai-fix ]; then FMT_AGAIN=""; fi
`}` : ''}${ai === null ? '' : `  # A decision answer or builder reply recorded since the last review round was computed: another round is progress.
  if [ "$STAGE" = ai-review ] && [ "$LAST" = ai-review ] && [ "$(ai_answers_sig)" != "$AI_REVIEWED" ]; then LAST=""; fi
`}  if [ "$STAGE" = "$LAST" ]${format ? ' && ! fmt_reverify' : ''}; then
    echo "::error::stage $STAGE repeated without progress"
    node -e '${reportSay(300)}${REPORT_ACTIONS}' "$LAST_RESULT" 2> /dev/null || echo "agent: no readable output"
    comment "Factory stopped: stage $STAGE did not advance after a run."
    FAILED=1
    break
  fi
  LAST="$STAGE"
${ci ? '  if [ "$STAGE" = verify ]; then VERIFY_RAN=1; fi\n' : ''}  # The spec is drafted for the ticket as it is now: its snapshot is persisted with the draft.
  if [ "$STAGE" = draft-spec ]; then ticket_take || true; fi
  # I4: the ticket of an issue-started change cannot be read: no spec is drafted from nothing, and a change with a
  # snapshot cannot be checked against it. No agent.
  if [ -n "$ISSUE" ] && { [ -n "$TICKET_SNAP" ] || [ "$STAGE" = draft-spec ]; } && ! [[ "\${FACTORY_TICKET_SIG:-}" =~ ^[0-9a-f]{64}$ ]]; then
    comment "Factory stopped: the ticket #$ISSUE could not be read, so no spec is drafted and nothing is checked against it. The agent was not run. Comment /factory on the pull request to try again (before there is one: remove the label factory from the ticket and add it again)."
    FAILED=1
    break
  fi
${jiraId ? `  # jira.projectKey: a spec needs the ticket's Jira id, so a ticket without one gets no first agent run.
  if [ "$STAGE" = draft-spec ] && [ -n "$ISSUE" ] && [ -z "$SPEC_AT" ]; then
    NOID="$(tcli ticket jira-id --change "$ID" --from "$RUNNER_TEMP/ticket-snapshot.json" --sig "$FACTORY_TICKET_SIG" --pr="$PR" --config "$FACTORY_CONFIG")"
    if [ -n "$NOID" ]; then comment "$NOID"; FAILED=1; break; fi
  fi
` : ''}  # C3/N1: after an update merge in this job, stack.installCommand runs again before a build or verify (no command: at once).
  if [ -n "$DEPS_STALE" ] && { [ "$STAGE" = build ] || [ "$STAGE" = verify ]; }; then
    if trusted_tests install; then DEPS_STALE=""; else echo "::warning::stack.installCommand failed after merging $DEFAULT_BRANCH; no verification is recorded in this job"; fi
    # The install could have rewritten the trusted copy.
    extract_trusted || { echo "::error::no new trusted CLI copy after stack.installCommand"; FAILED=1; break; }
  fi
  if [ "$STAGE" = build ] && [ "$BASELINE_ON" = true ] && ! baseline; then
    FAILED=1
    break
  fi
  if [ -n "$CMD" ]; then CMD_SEEN="$CMD_SEEN \${CMD#* }"; fi
  if [ -n "$CMD" ] && ! cmd_claim; then
    echo "::notice::the /factory command was answered by another run (or could not be claimed); this run reads the branch again"
    CMD=""
    CMD_IN=""
    CMD_NOTE=""
    HUMAN_FIX=""
    LAST=""
    continue
  fi
  if ! run_harness "$STAGE" "$SKILL"; then
    if [ -n "$CMD" ]; then cmd_failed; fi
    FAILED=1
    break
  fi
  if [ -n "$CMD" ]; then cmd_done; fi
${ci ? `  # The fix round of the client's CI (ci-fix) ran as the stage ai-fix with a person's fix settings, so it has no review
  # replies and no no-op check: that is intended, a failed check is no review finding. The settings are reset here, and
  # the stage goes back to ci-fix, so it is no AI round (AI_RAN) either.
  if [ -n "\${CI_FIX_RUN:-}" ]; then
    HUMAN_FIX=""
    CMD_IN=""
    CMD_NOTE=""
    CI_FIX_RUN=""
    STAGE=ci-fix
  fi
` : ''}${ai === null ? '' : `  if [ "$STAGE" = ai-review ] || [ "$STAGE" = ai-fix ]; then AI_RAN=1; fi
  # The records the round was computed with (before the post reads new answers).
  if [ "$STAGE" = ai-review ]; then AI_REVIEWED="$(ai_answers_sig)"; fi
  # Persisted above; now the round goes on the pull request.
  if [ "$STAGE" = ai-review ]; then ai_post || { FAILED=1; break; }; fi
`}  if [ "$STAGE" = draft-spec ] && [ -z "$PR" ]; then open_pr || { echo "::error::could not open the pull request"; FAILED=1; break; }; fi
done
if [ "$DONE" -eq 0 ] && [ "$FAILED" -eq 0 ]; then
${ai === null ? `  echo "::error::iteration cap reached"
  comment "Factory iteration cap reached; re-trigger to continue."
  FAILED=1
` : `  # Out of iterations or time inside the review loop: the job succeeds and the restart job starts the next run. Past the
  # cap (AT_CAP) STAGE is already the next stage; otherwise it is the stage that ran last, so the next one is computed
  # here (errexit: a failure fails the job).
  if [ -z "$OUT_OF_TIME" ] && [ -z "$AT_CAP" ]; then
    extract_trusted
    effective_tier
    evidence_times
    compute_facts
    compute_stage
  fi
  if ai_round_open; then
    echo "::notice::the AI review round goes on in a new run"
  else
    echo "::error::iteration cap reached"
    comment "Factory iteration cap reached; re-trigger to continue."
    FAILED=1
  fi
`}fi
# The pull request's title and body follow what is on the branch now (idempotent; a failure is only a warning).
[ -z "$PR" ] || { pr_text && gh pr edit "$PR" --title "$(cat "$PRT/t")" --body-file "$PRT/b" > /dev/null; } || echo "::warning::could not update the pull request description"
exit "$FAILED"
`;
}

/**
 * The client's CI in the run loop (ci.enabled): the job's age (the config step records its start in
 * `factory-job-start`), the wait budget read from factory.yaml at run time, and the claim of a fix round.
 */
function ciFunctions(ai: AiReviewRender | null): string {
  return `# The client's CI (ci.enabled). The config step records the job's start; a missing or bad record counts as an old job,
# so no wait and no fix round starts on it. CI_JOB_SECONDS is the job's timeout-minutes.
CI_JOB_SECONDS=${ai === null ? 3600 : 5400}
CI_WAITED=no
CI_FIX_RUN=""
CI_FIX_SIG=""
CI_REREAD=""
VERIFY_RAN=""
CI_WAIT_MIN="$(tcli validate-config --ci-wait-minutes --config "$FACTORY_CONFIG" 2> /dev/null || echo 0)"
[[ "$CI_WAIT_MIN" =~ ^[0-9]{1,2}$ ]] || CI_WAIT_MIN=0
ci_age() {
  local t
  t="$(cat -- "$RUNNER_TEMP/factory-job-start" 2> /dev/null || true)"
  if [[ "$t" =~ ^[0-9]{9,12}$ ]]; then echo $(( $(date +%s) - t )); else echo 999999; fi
}
ci_time_left() { echo $(( CI_JOB_SECONDS - $(ci_age) )); }
# The commit list as the branch has it now: a person's empty commit that starts the CI counts (ci_commits' rules). A tip
# with other code, or one that cannot be read, keeps the list.
ci_refresh() {
  local prev="$CI_COMMITS"
  { fresh_repo && fgit fetch -q --no-tags "$ORIGIN_URL" "+refs/heads/factory/$ID:refs/remotes/tip" && base_full \\
    && [ "$(code_sig refs/remotes/tip)" = "$TIP_CODE" ]; } || return 0
  ci_commits
  [ -n "$CI_COMMITS" ] || CI_COMMITS="$prev"
}
# Waits at most $1 seconds while a required check runs, or none is reported and fewer than $2 seconds passed. Every poll
# is one read by the CLI of the commits the branch has then.
CI_POLL=45
ci_wait_checks() {
  local start state waited
  start="$(date +%s)"
  while :; do
    ci_refresh
    state="$(tcli ci wait --repo "$GITHUB_REPOSITORY" --commits "$CI_COMMITS" --max-seconds 0 --grace-seconds 0 --config "$FACTORY_CONFIG")" \\
      || { echo "::warning::the wait for the CI checks failed"; return 0; }
    echo "CI checks: $state"
    waited=$(( $(date +%s) - start ))
    [ "$state" = pending ] || { [ "$state" = missing ] && [ "$waited" -lt "$2" ]; } || return 0
    [ "$waited" -lt "$1" ] || return 0
    sleep "$CI_POLL"
  done
}
# A fix round is claimed before the builder starts: a trusted commit with only its Factory-Ci-Fix line (the verified CODE SIG),
# on the tip this iteration read, same tree, pushed with a lease on that tip as cmd_claim does it. Another run that claims
# the same tip loses the lease. The rounds used are the number of these lines on the change's own commits (ci_rounds).
ci_claim() {
  local tip commit
  tip="$(fgit rev-parse -q --verify 'refs/remotes/tip^{commit}' 2> /dev/null || true)"
  [[ "$tip" =~ ^[0-9a-f]{40}$ ]] || return 1
  [[ "$TIP_CODE" =~ ^[0-9a-f]{64}$ ]] || return 1
  fresh_repo
  [ "$(own_sha)" = "$tip" ] || return 1
  fgit fetch -q --no-tags "$ORIGIN_URL" "+refs/heads/factory/$ID:refs/remotes/tip" || return 1
  [ "$(fgit rev-parse refs/remotes/tip)" = "$tip" ] || return 1
  commit="$(printf 'factory: ci fix for %s\\n\\nFactory-Ci-Fix: %s\\n' "$ID" "$TIP_CODE" | GIT_AUTHOR_NAME=factory-bot GIT_AUTHOR_EMAIL=factory-bot@users.noreply.github.com \\
    GIT_COMMITTER_NAME=factory-bot GIT_COMMITTER_EMAIL=factory-bot@users.noreply.github.com fgit commit-tree "$tip^{tree}" -p "$tip")" || return 1
  fgit push -q --force-with-lease="refs/heads/factory/$ID:$tip" "$ORIGIN_URL" "$commit:refs/heads/factory/$ID" || return 1
  tgit fetch -q --no-tags "$FR" "$commit" || return 1
  tgit update-ref "refs/remotes/origin/factory/$ID" "$commit" || return 1
  tgit reset -q --mixed "$commit" || return 1
}
`;
}

/** The three stages of the client's CI in the loop's case: ci (a bounded wait), ci-fix (one claimed round) and await-ci. */
function ciArms(ai: AiReviewRender | null): string {
  return `    ci)
      # The client's own CI, after the verify (and the AI review): no agent. A bounded wait while a required check runs (or
      # for 90 seconds after a verify in this job, so a CI app can pick up the push), at most ci.waitMinutes and only while the
      # job is younger than 45 minutes; then the facts are read again. It sets no LAST: it is not a stage that ran.
      CI_LEFT=$((CI_WAIT_MIN * 60))
      CI_AGE="$(ci_age)"
      if [ $((2700 - CI_AGE)) -lt "$CI_LEFT" ]; then CI_LEFT=$((2700 - CI_AGE)); fi
      CI_GRACE=0
      if [ -n "$VERIFY_RAN" ]; then CI_GRACE=90; fi
      if [ "$CI_LEFT" -gt 0 ]; then ci_wait_checks "$CI_LEFT" "$CI_GRACE"; fi
      CI_WAITED=yes
      # The last pass of the loop ends here at await-ci, with its comment: nothing would read the facts again.
      if [ "$i" -ge ${lastIteration(ai)} ]; then
        gate ci --code "\${TIP_CODE:-unknown}" --commits "$CI_COMMITS" --rounds "$CI_ROUNDS" --waited "$CI_WAITED"
        DONE=1
        break
      fi
      continue
      ;;
    ci-fix)
      # A round that fixed nothing (the code is the one the round was claimed for) ends at await-ci: a second round on the same
      # code would do the same. The comment says the factory does not try again (rounds used up). ci_rounds reads this from the
      # round's evidence commit; CI_FIX_SIG is only a backstop for when the persist made no commit.
      if [ -n "$CI_FIX_SIG" ] && [ "$CI_FIX_SIG" = "$TIP_CODE" ]; then
        echo "::notice::the fix round left the code on the branch unchanged; this run ends at await-ci"
        gate ci --code "\${TIP_CODE:-unknown}" --commits "$CI_COMMITS" --rounds 2 --waited "$CI_WAITED"
        DONE=1
        break
      fi
      # The client's CI failed on the verified code: one fix round of the builder, with the failed checks as a file. It starts
      # only with 20 minutes of job time left (the fix, its verify and the checks need them); else this run ends at await-ci
      # and the next run fixes, and no round is spent.
      if [ "$(ci_time_left)" -lt 1200 ]; then
        echo "::notice::less than 20 minutes of job time are left; the next run fixes the failed CI checks"
        gate ci --code "\${TIP_CODE:-unknown}" --commits "$CI_COMMITS" --rounds "$CI_ROUNDS" --waited "$CI_WAITED" --no-time
        DONE=1
        break
      fi
      CI_OUT="$(mktemp -d "$RUNNER_TEMP/ci.XXXXXX")" || { FAILED=1; break; }
      CI_NOW="$(tcli ci results --repo "$GITHUB_REPOSITORY" --commits "$CI_COMMITS" --out "$CI_OUT" --config "$FACTORY_CONFIG" || echo unknown)"
      # The checks turned green (or could not be read) since the facts: read them again.
      # Once: if they still do not read as failed (unknown under a rate limit), this run ends at await-ci instead of looping.
      if [ "$CI_NOW" != failed ]; then
        if [ -z "$CI_REREAD" ]; then CI_REREAD=1; continue; fi
        echo "::notice::the CI checks do not read as failed again; this run ends at await-ci"
        gate ci --code "\${TIP_CODE:-unknown}" --commits "$CI_COMMITS" --rounds "$CI_ROUNDS" --waited "$CI_WAITED"
        DONE=1
        break
      fi
      gate ci --code "\${TIP_CODE:-unknown}" --commits "$CI_COMMITS" --rounds "$CI_ROUNDS" --waited "$CI_WAITED"
      if ! ci_claim; then
        echo "::notice::the CI fix round was claimed by another run (or could not be claimed); this run ends at await-ci"
        DONE=1
        break
      fi
      # Exactly what a person's /factory fix sets (cmd_pending): the stage ai-fix without review replies, the note, the input
      # folder with ci-results.md; the builder skill. After the run these are reset (CI_FIX_RUN).
      CI_FIX_SIG="$TIP_CODE"
      STAGE=ai-fix
      HUMAN_FIX=1
      CMD_NOTE=${shellQuote(COMMAND_NOTES['ci-fix'])}
      CMD_IN="$CI_OUT"
      CI_FIX_RUN=1
      CI_WAITED=no
      LAST=""
      SKILL=factory-build
      ;;
    await-ci)
      gate ci --code "\${TIP_CODE:-unknown}" --commits "$CI_COMMITS" --rounds "$CI_ROUNDS" --waited "$CI_WAITED" \${LOCAL_MODE:+--local}
      DONE=1
      break
      ;;
`;
}

/** Trusted pre-deploy checks shared by the deploy job's steps: the stage must be deploy and the evidence complete. */
const deployChecks = (ci: boolean): string => `${ci ? '# The deploy job never waits for the client\'s CI: a required check that is not green refuses the deploy below.\nCI_WAITED=yes\n' : ''}[ -n "$PR" ] || { echo "::error::no pull request for $ID; refusing to deploy"; exit 1; }
extract_trusted
effective_tier
evidence_times
# The ticket changed since its record (the run job records it), or cannot be read: nothing is deployed (I1, I4).
if [ -n "$TICKET_DIFF" ] || { [ -n "$ISSUE" ] && [ -n "$TICKET_SNAP" ] && ! [[ "\${FACTORY_TICKET_SIG:-}" =~ ^[0-9a-f]{64}$ ]]; }; then
  echo "::error::the ticket changed since the spec was approved, or cannot be read; refusing to deploy (a run job records it)"
  exit 1
fi
compute_facts
compute_stage
if [ "$STAGE" = done ] && [ -n "\${PREDEPLOY:-}" ]; then
  # Two runs of the change (a label and a comment together) both announced the deploy, and the first one deployed it.
  echo "::notice::factory/$ID was already deployed by an earlier job; nothing to do"
  echo "FACTORY_SKIP=1" >> "$GITHUB_ENV"
  exit 0
fi
if [ "$STAGE" != deploy ]; then
  echo "::error::next-stage is $STAGE, not deploy; refusing"
${ci ? `  # The client's CI is the reason: say so on the pull request, once per code and case. This job never waits: with
  # CI_WAITED=yes a running or missing check reads as await-ci, never ci, and gets the running or not-started comment. It
  # starts no fix round, so a failure gets the "failed" comment (--rounds 2).
  case "$STAGE" in ci-fix | await-ci) tcli gate --repo "$GITHUB_REPOSITORY" --pr "$PR" --requesters "" --id "$ID" --tier "$TIER" --config "$FACTORY_CONFIG" --kind ci --code "\${TIP_CODE:-unknown}" --commits "$CI_COMMITS" --rounds 2 --waited yes \${LOCAL_MODE:+--local} || echo "::warning::the CI comment could not be posted" ;; esac
` : ''}  exit 1
fi
tcli evidence verify --change "$ID" --exclude deploy.json --config "$FACTORY_CONFIG"
`;

/**
 * Step `predeploy` of the deploy job (trusted, no secrets): stage and evidence checks first; sets the step output
 * need_agent=1 when the pre-deploy checkpoint is missing, so the agent step runs only to record it.
 */
export function predeployScript(noCiAgent = false, ai: AiReviewRender | null = null, ci = false, net = false): string {
  return `${prelude('false', '', [], false, ai, false, false, [], false, net)}
NO_CI_AGENT=${noCiAgent ? '1' : '""'}
# FIRST: with deploy.approval: environment, an environment without required reviewers approves nothing, so refuse.
if ! tcli deploy-gate --repo "$GITHUB_REPOSITORY" --config "$FACTORY_CONFIG" --environment="\${FACTORY_JOB_ENVIRONMENT:-}"; then
  comment "Factory stopped: nothing was deployed (see the workflow logs). Either the deploy environment has no required reviewers or its protection rules could not be read: add required reviewers to it, or set deploy.approval: label in factory.yaml on the default branch. Or deploy.environment changed since the workflow was installed: re-run the factory install and commit the workflow."
  exit 1
fi
PREDEPLOY=1
${deployChecks(ci)}# The code these checks passed on must be the code the run job verified (needs.run.outputs.code): a push between the
# run job and this job (e.g. while the environment approval was pending) is refused even with a forged trailer.
if ! [[ "\${FACTORY_VERIFIED_CODE:-}" =~ ^[0-9a-f]{64}$ ]] || [ "$TIP_CODE" != "$FACTORY_VERIFIED_CODE" ]; then
  echo "::error::the code on the remote tip is not the code the run job verified; refusing"
  exit 1
fi
if ! protected_as_default refs/remotes/tip; then
  echo "::error::protected paths on the remote tip differ from the default branch; refusing"
  comment "$MERGE_DEFAULT"
  exit 1
fi
# The VERIFIED tip: the remote factory/<id> commit these checks passed on. The deploy step accepts only this commit
# plus evidence-only commits on top of it, and the work tree must equal the remote tip exactly.
fresh_repo
VTIP="$(own_sha || true)"
[[ "$VTIP" =~ ^[0-9a-f]{40}$ ]] || { echo "::error::cannot read the remote tip of factory/$ID"; exit 1; }
echo "tip=$VTIP" >> "$GITHUB_OUTPUT"
if tcli checkpoint check --change "$ID" --before deploy > /dev/null; then
  echo "need_agent=0" >> "$GITHUB_OUTPUT"
elif [ -n "$NO_CI_AGENT" ] || [ "\${FACTORY_LOCAL:-0}" = 1 ]; then
  # No agent may record it here (no CI agent, or a locally run change): the member's local verify records it.
  echo "::error::pre-deploy is missing: run the verify stage locally again (node .factory/factory.mjs run $ID)"
  comment "Factory stopped: nothing was deployed. pre-deploy is missing: run the verify stage locally again (node .factory/factory.mjs run $ID)"
  exit 1
else
  echo "need_agent=1" >> "$GITHUB_OUTPUT"
fi
${net ? '# The network limit (render with the limit on): accounts, rules and proxy, before the agent, the install, the tests and the deploy.\nnet_setup\n' : ''}`;
}

/**
 * Step `restore` of the deploy job (trusted, no deploy secrets), right after the agent step and before deps: nothing
 * the agent left (edits, untracked, ignored or force-added files) reaches deps or the deploy. The tree is rewritten
 * from the authenticated remote tip and must then hold NO untracked or ignored file and equal the verified commit
 * (plus evidence-only commits), independent of what persist_evidence did.
 */
export function restoreStepScript(net = false): string {
  return `${prelude('false', '', [], false, null, false, false, [], false, net)}
restore_tree || { echo "::error::could not restore the work tree to the remote tip"; exit 1; }
if ! deploy_tree_ok strict; then
  [ -n "$COMMENTED" ] || comment "Factory stopped: the work tree could not be restored to the verified commit; nothing was deployed."
  exit 1
fi
`;
}

/** Step `harness` of the deploy job: one factory-deploy run that only records the pre-deploy checkpoint. */
export function deployHarnessScript(command: string, head = '', _credential: string | null = null, projectCommands: string[] = [], _mode: LoopMode = 'agent', _format = false, ai: AiReviewRender | null = null, envNames: readonly string[] = [], ci = false, net = false): string {
  return `${prelude(command, head, projectCommands, false, ai, false, true, envNames, ci, net)}
${SIGN_IN_CHECK}[ -n "$PR" ] || { echo "::error::no pull request for $ID; refusing to deploy"; exit 1; }
effective_tier
evidence_times
compute_facts
ITER=1
run_harness deploy factory-deploy
extract_trusted
if ! tcli checkpoint check --change "$ID" --before deploy --config "$FACTORY_CONFIG"; then
  comment "Factory stopped: the pre-deploy checkpoint was not recorded."
  exit 1
fi
`;
}

/**
 * Step \`deploy\` of the deploy job (trusted): re-checks, then runs the trusted \`deploy\` with FACTORY_DEPLOY_ALLOWED=1
 * and without GH_TOKEN (the deploy command sees only the deploy.secrets environment secrets), then persists deploy.json.
 */
export function deployStepScript(secretNames: string[] = [], ai: AiReviewRender | null = null, ci = false, net = false): string {
  const unset = secretNames.filter((n) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(n)).join(' ');
  return `${prelude('false', '', [], false, ai, false, false, [], false, net)}
${deployChecks(ci)}tcli checkpoint check --change "$ID" --before deploy --config "$FACTORY_CONFIG"
if ! deploy_tree_ok; then
  [ -n "$COMMENTED" ] || comment "Factory stopped: the code to deploy differs from the verified commit (a change after verification, or a dirty work tree); nothing was deployed."
  exit 1
fi
# The trusted tests run AGAIN, immediately before the deploy, on the exact tree being deployed; any agent-written
# test-result.json is discarded first. A failing or missing result refuses the deploy (and is persisted as failed).
UNSET_FOR_TESTS="${unset}"
if ! trusted_tests; then
  persist_evidence deploy "" || echo "::error::could not persist the failed test result"
  comment "Factory stopped: the trusted test run immediately before the deploy failed or produced no result; nothing was deployed."
  exit 1
fi
# A new copy: the tests could have rewritten it.
extract_trusted || { comment "Factory stopped: after the trusted tests the trusted copy of the factory CLI could not be made again; nothing was deployed. Comment /factory to try again."; exit 1; }
# The CLI's own deploy checks (evidence, checkpoints, no prior success) against the real evidence folder FIRST; then
# the evidence folder is hidden and the deploy command runs (I-1), writing deploy.json into OUT_DIR.
FACTORY_DEPLOY_ALLOWED=1 tcli deploy --change "$ID" --check-only --config "$FACTORY_CONFIG"
out_dir
hide_evidence
rf_snap
set +e
( unset GH_TOKEN GITHUB_TOKEN GH_CONFIG_DIR; FACTORY_DEPLOY_ALLOWED=1 tcli deploy --change "$ID" --checked --evidence-dir "$OUT_DIR" --commit "$DEPLOY_TIP" --config "$FACTORY_CONFIG" )
DRC=$?
set -e
tools_dirty
rf_restore || true
unhide_evidence || { echo "::error::could not put the evidence folder back; deploy.json is not persisted"; exit 1; }
take_outputs deploy.json
if ! persist_evidence deploy ""; then
  comment "Factory: the deploy ran (exit $DRC) but deploy.json could not be persisted. See the workflow logs."
  exit 1
fi
if [ "$DRC" -eq 0 ]; then comment "Factory: deployed (see factory-evidence/$ID/deploy.json)."; else comment "Factory: the deploy failed (exit $DRC); see factory-evidence/$ID/deploy.json."; fi
exit "$DRC"
`;
}

/**
 * The trusted shell of every `run:` step: BASH_ENV and ENV (startup files a non-interactive bash or sh would source)
 * are removed before bash starts, so an env line planted for a later step cannot inject code into a factory step.
 */
export const STEP_SHELL = 'env -u BASH_ENV -u ENV bash --noprofile --norc -eo pipefail {0}';

/**
 * Step `deps`: the dependency install (install scripts run repository code the agent can change). NO secrets and no
 * token in the step env. The command runs in its own session with the runner command-file variables, BASH_ENV and
 * ENV removed from its env; afterwards every process of that session is killed and the step's command files are
 * restored (rf_restore), so nothing it writes there (BASH_ENV, LD_PRELOAD, PATH entries, outputs) reaches a later
 * step even when it found the file paths through /proc.
 */
export function depsScript(cmd: string, net = false): string {
  if (net) return depsNetScript();
  return `set -euo pipefail
${TRUSTED_TOOLS}${RUNNER_FILES}# The evidence folder is hidden from the install scripts (I-1; see hide_evidence in the harness steps).
# A failed move stops the step (set -e) before anything is removed: the live folder is never deleted.
EVH="$(mktemp -d "$RUNNER_TEMP/evhold.XXXXXX")"
if [ -e factory-evidence ] || [ -L factory-evidence ]; then mv -T -- factory-evidence "$EVH/fe"; fi
chmod 000 "$EVH"
rf_snap
set +e
env -u GITHUB_ENV -u GITHUB_PATH -u GITHUB_OUTPUT -u GITHUB_STEP_SUMMARY -u GITHUB_STATE -u BASH_ENV -u ENV setsid ${STACK_ENV} ${cmd} < /dev/null &
pid=$!
wait "$pid"
rc=$?
set -e
for n in 1 2 3; do
  pkill -KILL -s "$pid" 2> /dev/null || true
  sleep 0.2
  if ! pgrep -s "$pid" > /dev/null 2>&1; then break; fi
done
if pgrep -s "$pid" > /dev/null 2>&1; then echo "::error::processes of the install survived"; rc=1; fi
rf_restore || true
chmod 700 "$EVH"
rm -rf -- factory-evidence 2> /dev/null || true
if [ -e factory-evidence ] || [ -L factory-evidence ]; then
  echo "::error::could not remove the factory-evidence/ the install created while the evidence folder was hidden; failing closed"
  exit 1
fi
if [ -e "$EVH/fe" ] || [ -L "$EVH/fe" ]; then mv -T -- "$EVH/fe" factory-evidence; fi
rmdir -- "$EVH"
exit "$rc"
`;
}

/**
 * Step `deps` with the network limit on (plan Task 12): the same bracket as above (evidence folder hidden, runner files
 * restored), but the install is `run-tests --install` as factory-code, on the deps list, with the tree handed to that
 * account and taken back after its processes are killed. The step loads the prelude (the functions are there), so its
 * env holds the trusted step's token; the install never sees it (the CLI's child is `sudo -u factory-code env -i`).
 */
function depsNetScript(): string {
  return `${prelude('false', '', [], false, null, false, false, [], false, true)}
# The evidence folder is hidden from the install scripts (I-1). A failed move stops the step (set -e) before anything is removed.
EVH="$(mktemp -d "$RUNNER_TEMP/evhold.XXXXXX")"
if [ -e factory-evidence ] || [ -L factory-evidence ]; then mv -T -- factory-evidence "$EVH/fe"; fi
chmod 000 "$EVH"
out_dir
rf_snap
net_begin deps
set +e
( unset GH_TOKEN GITHUB_TOKEN; tcli run-tests --install --change "$ID" --evidence-dir "$OUT_DIR" --config "$FACTORY_CONFIG" "\${NET_ARGS[@]}" < /dev/null ) &
pid=$!
wait "$pid"
rc=$?
set -e
net_end
tools_dirty
rf_restore || true
chmod 700 "$EVH"
rm -rf -- factory-evidence 2> /dev/null || true
if [ -e factory-evidence ] || [ -L factory-evidence ]; then
  echo "::error::could not remove the factory-evidence/ the install created while the evidence folder was hidden; failing closed"
  exit 1
fi
if [ -e "$EVH/fe" ] || [ -L "$EVH/fe" ]; then mv -T -- "$EVH/fe" factory-evidence; fi
rmdir -- "$EVH"
net_report "\${STAGE:-run}" deps proxy
exit "$rc"
`;
}

/**
 * The network limit's set-up step (plan Task 11): accounts, rules and the proxy, before any repository code. It carries
 * the prelude, which holds the functions, so the lists and the mode arrive in its env (rendered from the protected config;
 * the config step compares the fingerprint that covers them).
 */
export function netSetupScript(): string {
  return `${prelude('false', '', [], false, null, false, false, [], false, true)}
net_setup
`;
}

/**
 * Step `env-start`: starts the emulators of the local resources that need a command (a service container cannot be
 * given one). Runs after `config` and before `resolve`, so before any repository code is checked out; no secret and no
 * token reach it. Every argument is quoted; nothing here comes from the pull request.
 */
export function envStartScript(steps: StartStep[]): string {
  const lines = ['set -euo pipefail'];
  for (const s of steps) {
    const args = ['docker', 'run', '-d', '--name', s.id, ...s.ports.flatMap((p) => ['-p', p]), ...Object.entries(s.env).flatMap(([k, v]) => ['-e', `${k}=${v}`]), s.image, ...s.command];
    lines.push(
      args.map(shellQuote).join(' '),
      `ok=0`,
      `for _ in $(seq 1 60); do`,
      `  if (exec 3<> "/dev/tcp/127.0.0.1/${s.waitPort}") 2> /dev/null; then ok=1; break; fi`,
      `  sleep 2`,
      `done`,
      `if [ "$ok" != 1 ]; then echo "::error::local resource ${s.id} did not start"; exit 1; fi`,
    );
  }
  return lines.join('\n') + '\n';
}
