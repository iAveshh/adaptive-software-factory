#!/usr/bin/env bash
# Steps of .github/workflows/review-bench.yml. Usage: ci.sh setup | probe | pass
# Settings come from the environment (CASES, TRIALS, MODEL, CEILING, LEVEL); they are checked here and never put into a
# command line as text. The model credential is in the environment of the `pass` step only, and is never printed.
set -euo pipefail

AGENT_USER=benchagent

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

# The path of the installed claude, or a clear message (a failing command substitution would end the script under set -e first).
find_claude() {
  local p
  p="$(command -v claude)" || fail 'claude is not on the PATH: the setup step did not install it'
  [ -n "$p" ] || fail 'claude is not on the PATH: the setup step did not install it'
  REVIEW_BENCH_REAL_CLAUDE="$p"
  export REVIEW_BENCH_REAL_CLAUDE
}

case "${1:-}" in
  setup)
    # The Claude Code CLI at the version the factory pins (src/harness/claude-code.ts, the same package as its ciSetup).
    version="$(grep -oE "CLAUDE_CODE_VERSION = '[0-9]+\.[0-9]+\.[0-9]+'" src/harness/claude-code.ts | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' || true)"
    [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail 'could not read CLAUDE_CODE_VERSION from src/harness/claude-code.ts'
    npm install -g "@anthropic-ai/claude-code@${version}"
    [ "$(claude --version | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | head -n 1)" = "$version" ] || fail 'the installed claude is not the pinned version'
    # The account the agent runs as, and a checkout it cannot enter (the probe of the next step decides whether that is enough).
    id "$AGENT_USER" >/dev/null 2>&1 || sudo useradd --create-home --shell /usr/sbin/nologin "$AGENT_USER"
    chmod go-rwx "$GITHUB_WORKSPACE"
    install -d -m 700 "$RUNNER_TEMP/bench-out"
    ;;
  probe)
    export REVIEW_BENCH_PROBE_ONLY=1 REVIEW_BENCH_AGENT_USER="$AGENT_USER" REVIEW_BENCH_AGENT_USER_DEDICATED=1 REVIEW_BENCH_OUT="$RUNNER_TEMP/bench-out"
    find_claude
    unset ANTHROPIC_API_KEY CLAUDE_CODE_OAUTH_TOKEN
    npm run bench:review:probe
    ;;
  pass)
    check_settings
    [ -n "${ANTHROPIC_API_KEY:-}${CLAUDE_CODE_OAUTH_TOKEN:-}" ] || fail 'no model credential in the environment of this step'
    [ -z "${ANTHROPIC_API_KEY:-}" ] || [ -z "${CLAUDE_CODE_OAUTH_TOKEN:-}" ] || fail 'both model credentials are set; a pass uses exactly one'
    # benchagent is made for this job and used by nothing else: every process of it is killed after each run.
    export REVIEW_BENCH_AGENT_USER="$AGENT_USER" REVIEW_BENCH_AGENT_USER_DEDICATED=1 REVIEW_BENCH_OUT="$RUNNER_TEMP/bench-out" REVIEW_BENCH_PAID=1
    find_claude
    export REVIEW_BENCH_WALL_MINUTES="$WALL_MINUTES"
    export REVIEW_BENCH_TRIALS="$TRIALS" REVIEW_BENCH_CEILING_USD="$CEILING" REVIEW_BENCH_MODEL="$MODEL"
    if [ "$CASES" != all ]; then export REVIEW_BENCH_CASES="$CASES"; fi
    REVIEW_BENCH_MATRIX="$(printf '[{"name":"default","level":"%s","model":"%s"}]' "$LEVEL" "$MODEL")"
    export REVIEW_BENCH_MATRIX
    npm run bench:review
    ;;
  *)
    fail 'usage: ci.sh setup | probe | pass'
    ;;
esac
