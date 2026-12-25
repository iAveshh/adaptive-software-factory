/**
 * The rendered workflow with the project's GitHub App (github.app, enabled): what is added to the steps' scripts. Without
 * an App nothing here is rendered. The App's token reaches the config, resolve, ticket and harness steps of the run job
 * only, and in the harness step it leaves the environment at once: a shell variable that no other program inherits.
 */
import { SIGNATURE } from '../github/signature.js';
import type { App } from '../github/app.js';
import { PRELUDE_CORE } from './script.js';

const CLI = 'node $RUNNER_TEMP/zforge-trusted.mjs';
const SAY = '--repo "$GITHUB_REPOSITORY"';

/** Replaces `find`, which must be in `script` exactly once: a changed script fails the render, never posts wrongly. */
function once(script: string, find: string, put: string): string {
  if (script.split(find).length !== 2) throw new Error(`the script changed: ${JSON.stringify(find)} is not there exactly once`);
  return script.replace(find, () => put);
}

const START = 'set -euo pipefail\n';

/** The config step, right before the token is made: when the token's hour began (a little early, never late). */
export const configVoice = (script: string): string => once(script, START, `${START}echo "ZFORGE_VOICE_AT=$(date +%s)" >> "$GITHUB_ENV"\n`);

export function resolveVoice(script: string, app: App): string {
  let s = once(script, START, `${START}if [ -z "\${ZFORGE_GITHUB_VOICE_TOKEN:-}" ]; then
  echo "::warning::zforge got no token of its GitHub App ${app.slug} (is the secret ZFORGE_GITHUB_APP_KEY set, and the App installed on this repository?); it posts as github-actions in this run"
elif [ "\${ZFORGE_VOICE_SLUG:-}" != '${app.slug}' ]; then
  echo "::warning::the key is of the GitHub App \${ZFORGE_VOICE_SLUG:-(unnamed)}, but zforge.yaml names ${app.slug}; zforge knows its App by github.app.botId, so correct github.app.slug"
fi
`);
  for (const file of ['"$G/s"', '"$G/c"']) s = once(s, `gh issue comment "$ISSUE_NUMBER" --body-file ${file} > /dev/null`, `${CLI} say ${SAY} --number "$ISSUE_NUMBER" --body-file ${file}`);
  return s;
}

/** A Jira change's stop comment (only a render with jira.tickets has it). */
export function ticketVoice(script: string, jira: boolean): string {
  return jira ? once(script, 'gh pr comment "$ZFORGE_PR" --repo "$GITHUB_REPOSITORY" --body-file "$T/c" > /dev/null', `${CLI} say ${SAY} --number "$ZFORGE_PR" --body-file "$T/c"`) : script;
}

/** The token leaves the environment before anything else runs in the step. */
const TAKE = `ZFORGE_VOICE="\${ZFORGE_GITHUB_VOICE_TOKEN:-}"
unset ZFORGE_GITHUB_VOICE_TOKEN
`;

/** The commands of the trusted CLI that post, or blank secrets in what is posted: they alone are given the token. */
const POSTING = '"gate "* | "say "* | "agent-summary "* | "command "* | "update "* | "review post" | "review answers" | "review paused" | "review waiting"';

/**
 * tcli gives the token to the commands that post. post_why speaks through `zforge say`, except a record a gate reads
 * (the stamp, a revocation), which keeps the job token's own path. create_pr opens a pull request by the App only while
 * the branch holds evidence only: the client's CI then starts at once, with no code of the change to run.
 */
const speakBlock = (): string => `eval "job_$(declare -f tcli)"
tcli() {
  case "$1 \${2:-}" in
    ${POSTING}) ZFORGE_GITHUB_VOICE_TOKEN="$ZFORGE_VOICE" job_tcli "$@" ;;
    *) job_tcli "$@" ;;
  esac
}
# Posts $2 on issue or pull request $1: by the App while there is a trusted copy to do it with, else by the job token.
app_say() {
  local f
  if [ -n "$ZFORGE_VOICE" ] && [ -n "\${TDIR:-}" ] && trusted_ok 2> /dev/null && f="$(mktemp "$RUNNER_TEMP/say.XXXXXX")"; then
    printf '%s\\n' "$2" > "$f"
    tcli say ${SAY} --number "$1" --body-file "$f"
  else
    return 3
  fi
}
issue_say() {
  local rc=0
  app_say "$1" "$2" || rc=$?
  if [ "$rc" = 3 ]; then gh issue comment "$1" --body "$2

${SIGNATURE}" > /dev/null; else return "$rc"; fi
}
eval "job_$(declare -f post_why)"
post_why() {
  local n="\${PR:-\${ISSUE:-}}" b="$1" rc=0
  case "$1" in *'<!-- zforge:stamped '* | *'<!-- zforge:revoke-approvals -->'*) job_post_why "$1"; return ;; esac
  [ -n "\${PR:-}" ] || b="<!-- zforge:stopped -->
$1"
  if [ -z "$n" ]; then job_post_why "$1"; return; fi
  app_say "$n" "$b" || rc=$?
  if [ "$rc" = 3 ]; then job_post_why "$1"; else return "$rc"; fi
}
create_pr() {
  local t="$1"
  shift
  if [ -n "$ZFORGE_VOICE" ] && [ $(($(date +%s) - \${ZFORGE_VOICE_AT:-0})) -lt 3300 ] && fetch_tip && base_full \\
    && fgit diff --quiet "$BASE_SHA...$RTIP" -- . ':(exclude)zforge-evidence' > /dev/null 2>&1; then
    if GH_TOKEN="$ZFORGE_VOICE" gh pr create --head "zforge/$ID" --base "$DEFAULT_BRANCH" --title "$t" "$@" > /dev/null; then return 0; fi
    # An answer that was lost: the pull request may be there.
    [ -z "$(gh pr list --head "zforge/$ID" --state open --json number,isCrossRepository --jq '[.[] | select(.isCrossRepository == false)][0].number // empty')" ] || return 0
    echo "::warning::the pull request could not be opened with the App's token; opening it as github-actions"
  fi
  gh pr create --head "zforge/$ID" --base "$DEFAULT_BRANCH" --title "$t" "$@" > /dev/null
}
`;

/** The run job's harness step: the agent's credential and the App's token are kept from the tests and the format command. */
export function harnessVoice(script: string, credential: string | null): string {
  let s = once(script, START, START + TAKE);
  s = once(s, `UNSET_FOR_TESTS="${credential ?? ''}"`, `UNSET_FOR_TESTS="${credential ?? ''} ZFORGE_VOICE"`);
  s = once(s, PRELUDE_CORE, PRELUDE_CORE + speakBlock());
  s = once(s, 'gh pr create --head "zforge/$ID" --base "$DEFAULT_BRANCH" --title "$t" "${b[@]}" > /dev/null || return 1', 'create_pr "$t" "${b[@]}" || return 1');
  // Only a render with local runs, or with an agent, has these.
  const local = `gh issue comment "$ISSUE" --body "$LOCAL_MARK
$text
Branch tip: $tip.

${SIGNATURE}" > /dev/null`;
  if (s.includes(local)) {
    s = once(s, local, `issue_say "$ISSUE" "$LOCAL_MARK
$text
Branch tip: $tip."`);
  }
  if (s.includes('say_post() {')) {
    s = once(s, `if [ -n "\${PR:-}" ]; then gh pr comment "$PR" --body-file "$out" > /dev/null || echo "::warning::could not post the agent's summary"
    elif [ -n "\${ISSUE:-}" ]; then gh issue comment "$ISSUE" --body-file "$out" > /dev/null || echo "::warning::could not post the agent's summary"; fi`,
    `[ -z "\${PR:-\${ISSUE:-}}" ] || tcli say ${SAY} --number "\${PR:-$ISSUE}" --body-file "$out" || echo "::warning::could not post the agent's summary"`);
  }
  return s;
}
