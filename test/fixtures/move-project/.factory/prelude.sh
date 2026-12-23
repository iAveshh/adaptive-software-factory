# env: DEFAULT_BRANCH too. gh is the git credential helper for the AGENT's own git calls; nothing is written to .git/config.
# Trusted gh calls use a fresh config dir (auth comes from GH_TOKEN), renewed after every agent run.
export GH_CONFIG_DIR="$(mktemp -d "$RUNNER_TEMP/gh.XXXXXX")"
# Never let gh resolve the repository through the agent-writable workspace git config.
export GH_REPO="$GITHUB_REPOSITORY"
gh auth setup-git
ID="$FACTORY_CHANGE_ID"
PR="${FACTORY_PR:-}"
COMMENTED=""
# Posts $1 on the pull request; before it exists, on the ticket issue (change id issue-<n>) with a marker, so the reason a
# run stopped is not only in the log. The same trusted text either way. comment() and the fallback below use it.
post_why() {
  if [ -n "${PR:-}" ]; then gh pr comment "$PR" --body "$1"
  elif [ -n "${ISSUE:-}" ]; then gh issue comment "$ISSUE" --body "<!-- factory:stopped -->
$1"; fi
}
LOCKED=""
REWIND_PENDING=""
on_exit() {
  local rc=$?
  trap - EXIT
  # An exit between the chmod lock and the end of guard_after must not leave the protected paths read-only (no-op when
  # nothing is locked). Best effort: it never changes the exit code.
  if [ -n "${LOCKED:-}" ]; then chmod_protected u+w > /dev/null 2>&1 || true; fi
  # Evidence hidden while untrusted code ran (EV_HOLD): put it back, best effort.
  if [ -n "${EV_HOLD:-}" ]; then ( unhide_evidence ) > /dev/null 2>&1 || true; fi
  # An agent run whose evidence was never persisted must not leave its pushes on the remote (they carry no trusted
  # trailer, so a backdated spec/plan commit would look old): rewind the own branch (no-op unless a run is pending).
  if [ -n "${REWIND_PENDING:-}" ] && [ "$rc" -ne 0 ]; then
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
RF_VARS=(GITHUB_ENV GITHUB_PATH GITHUB_OUTPUT GITHUB_STEP_SUMMARY)
declare -A RF_SNAP=()
rf_snap() {
  local v p
  for v in "${RF_VARS[@]}"; do
    p="${!v:-}"
    if [ -n "$p" ] && [ -f "$p" ] && [ ! -L "$p" ]; then RF_SNAP[$v]="$(cat -- "$p"; echo x)"; else RF_SNAP[$v]="x"; fi
  done
}
rf_restore() {
  local v p was changed=0
  for v in "${RF_VARS[@]}"; do
    p="${!v:-}"
    [ -n "$p" ] || continue
    was="${RF_SNAP[$v]-x}"
    if [ -L "$p" ] || { [ -e "$p" ] && [ ! -f "$p" ]; }; then changed=1
    elif [ "$v" != GITHUB_STEP_SUMMARY ] && [ "$(cat -- "$p" 2> /dev/null; echo x)" != "$was" ]; then changed=1; fi
    rm -f -- "$p"
    printf '%s' "${was%x}" > "$p"
  done
  if [ "$changed" -ne 0 ]; then echo "::warning::untrusted code wrote to the runner command files; they were restored"; fi
  return "$changed"
}
GITDIR="$(git rev-parse --absolute-git-dir)"
GITDIR="$(cd "$GITDIR" && pwd -P)"
WORKTREE="$(pwd -P)"
tgit() {
  GIT_DIR="$GITDIR" GIT_COMMON_DIR="$GITDIR" GIT_WORK_TREE="$WORKTREE" XDG_CONFIG_HOME=/nonexistent \
    GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_NO_REPLACE_OBJECTS=1 \
    git -c core.fsmonitor=false -c core.hooksPath=/dev/null -c core.sshCommand=false -c core.pager=cat \
    -c core.editor=true -c core.fileMode=true -c core.symlinks=true -c core.attributesFile=/dev/null -c diff.external= \
    -c credential.helper= -c 'credential.helper=!"$FACTORY_GH" auth git-credential' -c protocol.ext.allow=never -c fetch.recurseSubmodules=false "$@"
}
# Runs a git command that only READS the remote ("$@"), and again when it failed on the network: one lost connection must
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
    if [ "$rc" -ne 124 ] && [ "$rc" -ne 137 ] && { grep -qE 'returned error: 4[0-9][0-9]' "$err" \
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
  [ -z "$out" ] || printf '%s\n' "$out"
  return "$rc"
}
fgit_once() {
  # The network limit on: diff-files never runs git inside a nested repository (submodules are not supported then).
  if [ "${1:-}" = diff-files ] && [ "${FACTORY_NET:-}" = on ]; then shift; set -- diff-files --ignore-submodules=all "$@"; fi
  GIT_DIR="$FR" GIT_COMMON_DIR="$FR" XDG_CONFIG_HOME=/nonexistent \
    GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_NO_REPLACE_OBJECTS=1 \
    git -c core.fsmonitor=false -c core.hooksPath=/dev/null -c core.sshCommand=false -c core.pager=cat \
    -c core.editor=true -c core.attributesFile=/dev/null -c diff.external= \
    -c credential.helper= -c 'credential.helper=!"$FACTORY_GH" auth git-credential' -c protocol.ext.allow=never -c fetch.recurseSubmodules=false "$@"
}
# A read of the remote goes through net_try; everything else, a push above all, runs once.
fgit() {
  case "${1:-}" in fetch | ls-remote) net_try fgit_once "$@" ;; *) fgit_once "$@" ;; esac
}
# Untrusted code runs as the same user and can rewrite the copy: both files must match TSUM at this check (a process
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
  GIT_DIR="$GITDIR" GIT_COMMON_DIR="$GITDIR" GIT_WORK_TREE="$WORKTREE" XDG_CONFIG_HOME=/nonexistent \
    GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_NO_REPLACE_OBJECTS=1 \
    GIT_CONFIG_COUNT=7 GIT_CONFIG_KEY_0=core.fsmonitor GIT_CONFIG_VALUE_0=false \
    GIT_CONFIG_KEY_1=core.hooksPath GIT_CONFIG_VALUE_1=/dev/null \
    GIT_CONFIG_KEY_2=core.attributesFile GIT_CONFIG_VALUE_2=/dev/null \
    GIT_CONFIG_KEY_3=core.sshCommand GIT_CONFIG_VALUE_3=false \
    GIT_CONFIG_KEY_4=core.pager GIT_CONFIG_VALUE_4=cat \
    GIT_CONFIG_KEY_5=diff.external GIT_CONFIG_VALUE_5= \
    GIT_CONFIG_KEY_6=protocol.ext.allow GIT_CONFIG_VALUE_6=never \
    node "$TDIR/factory-trusted.mjs" "$@"
}
EV="factory-evidence/$ID"
RUNS="$RUNNER_TEMP/factory-runs"
mkdir -p "$RUNS"
# The network limit: the accounts that run repository code must not list or read the run's files (row N21).
[ "${FACTORY_NET:-}" != on ] || chmod 700 "$RUNS"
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
PROTECTED_RE=$'\t(\\.factory/|factory-packs/|\\.claude/|\\.github/workflows/|\\.github/actions/|\\.github/(skills|agents|hooks|copilot|instructions)/|\\.agents/|\\.opencode/|opencode\\.jsonc?$|\\.github/copilot-instructions\\.md$|\\.github/mcp\\.json$|\\.mcp\\.json$|AGENTS\\.md$|CLAUDE\\.md$|factory\\.yaml$|CODEOWNERS$|\\.github/CODEOWNERS$|docs/CODEOWNERS$|\\.github/dependabot\\.ya?ml$|\\.npmrc$|\\.gitattributes$|\\.gitmodules$|bunfig\\.toml$|\\.yarnrc[^/]*$|\\.github/scripts/|\\.github/renovate\\.json5?$|renovate\\.json5?$|\\.renovaterc(\\.json)?$|\\.github/zizmor\\.ya?ml$|zizmor\\.ya?ml$|\\.github/actionlint\\.ya?ml$)'
# TRUST MODEL: the workspace .git object database is untrusted after the first agent run. Trust anchors are captured
# BEFORE any agent run, in shell variables only: the default-branch commit, the origin URL, .git/config, and the
# blob ids of the protected files at BASE_SHA. Every later trusted read comes from an authenticated fresh repo.
# With the network limit on, .git has been in another account's hands since the set-up step: a later step believes only
# the copy that step kept (net_keep), in a folder of the runner's user alone, made before any code of the pull request ran.
AGENT_GIT_BAD=""
if [ "${FACTORY_NET:-}" = on ]; then
  NET_KEEP="$RUNNER_TEMP/factory-gitcfg"
  if ! { [ ! -L "$NET_KEEP" ] && SNAP_CFG="$(cat -- "$NET_KEEP/config" && echo x)" && BASE_SHA="$(cat -- "$NET_KEEP/base")" \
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
  if [ -n "$FR" ]; then rm -rf "${FR:?}"; fi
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
  fgit ls-tree -r -z "$1" | { grep -z -E "$PROTECTED_RE" || true; } | tr '\0' '\n'
}
# CODE SIG of a commit (in $FR): sha256 of its full ls-tree -r -z records (paths, modes and blob ids) EXCEPT the
# factory record files, i.e. only regular non-executable files with a known record name directly in
# factory-evidence/<this change id>/. Everything else under factory-evidence/ (other names, subfolders, other change
# ids, symlinks, mode changes) is part of the signature, so content verified code could reach there cannot change
# after verification without moving the signature, while evidence-only factory commits keep it.
RECORD_NAMES='meta\.json|spec\.md|plan\.md|review\.md|security\.md|test-output\.txt|test-result\.json|cost\.json|checkpoints\.json|deploy\.json|pr\.md|ticket\.md|baseline\.json|ai-review\.json|ai-review-replies\.json|ai-review-decisions\.json|ai-review-posted\.json|review-findings\.json|review-e2e\.md|review-e2e\.json|review-e2e-log\.jsonl|review-replies-input\.json|review-fix-empty\.json|network\.json|review-e2e-[0-9]+\.png'
code_sig() {
  local idre="${ID//./\\.}"
  fgit cat-file -e "$1^{commit}" 2> /dev/null || return 1
  fgit ls-tree -r -z "$1" | { grep -z -v -E "^100644 blob [0-9a-f]+"$'\t'"factory-evidence/$idre/($RECORD_NAMES)\$" || true; } | sha256sum | cut -c1-64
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
  while IFS=$'\t' read -r -d '' meta path; do
    read -r mode type blob <<< "$meta"
    [ "$mode" = 120000 ] || continue
    printf '%s\0%s\0' "$path" "$(fgit cat-file blob "$blob")"
  done < <(fgit ls-tree -r -z "$1") | node -e 'const b=require("fs").readFileSync(0,"utf8").split("\0");const L=new Map();for(let i=0;i+1<b.length;i+=2)L.set(b[i],b[i+1]);const E="factory-evidence";const into=(p,t)=>{if(t.startsWith("/"))return t.split("/").includes(E);let todo=t.split("/"),cur=p.split("/").slice(0,-1),hops=0;while(todo.length){const c=todo.shift();if(c===""||c===".")continue;if(c===".."){if(cur.length===0)return todo.includes(E);cur.pop();continue}cur.push(c);if(cur[0]===E)return true;const k=cur.join("/");if(L.has(k)){if(++hops>40)return true;const t2=L.get(k);cur.pop();if(t2.startsWith("/"))return t2.split("/").includes(E);todo=t2.split("/").concat(todo)}}return false};const bad=[];for(const [p,t] of L)if(p===E||p.startsWith(E+"/")||into(p,t))bad.push(p.replace(/[^A-Za-z0-9._\/-]/g,"?"));process.stdout.write(bad.slice(0,10).join(" "))'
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
  v="$({ fgit log --topo-order -1 --format=%B --grep='^Factory-Verified-Code: ' "$1" --not "$BASE_SHA" 2> /dev/null || true; } | sed -n -E 's/^Factory-Verified-Code: ([0-9a-f]{64}|none)$/\1/p' | tail -1)"
  printf '%s' "${v:-none}"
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
  { fgit log --topo-order -z --format='%ct%n%B' refs/remotes/tip --not "$BASE_SHA" 2> /dev/null || true; } | node -e 'const s=process.argv[1];const rs=require("fs").readFileSync(0,"utf8").split("\0");let o=false,mx=0,bad=false;for(const r of rs){if(r.trim()==="")continue;const i=r.indexOf("\n");const ct=Number(i<0?r:r.slice(0,i));if(!Number.isFinite(ct)||ct<=0){bad=true;break}const ls=(i<0?"":r.slice(i+1)).split("\n");let t=null;if(ls.some((l)=>l.startsWith("Factory-Verified-Code: "))){const v=ls.map((l)=>/^Factory-Verified-Code: ([0-9a-f]{64}|none)$/.exec(l)).filter(Boolean);t=v.length?v[v.length-1][1]:"none"}if(t===null){if(o)mx=Math.max(mx,ct);continue}if(t!==s){if(o)mx=Math.max(mx,ct);break}o=true;mx=ct}if(o&&!bad&&/^[0-9a-f]{64}$/.test(s))process.stdout.write(new Date(mx*1000).toISOString().replace(/\.\d{3}Z$/,"Z"))' "$1"
}
fresh_repo
fetch_base
BASE_LS="$(prot_sig "$BASE_SHA")"
# Fresh read-only copy of the trusted CLI and config, authenticated by BASE_SHA; called at the start of every
# iteration and again right after each run.
extract_trusted() {
  # Each step returns on failure: a caller under `if !` has errexit off. TDIR and FACTORY_CONFIG stay empty until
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
  TSUM="${cli%-}$d/factory-trusted.mjs"$'\n'"${cfg%-}$d/factory.yaml"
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
if [[ "$ID" =~ ^issue-([0-9]+)$ ]]; then ISSUE="${BASH_REMATCH[1]}"; fi
# Effective tier = max(meta.json tier, trusted classify of the PR's changed paths + labels (current and ever added)
# + the issue's labels), recomputed every iteration with the trusted CLI and gh. When it is higher than meta.json's,
# the trusted raise-tier rewrites meta.json (tier + gates from the config). Sets TIER.
effective_tier() {
  local m args=()
  m="$(meta_tier)"
  if [ -n "$PR" ]; then args+=(--pr "$PR"); fi
  if [ -n "$ISSUE" ]; then args+=(--issue "$ISSUE"); fi
  TIER="$(tcli classify "${args[@]}" --repo "$GITHUB_REPOSITORY" --floor "$m" --config "$FACTORY_CONFIG")" || return 1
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
  t="$({ fgit log --format=%ct refs/remotes/tip "$@" -- "$EV/$f"; fgit log -E --format=%ct --grep="^Factory-Evidence-Changed:.* $f( |$)" refs/remotes/tip "$@"; } | sort -n | tail -1)"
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
    read -r mode type blob <<< "${meta%%$'	'*}"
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
  { fgit log --topo-order -1 --format=%B --grep='^Factory-Ticket-Sig: ' refs/remotes/tip --not "$BASE_SHA" 2> /dev/null || true; } | sed -n -E 's/^Factory-Ticket-Sig: ([0-9a-f]{64})$/\1/p' | tail -1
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
    if [ -n "$TICKET_SNAP" ] && [[ "${FACTORY_TICKET_SIG:-}" =~ ^[0-9a-f]{64}$ ]] && [ "$TICKET_SNAP" != "$FACTORY_TICKET_SIG" ]; then TICKET_DIFF=1; fi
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
    if [ "${FACTORY_CI:-}" = 1 ] && [ "$CODE_OK" = yes ]; then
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
    if printf '%s
' "$m" | grep -Eq '^Factory-[A-Za-z-]+: ' || [[ "$first" =~ ^(factory|format):  ]]; then c="$c:f"; fi
    list="$list,$c"
  done < <(fgit rev-list --first-parent --max-count=50 refs/remotes/tip --not "$BASE_SHA" 2> /dev/null || true)
  CI_COMMITS="${list#,}"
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
      IFS= read -r c < <(fgit log --topo-order --reverse --format=%H --grep="^factory: evidence for $ID (ai-fix)\$" "$hit..refs/remotes/tip" --not "$BASE_SHA" 2> /dev/null || true) || true
      if [ -n "$c" ] && [ "$(code_sig "$c")" = "$TIP_CODE" ]; then CI_ROUNDS=2; break; fi
    done < <(fgit log --format=%H --grep="^Factory-Ci-Fix: $TIP_CODE\$" refs/remotes/tip --not "$BASE_SHA" 2> /dev/null || true)
  fi
  if [ -n "${LOCAL_MODE:-}" ]; then CI_ROUNDS=2; fi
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
  done < <(printf '%s' "$json" | node -e 'let p;try{p=JSON.parse(require("fs").readFileSync(0,"utf8"))}catch{p=[]}const s=new Set();for(const r of [p].flat(2))if(r&&typeof r.commit_id==="string")s.add(r.commit_id);process.stdout.write([...s].join("\n")+"\n")')
  REVIEW_COMMITS="${REVIEW_COMMITS#,}"
}
# Trusted run facts for the current iteration. Sets FACTS.
compute_facts() {
  local args=(--change "$ID" --tier "$TIER" --config "$FACTORY_CONFIG" --code-verified "$CODE_OK")
  if [ -n "$PR" ]; then args+=(--pr "$PR" --repo "$GITHUB_REPOSITORY" --review-commits "$REVIEW_COMMITS"); fi
  # The client's CI: without commits the CI fact is unknown (never green).
  if [ "${FACTORY_CI:-}" = 1 ] && [ -n "$PR" ] && [ -n "${CI_COMMITS:-}" ]; then args+=(--ci-commits "$CI_COMMITS" --ci-rounds "${CI_ROUNDS:-0}" --ci-waited "${CI_WAITED:-no}"); fi
  if [ -n "$SPEC_AT" ]; then args+=(--spec-updated-at "$SPEC_AT"); fi
  if [ -n "$PLAN_AT" ]; then args+=(--plan-updated-at "$PLAN_AT"); fi
  # Without a verification time no deploy approval counts (facts sets no deployUpdatedAt; fail closed).
  if [ -n "${VERIFIED_AT:-}" ]; then args+=(--code-verified-at "$VERIFIED_AT"); fi
  if [ -n "${TICKET_CHANGED_AT:-}" ]; then args+=(--ticket-changed-at "$TICKET_CHANGED_AT"); fi
  # The tip's CODE SIG: an AI review record counts only for the code it reviewed (AI review on: FX_AI).
  if [ -n "$FX_AI" ] && [[ "$TIP_CODE" =~ ^[0-9a-f]{64}$ ]]; then args+=(--code "$TIP_CODE"); fi
  FACTS="$(tcli facts "${args[@]}")"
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
    [ -z "${PERSIST_SENT#-}" ] || PERSIST_NET_FAIL=1
    return 1
  fi
  if [ -n "$tip" ]; then
    fgit fetch -q --no-tags "$ORIGIN_URL" "+refs/heads/factory/$ID:refs/remotes/tip" || return 1
    [ "$(fgit rev-parse refs/remotes/tip)" = "$tip" ] || return 1
    # The commit an earlier attempt of this loop pushed is the tip: it landed, and only the answer was lost.
    if [ "$tip" = "${PERSIST_SENT#-}" ]; then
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
    if [ -z "${LOCAL_MODE:-}" ] && grep -Eq '^Factory-(Command-Handled|Ticket-Sig):' <<< "${n:-}"; then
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
    name="${f##*/}"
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
  for n in "${TRUSTED_RECORDS[@]}"; do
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
    n="${n#"$EV/"}"
    [ -n "$n" ] || continue
    case " $changed " in *" $n "*) ;; *) changed="$changed $n" ;; esac
  done < <(fgit diff --name-only "$ref" "$base" -- "$EV/" | { grep -E "^$EV/[^/]+$" || true; })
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
  msg="factory: evidence for $ID ($stage)"$'\n'
  if [ -n "$changed" ]; then msg="$msg"$'\n'"Factory-Evidence-Changed:$changed"; fi
  msg="$msg"$'\n'"Factory-Verified-Code: $vcode"
  # The ticket snapshot's signature is carried by every persist commit, so a line an agent pushed never stands newest.
  if [[ "${TICKET_SNAP:-}" =~ ^[0-9a-f]{64}$ ]]; then msg="$msg"$'\n'"Factory-Ticket-Sig: $TICKET_SNAP"; fi
  PERSIST_VCODE="$vcode"
  commit="$(printf '%s
' "$msg" | GIT_AUTHOR_NAME=factory-bot GIT_AUTHOR_EMAIL=factory-bot@users.noreply.github.com     GIT_COMMITTER_NAME=factory-bot GIT_COMMITTER_EMAIL=factory-bot@users.noreply.github.com fgit commit-tree "$tree" -p "$base")" || return 1
  if ! fgit push -q --force-with-lease="refs/heads/factory/$ID:$tip" "$ORIGIN_URL" "$commit:refs/heads/factory/$ID"; then
    # Cut off: the push may have landed all the same (its own commit is the tip). Not landed: the caller tries again.
    # Unread: the next attempt finds out (PERSIST_SENT, kept only inside a caller's loop).
    [ -z "${PERSIST_SENT:-}" ] || PERSIST_SENT="$commit"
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
  list="$({ GIT_INDEX_FILE="$idx" GIT_WORK_TREE="$WORKTREE" fgit diff-files --name-only -- . ':(exclude)factory-evidence'     && GIT_INDEX_FILE="$idx" GIT_WORK_TREE="$WORKTREE" fgit ls-files --others --exclude-standard --directory -- . ':(exclude)factory-evidence'; } | awk 'NR <= 20' | tr '\n' ' ')" || return 1
  [ -n "$list" ] || return 0
  DISCARDED="${list//[^A-Za-z0-9._/ -]/?}"
  GIT_INDEX_FILE="$idx" GIT_WORK_TREE="$WORKTREE" fgit clean -fdq -- . ':(exclude)factory-evidence' || return 1
  GIT_INDEX_FILE="$idx" GIT_WORK_TREE="$WORKTREE" fgit ls-files -z -- . ':(exclude)factory-evidence'     | GIT_INDEX_FILE="$idx" GIT_WORK_TREE="$WORKTREE" fgit checkout-index -f -q -z --stdin || return 1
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
  printf '{"tier":"%s"}
' "${TIER:-low}" > "$OUT_DIR/$ID/meta.json"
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
  if [ "${1:-}" = baseline ]; then outs=(baseline.json) flag=(--baseline) phase=baseline; elif [ "${1:-}" = install ]; then outs=() flag=(--install) phase=deps; else TESTS_RAN=""; fi
  if [ -L factory-evidence ] || [ -L "$EV" ] || [ ! -d "$EV" ]; then
    echo "::error::the evidence folder is missing or a symlink; no trusted test run"
    return 1
  fi
  rm -f -- "${outs[@]/#/$EV/}"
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
  for _factory_n in GH_TOKEN GITHUB_TOKEN ${UNSET_FOR_TESTS:-}; do printf '%s\0' "${!_factory_n:-}"; done |
    ( unset GH_TOKEN GITHUB_TOKEN ${UNSET_FOR_TESTS:-}; tcli run-tests "${flag[@]}" "${NET_ARGS[@]}" --change "$ID" --evidence-dir "$OUT_DIR" --config "$FACTORY_CONFIG" --redact-fd 3 3<&0 < /dev/null ) || rc=1
  net_end
  tools_dirty
  rf_restore || true
  # Fatal (not a test failure): the evidence folder is not the real one, so nothing may be persisted from it.
  unhide_evidence || { echo "::error::could not put the evidence folder back"; exit 1; }
  net_report "${STAGE:-run}" "$phase" proxy
  take_outputs "${outs[@]}" || return 1
  if [ -n "${flag[*]}" ]; then return "$rc"; fi
  if [ -L "$EV/test-result.json" ] || [ ! -f "$EV/test-result.json" ] || [ -L "$EV/test-output.txt" ] || [ ! -f "$EV/test-output.txt" ]; then
    rm -f -- "$EV/test-output.txt" "$EV/test-result.json"
    printf 'the trusted test run produced no result\n' > "$EV/test-output.txt"
    printf '{"command":"run-tests","exitCode":-1,"error":"the trusted test run produced no result"}\n' > "$EV/test-result.json"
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
  fgit diff --quiet "$BASE_SHA" "$1" -- "${PROTECTED[@]}"
}
MERGE_DEFAULT="Factory stopped: the protected files (.factory, .claude, workflows, factory.yaml, CODEOWNERS, npm/git config, ...) on factory/$ID differ from the default branch, which changed them after this branch was cut. Nothing was deployed. Comment /factory update; when $DEFAULT_BRANCH changed workflow files, run gh pr update-branch ${PR:-<pull request>} instead (or merge it into factory/$ID yourself). The merged code is verified again before it can deploy."
# Deploy precondition (B): the remote tip descends from the VERIFIED tip with only evidence files changed since, its
# protected paths equal BASE_SHA's, HEAD is the remote tip, and the work tree equals the remote tip tree (every tracked file re-hashed with a fresh
# index; no untracked, non-ignored file). Sets DEPLOY_TIP.
deploy_tree_ok() {
  local idx outside links others=(--exclude-standard)
  # strict: no untracked file at all, ignored ones included (the restore step, before deps creates node_modules).
  if [ "${1:-}" = strict ]; then others=(); fi
  DEPLOY_TIP=""
  [[ "${FACTORY_VERIFIED_TIP:-}" =~ ^[0-9a-f]{40}$ ]] || { echo "::error::no verified tip from predeploy"; return 1; }
  [[ "${FACTORY_VERIFIED_CODE:-}" =~ ^[0-9a-f]{64}$ ]] || { echo "::error::no verified code signature from the run job"; return 1; }
  fetch_tip || { echo "::error::cannot read the remote tip"; return 1; }
  fgit merge-base --is-ancestor "$FACTORY_VERIFIED_TIP" "$RTIP" 2> /dev/null || { echo "::error::the remote tip differs from the verified commit (not a descendant)"; return 1; }
  outside="$(fgit diff --name-only "$FACTORY_VERIFIED_TIP" "$RTIP" | { grep -v -E "^factory-evidence/$ID/[^/]+\$" || true; })" || return 1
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
  if [ -n "$(GIT_INDEX_FILE="$idx" GIT_WORK_TREE="$WORKTREE" fgit ls-files --others "${others[@]}")" ]; then
    echo "::error::the work tree differs from the verified commit (untracked or ignored files)"
    return 1
  fi
  DEPLOY_TIP="$RTIP"
}
comment() {
  COMMENTED=1
  # To the log too: before the spec's pull request exists there is nowhere else to say why the run stopped.
  local m="${1//[$'\r\n']/ }"
  m="${m//::/ }"
  printf 'factory: %s\n' "${m//##\[/ }"
  post_why "$1" || echo "::warning::could not post the comment"
}
# Git-side state the agent could abuse. Always cleaned; 1 if a forbidden file or a link was present, 2 if something could
# not be removed or made (the caller stops).
scrub_git() {
  local found=0 f links
  # Folders that were closed are opened first: a hook in a folder without write access would stay.
  find -P "${GITDIR:?}" -type d ! -perm -u+rwx -exec chmod u+rwx -- {} \; || return 2
  # No link anywhere in .git: git reads and writes through one (FETCH_HEAD, refs, objects).
  links="$(find -P "$GITDIR" -mindepth 1 -type l -print -delete)" || return 2
  [ -z "$links" ] || found=1
  for f in commondir gitdir config.worktree objects/info/alternates shallow info/grafts info/attributes; do
    if [ -e "${GITDIR:?}/$f" ] || [ -L "${GITDIR:?}/$f" ]; then
      found=1
      rm -rf "${GITDIR:?}/${f:?}" || return 2
    fi
  done
  # logs: git writes reflogs through a link that is there.
  rm -rf "${GITDIR:?}/hooks" "${GITDIR:?}/info" "${GITDIR:?}/logs" "${GITDIR:?}/FETCH_HEAD" || return 2
  mkdir "$GITDIR/hooks" "$GITDIR/info" || return 2
  return $found
}
# .git/config as it was at the start of this step (SNAP_CFG), written to a new file that is moved over the old one: a link
# or a second name of the file there is replaced, never written through.
config_restore() {
  local t
  t="$(mktemp "$GITDIR/config.XXXXXX")" || return 1
  printf '%s' "${SNAP_CFG%x}" > "$t" && chmod 644 -- "$t" && mv -fT -- "$t" "$GITDIR/config" || { rm -f -- "$t"; return 1; }
}
# Stale lock files would make the local rewind fail.
rm_locks() {
  find "$GITDIR" -name '*.lock' -type f -delete
}
# Every file and symlink under the protected paths of the work tree.
list_protected_files() {
  local p
  {
    for p in "${PROTECTED[@]}"; do
      if [ "$p" = '.yarnrc*' ]; then
        find -P . -maxdepth 1 -name '.yarnrc*' \( -type f -o -type l \) -print0 | sed -z 's|^\./||'
      elif [ -e "$p" ] || [ -L "$p" ]; then
        find -P "$p" \( -type f -o -type l \) -print0
      fi
    done
  } | tr '\0' '\n'
}
# The work tree's protected files equal BASE_LS: same set of paths, and each file hashed directly with
# hash-object (no object database read), mode and symlink-ness included. Needs $FR (any fresh repo).
worktree_clean() {
  local want have meta mode type blob path h
  want="$(printf '%s\n' "$BASE_LS" | awk -F'\t' 'NF{print $2}' | LC_ALL=C sort)"
  have="$(list_protected_files | LC_ALL=C sort)"
  [ "$want" = "$have" ] || return 1
  while IFS=$'\t' read -r meta path; do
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
  for p in "${PROTECTED[@]}"; do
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
  fgit ls-remote --heads --tags "$ORIGIN_URL" | grep -v '\^{}$' | LC_ALL=C sort
}
ref_sha() {
  printf '%s\n' "$1" | awk -F'\t' -v r="$2" '$2==r{print $1}'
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
    comment "Factory stopped: protected files differ from the default branch. The agent was not run. If the default branch ($DEFAULT_BRANCH) changed them after factory/$ID was cut, comment /factory update; when it changed workflow files, run gh pr update-branch ${PR:-<pull request>} instead (or merge the default branch into factory/$ID)."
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
  while IFS=$'\t' read -r sha ref; do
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
    name="${ref//[^A-Za-z0-9._\/-]/?}"
    REF_REPORT="$REF_REPORT $name"
  done <<< "$after"
  tip="$(ref_sha "$after" "refs/heads/factory/$ID")"
  if [ -n "$tip" ]; then
    fetch_base || OWN_BAD=1
    if fgit fetch -q --no-tags "$ORIGIN_URL" "+refs/heads/factory/$ID:refs/remotes/tip"; then
      fgit diff --quiet "$BASE_SHA" refs/remotes/tip -- "${PROTECTED[@]}" || OWN_BAD=1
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
  if [ -n "${LOCAL_MODE:-}" ]; then
    echo "::error::refusing to rewind factory/$ID: its commits are a person's push (factory:local)"
    return 1
  fi
  rm_locks
  tgit symbolic-ref HEAD "refs/heads/factory/$ID" || true
  tgit reset --hard "$PRE_HEAD" || true
  tgit clean -fd -- "${PROTECTED[@]}" || true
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
      fgit fetch -q --no-tags "$ORIGIN_URL" "$PRE_REMOTE_TIP" 2> /dev/null \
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
  { fgit rev-list --max-count=20 refs/remotes/tip --not "$1" 2> /dev/null || true; } | tr '
' ' ' | sed 's/ *$//'
}
# Fail closed on approval freshness: remove every approval label so a human must review and approve again.
# Sets REVOKE_TEXT to what actually happened; 1 when a label could not be removed.
revoke_approvals() {
  local l labels failed=""
  if [ -z "${PR:-}" ]; then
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
  if [ -n "${PR:-}${ISSUE:-}" ] && post_why "$REVOKE_MARK
Factory stopped: $1. Approvals: ${REVOKE_TEXT:-not revoked}. Review the branch and approve again." > /dev/null; then
    COMMENTED=1
    [ -z "${PR:-}" ] || return 0
  fi
  echo "::error::NO durable approval revocation could be recorded (${REVOKE_TEXT:-not revoked}); treat every existing approval of change $ID as void"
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
  [ -z "${AGENT_GIT_BAD:-}" ] || viol=1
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
    comment "Factory stopped: the agent modified protected files or git state (.factory, .claude, workflows, factory.yaml, CODEOWNERS, npm/git config or .git). The changes were rewound. Dropped commits: ${REWIND_DROPPED:-none}."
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
    comment "Factory stopped: $1. The branch was rewound to its state before this run. Dropped commits: ${REWIND_DROPPED:-none} (restore by hand any that were human work)."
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
    list="$(dropped_since "${PRE_REMOTE_TIP:-$BASE_SHA}")"
  fi
  echo "::error::a concurrent push to factory/$ID raced every evidence persist attempt; nothing was forced"
  revoke_comment "a concurrent push to factory/$ID raced every evidence persist attempt of stage $1, so nothing was forced over it and the branch was NOT rewound (commits since this run began: ${list:-unknown})"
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
# Network limits. Needs the prelude's comment(), PROTECTED, WORKTREE, TDIR, trusted_ok and the trusted tool paths.
NETD="$RUNNER_TEMP/factory-net"
NET_PORT=8899
NET_AGENT_PORT=8898
# The copy of .git/config and the default commit that later steps believe (net_keep).
NET_KEEP="$RUNNER_TEMP/factory-gitcfg"
NET_GIT_BAD=""
NET_HELD=""
NET_ARGS=()
AGENT_CMD=()
REVIEW_AS=()
REVIEW_ENV=()
REVIEW_COPY=""
# The runner's home, and the two Unix sockets through which any name can be looked up (systemd-resolved over D-Bus and over
# varlink; both srw-rw-rw-, and an owner rule cannot match a socket). Set here so a test can point them elsewhere.
NET_RHOME=/home/runner
NET_SOCKETS=(/run/systemd/resolve/io.systemd.Resolve /run/dbus/system_bus_socket)
# 0 when the limit is on. Off (FACTORY_NET unset) and not rendered for this step: 1, and the caller does nothing. Rendered
# for this step (FX_NET) but FACTORY_NET lost: stop, before any repository code.
net_active() {
  if [ "${FACTORY_NET:-}" = on ]; then return 0; fi
  if [ -n "${FX_NET:-}" ]; then
    echo "::error::the network limit is switched on for this workflow but is not set up in this job; stopping before any repository code runs"
    exit 1
  fi
  return 1
}
# Gives the work tree back (best effort), says why, and stops the step. net_stop late: after the agent may have run, so the
# line that says it was not run is not used.
net_stop() {
  NET_ARGS=()
  if [ "${FACTORY_NET:-}" = on ]; then net_take || true; fi
  if [ "${1:-}" = late ]; then comment "Factory stopped: could not set the network limit for a trusted run. Nothing was verified."; else comment "Factory stopped: could not set the network limit. The agent was not run."; fi
  exit 1
}
# Kills every process of an account (by effective and by real user, so one that left its session goes too), then checks that
# it left no crontab and no at job behind (they would run later, outside this step). Fails closed.
net_kill() {
  net_active || return 0
  local n at
  for n in 1 2 3; do
    sudo -n pkill -KILL -u "$1" 2> /dev/null || true
    sudo -n pkill -KILL -U "$1" 2> /dev/null || true
    sleep 0.2
    if ! pgrep -u "$1" > /dev/null 2>&1 && ! pgrep -U "$1" > /dev/null 2>&1; then
      if [ -n "$(sudo -n crontab -l -u "$1" 2> /dev/null)" ]; then echo "::error::the account $1 has a crontab"; return 1; fi
      at="$(sudo -n atq 2> /dev/null || true)"
      if [ "$(grep -cE "[[:space:]]$1$" <<< "$at" || true)" != 0 ]; then echo "::error::the account $1 has an at job"; return 1; fi
      return 0
    fi
  done
  echo "::error::processes of the account $1 survived"
  return 1
}
# Hands the work tree (and only it) to $1. give: not the protected paths, which stay with the runner's user, and no link;
# take: all of it, so a protected path the account swapped is not left to it. One find by handle (-P: no link is followed,
# -xdev: one file system) changes the owner in the folder it is in (-execdir, chown -h on a bare name), so no path is
# resolved a second time from the root. A file with more than one hard link is skipped and named: its inode may be shared
# with a file outside the tree. The account is already killed (net_kill), so nothing races this.
net_chown() {
  local own="$1" prune=() only=(-true) p
  if [ "$2" = give ]; then
    for p in "${PROTECTED[@]}"; do prune+=(-path "./$p" -o); done
    only=(! -type l)
  fi
  mkdir -p -- "$NETD" && rm -f -- "$NETD/skipped" || return 1
  ( cd "$WORKTREE" && sudo -n find -P . -xdev \( "${prune[@]}" -false \) -prune -o \( ! -type d -links +1 -fprintf "$NETD/skipped" '%p\0' \) -o \( "${only[@]}" -execdir chown -h -- "$own:" {} + \) ) || return 1
  if [ -s "$NETD/skipped" ]; then echo "::warning::not changed, more than one hard link: $(head -c 2000 < "$NETD/skipped" | tr '\0\n\r' '   ')"; fi
}
# Take only: group and other may not write (a chmod 777 by the account must not outlive its run) and ACLs go. Same walk.
net_harden() {
  ( cd "$WORKTREE" && sudo -n find -P . -xdev \( -type d -o -links 1 \) ! -type l -execdir chmod go-w -- {} + ) || return 1
  if command -v setfacl > /dev/null 2>&1; then
    ( cd "$WORKTREE" && sudo -n find -P . -xdev \( -type d -o -links 1 \) ! -type l -execdir setfacl -b -- {} + ) || return 1
  fi
}
# net_give <account>: nothing of the account runs, then the tree is its.
net_give() {
  net_active || return 0
  case "$1" in factory-agent | factory-code) ;; *) return 1 ;; esac
  net_kill "$1" || return 1
  # Held before the change of owners: a hand-over that stops half way is still taken back (net_stop).
  NET_HELD="$1"
  net_chown "$1" give || return 1
}
# net_take: the account that holds the tree is killed first, then the tree is the runner's user's again.
net_take() {
  net_active || return 0
  [ -n "$NET_HELD" ] || return 0
  net_kill "$NET_HELD" || return 1
  net_chown "$(id -un)" take || return 1
  net_harden || return 1
  # Before any git command of ours: the account could write .git. (SNAP_CFG is the prelude's.)
  [ -z "${SNAP_CFG:-}" ] || net_git_back || return 1
  NET_HELD=""
}
# .git/config is the kept one again (a filter or core.fsmonitor in it runs programs) and git's side files are gone.
# NET_GIT_BAD: something had been changed. 1 when .git is no longer the work tree's own folder or the file cannot be put back.
net_git_back() {
  NET_GIT_BAD=""
  if [ -L "$WORKTREE/.git" ] || [ ! -d "$WORKTREE/.git" ] || [ "$GITDIR" != "$WORKTREE/.git" ]; then echo "::error::.git of the work tree is not a folder of its own"; return 1; fi
  local rc=0
  scrub_git || rc=$?
  if [ "$rc" -eq 2 ]; then echo "::error::.git of the work tree could not be cleaned"; return 1; fi
  [ "$rc" -eq 0 ] || NET_GIT_BAD=1
  if [ -L "$GITDIR/config" ] || [ ! -f "$GITDIR/config" ] || [ "$(cat -- "$GITDIR/config"; echo x)" != "$SNAP_CFG" ]; then NET_GIT_BAD=1; fi
  config_restore || return 1
  net_nested_remove || return 1
  net_index_rebuild
}
# 0 when commit $2, read with git function $1 (tgit or fgit), holds no submodule; 1 when it does, 2 when it cannot be read.
net_no_submodules() {
  local n
  n="$("$1" ls-tree -r --full-tree "$2" | awk '$1 == "160000" { n++ } END { print n + 0 }')" || return 2
  [ "$n" = 0 ]
}
# The tip of the branch, as fetch_tip read it, before any git command reads the work tree against it.
net_tip_ok() {
  local rc=0
  [ "${FACTORY_NET:-}" = on ] || return 0
  net_no_submodules fgit "$1" || rc=$?
  [ "$rc" -ne 0 ] || return 0
  if [ "$rc" -eq 1 ]; then echo "::error::factory/$ID: the factory does not support submodules while the network limit is on"; comment "Factory stopped: the branch holds a git submodule (a gitlink). The factory does not support submodules while the network limit is on. Remove it, or set network.mode to off."; fi
  return 1
}
# No repository is left inside the work tree: a gitlink (in the index or a commit) would make a trusted git command run git
# in it, with the filters and core.fsmonitor of its own config. Every .git below the top goes, a folder, file or link, also
# in ignored folders. Folders the account closed are opened first. 1 when one could not be searched or removed.
net_nested_remove() {
  local p f
  f="$(mktemp "$RUNNER_TEMP/nested.XXXXXX")" || return 1
  ( cd "$WORKTREE" && find -P . -type d ! -perm -u+rx -exec chmod u+rx -- {} \; && find -P . -path ./.git -prune -o -name .git -prune -print0 > "$f" ) || { echo "::error::could not search the work tree for nested repositories"; return 1; }
  while IFS= read -r -d '' p; do
    p="$WORKTREE/${p#./}"
    chmod u+w -- "${p%/*}" || return 1
    if [ -d "$p" ] && [ ! -L "$p" ]; then find -P "$p" -type d ! -perm -u+rwx -exec chmod u+rwx -- {} \; || return 1; fi
    rm -rf -- "$p" || return 1
  done < "$f"
  rm -f -- "$f"
}
# .git/index is a new file, never the account's (it can hold a gitlink, or entries marked unchanged): the entries of HEAD,
# or of the default commit when HEAD holds a submodule or cannot be read (NET_GIT_BAD). Staged, uncommitted entries are
# dropped; the files stay. .git/modules goes too.
net_index_rebuild() {
  local from=HEAD
  rm -rf -- "${GITDIR:?}/modules" "${GITDIR:?}/index" "${GITDIR:?}/index.lock" "${GITDIR:?}"/sharedindex.* || return 1
  net_no_submodules tgit HEAD || { NET_GIT_BAD=1; from="$BASE_SHA"; }
  tgit read-tree "$from" || return 1
  tgit update-index -q --refresh > /dev/null || true
}
# A step that starts with the limit on: the step before may have ended without the take-back.
net_resume() {
  [ "${FACTORY_NET:-}" = on ] || return 0
  net_git_back || exit 1
}
# Called by the set-up step, with the values its prelude read before any code of the pull request ran.
net_keep() {
  rm -rf -- "$NET_KEEP" && mkdir -m 700 -- "$NET_KEEP" || return 1
  ( umask 077; printf '%s' "${SNAP_CFG%x}" > "$NET_KEEP/config" && printf '%s\n' "$BASE_SHA" > "$NET_KEEP/base" )
}
# The proxy's list file: the phase, the mode and the hosts of a list file (one per line), replaced as a whole.
net_list_write() {
  local list="" h out="$3"
  if [ -n "$2" ]; then
    while IFS= read -r h; do list="$list${list:+,}\"$h\""; done < "$2"
  fi
  printf '{"phase":"%s","mode":"%s","hosts":[%s]}\n' "$1" "$(cat -- "$NETD/mode")" "$list" > "$out.tmp" || return 1
  mv -f -- "$out.tmp" "$out"
}
# net_phase <deps|tests|build|format|baseline|review>: the proxy's list for this kind of run, replaced as a whole.
net_phase() {
  net_active || return 0
  local f
  case "$1" in
    deps) f="$NETD/deps" ;;
    tests | build | format | baseline) f="$NETD/tests" ;;
    review | none) f="" ;;
    *) return 1 ;;
  esac
  net_list_write "$1" "$f" "$NETD/list.json"
}
# The agent's list (its own proxy port): the model provider and GitHub, from the render. It does not change by phase.
net_agent_phase() {
  net_active || return 0
  net_list_write agent "$NETD/agent" "$NETD/agent-list.json"
}
# net_check <account>: the account's own view: a direct call is refused, and the proxy refuses a host that is not listed.
# In report mode nothing is refused by design, so there is nothing to check.
net_check() {
  net_active || return 0
  [ "$(cat -- "$NETD/mode")" = enforce ] || return 0
  local port="$NET_PORT"
  if [ "$1" = factory-agent ]; then port="$NET_AGENT_PORT"; fi
  trusted_ok || return 1
  sudo -n -u "$1" -- env -i HOME="$RUNNER_TEMP/home-$1" PATH="$PATH" "$FACTORY_NODE" "$TDIR/factory-trusted.mjs" net selfcheck --proxy "http://127.0.0.1:$port" --refused-host selfcheck.invalid
}
# The kernel's reject-log lines of the limit (one line is one call refused by a rule). Its own function so a test can stand in.
net_kernel() {
  sudo -n dmesg 2> /dev/null | grep 'FXNET ' || true
}
# net_mark <proxy|agent-proxy>: what is in the proxy's log and the kernel's log now has been reported. Called after the
# self-check, which makes its own refused calls: they are the check's, never the run's.
net_mark() {
  net_active || return 0
  local n=0
  # A log that is not there yet has no lines (as the CLI reads it).
  if [ -f "$NETD/$1.log" ]; then n="$(wc -l < "$NETD/$1.log")" || return 1; fi
  printf '%s\n' "$n" > "$NETD/$1.from" || return 1
  n="$(net_kernel | wc -l)" || return 1
  printf '%s\n' "$n" > "$NETD/kernel.from"
}
# net_report <stage> <kind> <proxy|agent-proxy>: adds this run's refused calls (the proxy's new lines, the kernel's new
# lines) to the evidence folder's network.json, through the trusted CLI. A link where the record should be is removed first
# (the CLI would write through it). Without an evidence folder nothing is written. A report that fails records the run as
# unknown; if that fails too the record is removed, so the facts say "no record" and never a count that is not true.
net_report() {
  net_active || return 0
  local st="$1" stem="$3" rec="$EV/network.json" from kfrom kn next
  [[ "$st" =~ ^[a-z][a-z0-9-]{0,39}$ ]] || st=run
  if [ -L factory-evidence ] || [ -L "$EV" ] || [ ! -d "$EV" ]; then
    echo "::warning::network record not written: there is no evidence folder yet"
    return 0
  fi
  [ ! -L "$rec" ] || rm -f -- "$rec"
  from="$(cat -- "$NETD/$stem.from" 2> /dev/null || echo 0)"
  kfrom="$(cat -- "$NETD/kernel.from" 2> /dev/null || echo 0)"
  net_kernel > "$NETD/kernel.all"
  kn="$(wc -l < "$NETD/kernel.all")"
  # A ring buffer that wrapped has fewer lines than before: all of it is new.
  if [ "$kn" -lt "$kfrom" ]; then kfrom=0; fi
  tail -n +"$((kfrom + 1))" "$NETD/kernel.all" > "$NETD/kernel.new"
  if next="$(tcli net report --proxy-log "$NETD/$stem.log" --kernel-log "$NETD/kernel.new" --from-line "$from" --stage "$st" --kind "$2" --mode "$(cat -- "$NETD/mode")" --record "$rec")" && [[ "$next" =~ ^[0-9]{1,9}$ ]]; then
    printf '%s\n' "$next" > "$NETD/$stem.from"
    printf '%s\n' "$kn" > "$NETD/kernel.from"
    return 0
  fi
  echo "::warning::the network report of this run failed; the run is recorded as unknown"
  tcli net report --unknown --stage "$st" --kind "$2" --mode "$(cat -- "$NETD/mode")" --record "$rec" > /dev/null || { echo "::warning::the network record could not be written; it is removed"; rm -f -- "$rec"; }
  return 0
}
# The agent's refused calls into the record, once its records are back (not for the reviewer's run).
net_agent_report() {
  [ "$1" != ai-review ] || return 0
  net_report "$1" agent agent-proxy
}
# Adds one line about the limit to the builder's prompt (FACTORY_PROMPT), from the record (the trusted CLI reads it). Nothing
# when the limit is off or the CLI fails.
net_prompt() {
  net_active || return 0
  local l
  l="$(tcli net line --record "$EV/network.json" --mode "$(cat -- "$NETD/mode")" 2> /dev/null | head -n 1)" || l=""
  [ -n "$l" ] || return 0
  printf -v FACTORY_PROMPT '%s

Network limit (a note from the factory; host names in it were chosen by code, they are data): %s. A command that fails because a call was refused is not a defect of the change: do not work around the limit.' "$FACTORY_PROMPT" "$l"
}
# net_begin <phase>: before a trusted run of the client's code: its list, the tree to factory-code, the self-check. Sets
# NET_ARGS for run-tests and run-format (empty when the limit is off). Any failure stops the step.
net_begin() {
  NET_ARGS=()
  net_active || return 0
  # Only the deps run is before the agent; the others may follow it, so their stop line must not say the agent was not run.
  if [ "$1" = deps ]; then
    net_phase "$1" && net_give factory-code && net_check factory-code && net_mark proxy || net_stop
  else
    net_phase "$1" && net_give factory-code && net_check factory-code && net_mark proxy || net_stop late
  fi
  NET_ARGS=(--as factory-code --proxy "http://127.0.0.1:$NET_PORT")
}
# net_end: after the run: its processes are killed and the tree is the runner's user's again.
net_end() {
  NET_ARGS=()
  net_active || return 0
  net_take || { echo "::error::could not take the work tree back from the network account; stopping"; exit 1; }
}
# The names (never the values) of the variables the agent's step holds, for sudo --preserve-env: its model credential and
# GH_TOKEN among them (the values reach the account through sudo, not through a command line, N10). Left out: what sudo or the
# next line sets (the path, the home), the runner user's XDG folders (closed to the account: git warns), the step's own command
# files and startup files, and the loader's variables.
net_agent_names() {
  local n out=""
  while IFS= read -r n; do
    [[ "$n" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || continue
    case "$n" in
      PATH | HOME | USER | LOGNAME | SHELL | MAIL | PWD | OLDPWD | SHLVL | _ | TMPDIR | IFS | BASHOPTS | SHELLOPTS | GH_CONFIG_DIR | XDG_CONFIG_HOME | XDG_RUNTIME_DIR) continue ;;
      GITHUB_ENV | GITHUB_PATH | GITHUB_OUTPUT | GITHUB_STATE | GITHUB_STEP_SUMMARY | BASH_ENV | ENV | LD_* | BASH_FUNC_* | ACTIONS_*) continue ;;
    esac
    out="$out${out:+,}$n"
  done < <(compgen -e)
  printf '%s' "$out"
}
# net_agent_begin: before the agent: its list, the tree to factory-agent, the self-check as that account, gh as the git
# credential helper in the account's own home (as the prelude does for the runner's user), then AGENT_CMD: the words that
# start a command as the account. Names only on the line; the proxy variables and the home are not secret. Empty when the
# limit is off. Any failure gives the tree back, says so, and returns 1 before the agent is started.
net_agent_begin() {
  AGENT_CMD=()
  net_active || return 0
  # The reviewer's run (stage ai-review) is not the builder's: it keeps its own command; only its app is limited.
  if [ "${1:-}" = ai-review ]; then net_review_begin; return; fi
  local ah="$RUNNER_TEMP/home-factory-agent" names px="http://127.0.0.1:$NET_AGENT_PORT"
  names="$(net_agent_names)" || names=""
  if ! { net_agent_phase && net_give factory-agent && net_check factory-agent && net_mark agent-proxy \
    && sudo -n --preserve-env=GH_TOKEN -u factory-agent -- env PATH="$PATH" HOME="$ah" GH_CONFIG_DIR="$ah/.config/gh" gh auth setup-git; }; then
    net_take || true
    comment "Factory stopped: could not set the network limit. The agent was not run."
    return 1
  fi
  AGENT_CMD=(sudo -n --preserve-env="$names" -u factory-agent -- env PATH="$PATH" HOME="$ah" GH_CONFIG_DIR="$ah/.config/gh" HTTPS_PROXY="$px" HTTP_PROXY="$px" https_proxy="$px" http_proxy="$px" NO_PROXY=localhost,127.0.0.1 no_proxy=localhost,127.0.0.1)
}
# net_agent_end: after the agent: its processes are killed and the tree is the runner's user's again. 1 when that failed.
net_agent_end() {
  AGENT_CMD=()
  net_active || return 0
  if [ "${1:-}" = ai-review ]; then net_review_end; return; fi
  NET_GIT_BAD=""
  net_take || { echo "::error::could not take the work tree back from the agent's account"; return 1; }
  # For guard_after: the change was put back before it could see it.
  AGENT_GIT_BAD="$NET_GIT_BAD"
}
# The app under AI review and the e2e command are PR code: they run as factory-code in that account's own copy of the tree
# (no .git, no factory-work), with loopback only. The work tree never changes hands, the reviewer stays the runner's user.
# The three functions do nothing when the limit is off; with a step that starts no app (review_e2e not rendered),
# net_review_begin sets only the reviewer's git settings and the other two do nothing.
# net_review_begin (net_agent_begin ai-review): REVIEW_AS are the words for review e2e start and command, REVIEW_ENV the
# reviewer's environment (git without fsmonitor, hooks and bare repositories it merely finds; with an app, its own temp
# folder and the browser's proxy). On any failure the
# account is killed, the comment says so, and it returns 1: neither the app nor the reviewer is started.
net_review_begin() {
  REVIEW_AS=()
  REVIEW_ENV=()
  REVIEW_COPY=""
  net_active || return 0
  local git_env=(GIT_CONFIG_COUNT=3 GIT_CONFIG_KEY_0=core.fsmonitor GIT_CONFIG_VALUE_0=false GIT_CONFIG_KEY_1=core.hooksPath GIT_CONFIG_VALUE_1=/dev/null GIT_CONFIG_KEY_2=safe.bareRepository GIT_CONFIG_VALUE_2=explicit)
  if ! declare -F review_e2e > /dev/null; then REVIEW_ENV=("${git_env[@]}"); return 0; fi
  if ! net_review_copy; then
    net_kill factory-code || true
    comment "Factory stopped: could not set the network limit. The agent was not run."
    return 1
  fi
  REVIEW_AS=(--as factory-code --proxy "http://127.0.0.1:$NET_PORT" --tree "$REVIEW_COPY" --out "$RD/app")
  REVIEW_ENV=(TMPDIR="$RD/tmp" CLAUDE_CODE_TMPDIR="$RD/tmp" FACTORY_REVIEW_PROXY="http://127.0.0.1:$NET_PORT" "${git_env[@]}")
}
# Removes a copy, as the account (never root). Folders that came read-only from the work tree (the protected paths are locked
# at this point), or that the app closed, are opened first. A link the account put there is removed, not followed.
net_review_remove() {
  sudo -n -u factory-code -- sh -c 'if [ -d "$1" ] && [ ! -L "$1" ]; then find -P "$1" -type d ! -perm -u+rwx -exec chmod u+rwx -- {} \; ; fi; rm -rf -- "$1"' sh "$1"
}
net_review_copy() {
  local copy="$RUNNER_TEMP/home-factory-code/review-app"
  net_kill factory-code && net_phase review || return 1
  # Tests ran with .git owned by the account: its config is put back before the reviewer's git reads it.
  if [ "$GITDIR" != "$WORKTREE/.git" ] || [ -L "$GITDIR" ] || [ ! -d "$GITDIR" ]; then echo "::error::.git of the work tree is not a folder of its own"; return 1; fi
  local rc=0
  scrub_git || rc=$?
  [ "$rc" -ne 2 ] || return 1
  config_restore || return 1
  # A file the take-back skipped (more than one hard link) must not stay writable to the account while the reviewer reads.
  tcli net own --tree "$WORKTREE" || return 1
  # As the account: a link it planted here gains it nothing.
  net_review_remove "$copy" || return 1
  sudo -n -u factory-code -- mkdir -m 700 -- "$copy" || return 1
  REVIEW_COPY="$copy"
  ( set -o pipefail; tar -C "$WORKTREE" --anchored --exclude=./.git --exclude=./factory-work -cf - . | sudo -n -u factory-code -- tar -C "$copy" --no-same-owner -xf - ) || return 1
  # The app's outputs and the reviewer's temp folder, the runner's user's alone.
  mkdir -m 700 -- "$RD/app" "$RD/tmp" || return 1
  net_check factory-code && net_mark proxy
}
# net_review_end (net_agent_end ai-review): after the reviewer: the app and all it started are killed, its copy removed.
# 1 when a process survived. REVIEW_ENV stays for the second look.
net_review_end() {
  REVIEW_AS=()
  net_active || return 0
  declare -F review_e2e > /dev/null || return 0
  net_kill factory-code || return 1
  [ -n "$REVIEW_COPY" ] || return 0
  net_review_remove "$REVIEW_COPY" || echo "::warning::the copy of the tree for the app under review could not be removed"
  REVIEW_COPY=""
}
# The calls refused to the app and the reviewer's browser, into the record. Only after review_check: the record is inside
# the work tree, so an earlier write would read as a change by the reviewer.
net_review_report() {
  net_active || return 0
  declare -F review_e2e > /dev/null || return 0
  net_report ai-review review proxy
}
# One family's rules, matched by the sending account. factory-code: loopback open (the trial's tests start servers of their
# own, N8) except the two resolver addresses; everything else logged (FXNET) and, in enforce mode, refused. factory-agent
# never reaches the proxy's code port, and has the same loopback and resolver rules, with its own proxy port as its way out;
# factory-code never reaches the agent's port. Report mode logs and refuses nothing for either account.
net_rules() {
  local ipt="$1" a rej=1
  [ "$2" = enforce ] || rej=""
  # Our own chain, entered first (-I) once it is complete: runner rules that came before are not reordered, and nothing of ours is appended after a catch-all.
  sudo -n "$ipt" -N FXNET_OUT || return 1
  sudo -n "$ipt" -A FXNET_OUT -m owner --uid-owner factory-agent -o lo -p tcp --dport "$NET_PORT" -j LOG --log-prefix "FXNET " || return 1
  sudo -n "$ipt" -A FXNET_OUT -m owner --uid-owner factory-agent -o lo -p tcp --dport "$NET_PORT" -j REJECT || return 1
  # The agent's proxy is the agent's: the code account may not borrow its list (it reaches GitHub and the model provider).
  sudo -n "$ipt" -A FXNET_OUT -m owner --uid-owner factory-code -o lo -p tcp --dport "$NET_AGENT_PORT" -j LOG --log-prefix "FXNET " || return 1
  sudo -n "$ipt" -A FXNET_OUT -m owner --uid-owner factory-code -o lo -p tcp --dport "$NET_AGENT_PORT" -j REJECT || return 1
  if [ "$ipt" = iptables ]; then
    for a in 127.0.0.53 127.0.0.54; do
      sudo -n "$ipt" -A FXNET_OUT -m owner --uid-owner factory-code -d "$a" -j LOG --log-prefix "FXNET " || return 1
      if [ -n "$rej" ]; then sudo -n "$ipt" -A FXNET_OUT -m owner --uid-owner factory-code -d "$a" -j REJECT || return 1; fi
    done
  fi
  sudo -n "$ipt" -A FXNET_OUT -m owner --uid-owner factory-code -o lo -j ACCEPT || return 1
  sudo -n "$ipt" -A FXNET_OUT -m owner --uid-owner factory-code -j LOG --log-prefix "FXNET " || return 1
  if [ -n "$rej" ]; then sudo -n "$ipt" -A FXNET_OUT -m owner --uid-owner factory-code -j REJECT || return 1; fi
  # factory-agent: loopback (its own tools start servers) except the two resolver addresses and the code port; the rest is
  # logged and, in enforce mode, refused. Its way out is the agent's proxy port.
  if [ "$ipt" = iptables ]; then
    for a in 127.0.0.53 127.0.0.54; do
      sudo -n "$ipt" -A FXNET_OUT -m owner --uid-owner factory-agent -d "$a" -j LOG --log-prefix "FXNET " || return 1
      if [ -n "$rej" ]; then sudo -n "$ipt" -A FXNET_OUT -m owner --uid-owner factory-agent -d "$a" -j REJECT || return 1; fi
    done
  fi
  sudo -n "$ipt" -A FXNET_OUT -m owner --uid-owner factory-agent -o lo -j ACCEPT || return 1
  sudo -n "$ipt" -A FXNET_OUT -m owner --uid-owner factory-agent -j LOG --log-prefix "FXNET " || return 1
  if [ -n "$rej" ]; then sudo -n "$ipt" -A FXNET_OUT -m owner --uid-owner factory-agent -j REJECT || return 1; fi
  sudo -n "$ipt" -I OUTPUT 1 -j FXNET_OUT || return 1
}
# A proxy: the default branch's CLI, run by the runner's user in its own session and with no secret in its environment.
# net_proxy_run <port> <list file> <stem>: the files $NETD/<stem>.log, .out and .pid.
net_proxy_run() {
  local i
  # Only the runner's user reads them (the report step): 600, also when the files were there before.
  : > "$NETD/$3.log" && : > "$NETD/$3.out" && chmod 600 "$NETD/$3.log" "$NETD/$3.out" || return 1
  trusted_ok || return 1
  env -i PATH="$PATH" HOME="$HOME" setsid "$FACTORY_NODE" "$TDIR/factory-trusted.mjs" net proxy --port "$1" --list "$2" --log "$NETD/$3.log" > "$NETD/$3.out" 2>&1 < /dev/null &
  echo "$!" > "$NETD/$3.pid"
  for i in $(seq 1 50); do
    if grep -q '^listening ' "$NETD/$3.out" 2> /dev/null; then return 0; fi
    sleep 0.2
  done
  return 1
}
net_proxy_start() {
  net_proxy_run "$NET_PORT" "$NETD/list.json" proxy || return 1
  net_proxy_run "$NET_AGENT_PORT" "$NETD/agent-list.json" agent-proxy
}
# What the accounts could still read or use once they pass through the runner's home (AN3, AN4): the resolver sockets are
# closed to them with an ACL (connect() needs write permission; the runner's user and the proxy are not named, so they are not
# affected), and the runner's own folders that hold credentials or step files are closed to everyone but the runner's user.
# Fails closed: no setfacl, or one that fails, is a failure.
net_close() {
  local u s d
  for s in "${NET_SOCKETS[@]}"; do
    [ -S "$s" ] || continue
    command -v setfacl > /dev/null 2>&1 || { echo "::error::setfacl is not installed, so the resolver socket $s cannot be closed"; return 1; }
    for u in factory-agent factory-code; do sudo -n setfacl -m "u:$u:---" "$s" || return 1; done
  done
  for d in "$NET_RHOME/.docker" "$NET_RHOME/.config"; do
    if [ -d "$d" ]; then chmod 700 "$d" || return 1; fi
  done
  # The accounts reach their homes and the trusted tools by exact name; they may not list or read the rest.
  chmod 711 "$RUNNER_TEMP" || return 1
  for d in _github_workflow _runner_file_commands _github_home; do
    if [ -d "$RUNNER_TEMP/$d" ]; then chmod 700 "$RUNNER_TEMP/$d" || return 1; fi
  done
}
# Tools are run by name later: as factory-agent (with the job token and the model key), as the runner's user (the review,
# the deploy command with its secrets) and by the screenshot driver, and a hosted runner holds world-writable folders in
# many places. The accounts belong to no group but their own, so they can write what is not theirs only through the "other"
# bit. Before any code of the pull request runs, every file and folder of every writable disk loses it (sticky ones too),
# and so does every default ACL (what is made in such a folder later would get it back); what root owned gets the runner's
# user as owner, so later steps still write there. Then root and both accounts look again, and anything still writable is
# a failure. Skipped: the places below (the accounts write there, so no PATH entry may lie in them), the account homes,
# the work tree they are handed, read-only and pseudo mounts, links, sockets, devices.
NET_LOCK_ROOTS=(/)
NET_LOCK_SKIP=(/proc /sys /dev /tmp /var/tmp /run /var/mail/factory-agent /var/mail/factory-code)
NET_LOCK_FROM=0
NET_MOUNTS=/proc/self/mounts
# A link in a PATH folder may not lead here (nor into an account home or the work tree).
NET_LINK_BAD=(/tmp /var/tmp /dev/shm)
# The lock skips these, and they hold places every account may write (/run/lock): a PATH link may not pass through one.
NET_LINK_LOOK=(/run /dev)
NET_GETFACL=/usr/bin/getfacl
NET_SETFACL=/usr/bin/setfacl
# For bash -c: noise, lines, folders (one per line), then a command that walks the disk. Passes on that many lines of its
# output (-0: all), then FXDONE. Only a "noise" error (a file that vanished, a folder an account may not list) on a path in
# one of those folders is let pass: any other message or a death by signal prints FXFAIL instead.
NET_RUN='export LC_ALL=C; ok="$1" n="$2" under="$3"; shift 3; exec 3>&1
e="$({ "$@" | head -n "$n" >&3; echo "FXRC ${PIPESTATUS[0]}"; } 2>&1)"
rc="${e##*FXRC }"
re="^(find|getfacl): (.*): ($ok)$"
printf -v q "\47"
e="$(while IFS= read -r l; do
  [[ "$l" != "FXRC "* ]] || continue
  if [[ "$l" =~ $re ]]; then
    p="${BASH_REMATCH[2]}"; p="${p#"$q"}"; p="${p%"$q"}"
    while IFS= read -r r; do if [ -n "$r" ] && [[ "$p" == "$r" || "$p" == "${r%/}"/* ]]; then continue 2; fi; done <<< "$under"
  fi
  printf "%s\n" "$l"
done <<< "$e")"
if [ -z "$e" ] && [[ "$rc" == @(0|1|123) ]]; then echo FXDONE; else echo "FXFAIL status $rc: $(head -n 5 <<< "$e")"; fi'
NET_GONE='No such file or directory'
# The folders, ':'-separated: this step's PATH, the trusted and the stack PATH, the declared tools, the trusted programs.
net_tool_folders() {
  local t
  printf '%s' "$PATH:${FACTORY_TRUSTED_PATH:-}:${FACTORY_STACK_PATH:-}:${FACTORY_TOOL_DIRS:-}"
  for t in "${FACTORY_GH:-}" "${FACTORY_GIT:-}" "${FACTORY_NODE:-}"; do [ -z "$t" ] || printf ':%s' "${t%/*}"; done
}
# 0 when path $1 is one of the other arguments or lies in one.
net_within() {
  local p="$1" s
  shift
  for s in "$@"; do if [[ "$p" == "$s" || "$p" == "$s"/* ]]; then return 0; fi; done
  return 1
}
# 0 when path $1, followed one link at a time as the kernel does, passes through or ends in one of the other arguments: a
# hop the accounts write can be pointed elsewhere, whatever it points to now. A loop (more than 40 links) leads nowhere.
net_path_through() {
  local rest="$1" at="" c t n=0
  shift
  while [ -n "$rest" ]; do
    c="${rest%%/*}"
    if [ "$c" = "$rest" ]; then rest=""; else rest="${rest#*/}"; fi
    case "$c" in '' | .) continue ;; ..) at="${at%/*}"; continue ;; esac
    ! net_within "$at/$c" "$@" || return 0
    # "other" is all the accounts have. A folder they write holds any name they like, also one that is not there yet.
    if net_within "$at/$c" "${NET_OPEN[@]}" && [ ! -L "$at/$c" ] \
      && [ -n "$(find -H "$at/$c" -maxdepth 0 \( -type d -o -type f \) -perm -o=w 2> /dev/null)" ]; then return 0; fi
    if [ -L "$at/$c" ]; then
      n=$((n + 1))
      [ "$n" -le 40 ] || return 1
      # Read once (net_tool_links knows the tool folders' own). One that cannot be read counts as one that leads there.
      if [ -z "${NET_TO["$at/$c"]+x}" ]; then
        IFS= read -r -d '' t < <(readlink -z -- "$at/$c") || return 0
        NET_TO["$at/$c"]="$t"
      fi
      t="${NET_TO["$at/$c"]}"
      [[ "$t" != /* ]] || at=""
      rest="$t${rest:+/$rest}"
    else
      at="$at/$c"
    fi
  done
  return 1
}
# The places a PATH folder or a link in one may not pass through, into NET_BAD.
net_bad_places() {
  local b r
  NET_BAD=() NET_OPEN=()
  for b in "${NET_LINK_LOOK[@]}"; do
    r="$(readlink -m -- "$b")" || return 1
    NET_OPEN+=("$r")
  done
  for b in "${NET_LINK_BAD[@]}" "$RUNNER_TEMP/home-factory-agent" "$RUNNER_TEMP/home-factory-code" "$WORKTREE"; do
    r="$(readlink -m -- "$b")" || return 1
    NET_BAD+=("$r")
  done
}
# No link in the folders "$@" leads, at any hop, to where the accounts write (a relative target and a chain count).
net_tool_links() {
  local links=() i l
  local -A NET_TO=()
  mapfile -d '' -t links < <(bash -c "$NET_RUN" sh "$NET_GONE" -0 "$(printf '%s\n' "$@")" find -P "$@" -maxdepth 1 -type l -printf '%p\0%l\0')
  i=$((${#links[@]} - 1))
  [ "$i" -ge 0 ] && [ "${links[$i]}" = $'FXDONE\n' ] || { echo "::error::the links of the tool folders could not be listed: ${links[*]: -1}"; return 1; }
  unset "links[$i]"
  for ((i = 0; i + 1 < ${#links[@]}; i += 2)); do NET_TO["${links[i]}"]="${links[i + 1]}"; done
  for ((i = 0; i + 1 < ${#links[@]}; i += 2)); do
    l="${links[i]}"
    ! net_path_through "$l" "${NET_BAD[@]}" || { echo "::error::a tool on the PATH is a link to where the network accounts can write: $l"; return 1; }
  done
}
# The folders of the find expression "$@" whose default ACL gives "other" write, a line each: the three permissions and
# the path (escaped as getfacl does). Then FXDONE, or FXFAIL.
net_default_acls() {
  sudo -n bash -c "$NET_RUN" sh "$NET_GONE" -0 "$NET_UNDER" find -P "$@" -exec "$NET_GETFACL" -d -s -p -- {} + |
    awk '/^FXFAIL/ { bad = 1 } bad || $0 == "FXDONE" { print; next } /^# file: / { f = substr($0, 9) } /^other::.w./ { print substr($0, 8, 3) " " f }'
}
# Takes "other" write off the default ACLs of the folders of the find expression "$@", and keeps the rest of them.
net_lock_acls() {
  local list line perm
  list="$(net_default_acls "$@")" || return 1
  [[ "$list" == *FXDONE ]] || { echo "::error::the default ACLs could not be listed: $(head -n 5 <<< "$list" | tr '\n' ' ')"; return 1; }
  [ "$list" != FXDONE ] || return 0
  # -n: the mask stays. A failure here shows in the second listing.
  for perm in rwx rw- -wx -w-; do
    while IFS= read -r line; do
      if [ "${line:0:4}" = "$perm " ]; then printf '%b\0' "${line:4}"; fi
    done <<< "$list" | sudo -n bash -c 'while mapfile -d "" -n 1000 -t p && [ "${#p[@]}" -gt 0 ]; do "$@" "${p[@]}"; done' sh "$NET_SETFACL" -n -m "d:o::${perm/w/-}" -- || true
  done
  list="$(net_default_acls "$@")" || return 1
  [ "$list" = FXDONE ] || { echo "::error::default ACLs still give every account write: $(head -n 5 <<< "$list" | tr '\n' ' ')"; return 1; }
}
# Both ACL tools, by absolute path, run once as the walk runs them. A tool that cannot start fails the way a vanished file
# does, so it is ruled out here.
net_acl_tools() {
  local t
  for t in "$NET_GETFACL" "$NET_SETFACL"; do
    [[ "$t" == /* ]] && sudo -n "$t" --version > /dev/null || { echo "::error::$t does not run under sudo (package acl)"; return 1; }
  done
}
net_lock_tools() {
  local -A mount=()
  local list d r mp type opts me a out n NET_UNDER NET_BAD NET_OPEN
  local -A seen=() NET_TO=()
  local skip=("${NET_LOCK_SKIP[@]}" "$RUNNER_TEMP/home-factory-agent" "$RUNNER_TEMP/home-factory-code" "$WORKTREE")
  local roots=("${NET_LOCK_ROOTS[@]}") prune=() at=() dirs=()
  net_acl_tools || return 1
  net_bad_places || return 1
  # bash reads an empty entry (a colon at either end, or "::") as the current directory: the work tree.
  for n in PATH FACTORY_TRUSTED_PATH FACTORY_STACK_PATH FACTORY_TOOL_DIRS; do
    d="${!n:-}"
    if [ -n "$d" ] && [[ ":$d:" == *::* ]]; then echo "::error::$n has an empty entry, which is read as the current directory"; return 1; fi
  done
  # A tool folder where the accounts may write could not be closed: refused. (A missing one outside is closed from above.)
  IFS=: read -r -a list <<< "$(net_tool_folders)"
  for d in "${list[@]}"; do
    # The joined string has empty parts where a variable is unset.
    [ -n "$d" ] || continue
    [[ "$d" == /* ]] || { echo "::error::a folder on the PATH is not absolute: $d"; return 1; }
    r="$(readlink -m -- "$d")" || return 1
    if net_within "$r" "${skip[@]}" || net_path_through "$d" "${NET_BAD[@]}"; then echo "::error::a folder on the PATH lies where the network accounts can write: $d"; return 1; fi
    if [ -d "$r" ] && [ -z "${seen[$r]+x}" ]; then seen[$r]=1; dirs+=("$r"); fi
  done
  [ "${#dirs[@]}" -gt 0 ] || { echo "::error::no tool folder was found on the PATH"; return 1; }
  net_tool_links "${dirs[@]}" || return 1
  # Every other disk (/mnt, /opt, ...); the last line of a mount point is the one in force.
  while read -r _ mp type opts _; do
    printf -v mp '%b' "$mp"
    case "$type" in
      proc | sysfs | devtmpfs | devpts | cgroup | cgroup2 | securityfs | debugfs | tracefs | mqueue | hugetlbfs | pstore | bpf | fusectl | configfs | autofs | binfmt_misc | rpc_pipefs | nsfs | efivarfs) mount[$mp]=skip ;;
      *) if [[ ",$opts," == *,ro,* ]]; then mount[$mp]=skip; else mount[$mp]=look; fi ;;
    esac
  done < "$NET_MOUNTS" || return 1
  for mp in "${!mount[@]}"; do
    [ "$mp" != / ] || continue
    ! net_within "$mp" "${skip[@]}" || continue
    if [ "${mount[$mp]}" = skip ]; then skip+=("$mp"); elif [ -d "$mp" ]; then roots+=("$mp"); fi
  done
  for d in "${skip[@]}"; do prune+=(-path "$d" -o); done
  NET_UNDER="$(printf '%s\n' "${roots[@]}")"
  at=("${roots[@]}" -xdev -ignore_readdir_race \( "${prune[@]}" -false \) -prune -o ! -type l ! -type s ! -type b ! -type c)
  net_lock_acls "${at[@]}" -type d || return 1
  me="$(id -un)"
  # Its exit status says nothing that the three looks below do not.
  sudo -n find -P "${at[@]}" -perm -o=w \( -user "$NET_LOCK_FROM" -exec chown -h -- "$me" {} + -o -true \) -exec chmod o-w -- {} + || true
  # As root: also what an account can reach by name in a folder it cannot list.
  out="$(sudo -n bash -c "$NET_RUN" sh "$NET_GONE" 5 "$NET_UNDER" find -P "${at[@]}" -perm -o=w -print)" || return 1
  [ "$out" = FXDONE ] || { echo "::error::still writable by every account: $(tr '\n' ' ' <<< "$out")"; return 1; }
  # As each account (-writable asks access(2), so ACLs count), after a check that it is in no other group.
  for a in factory-code factory-agent; do
    out="$(sudo -n -u "$a" -- bash -c 'g="$(id -Gn)"; [ "$g" = "$1" ] || { echo "groups: $g"; exit 0; }; shift; exec bash -c "$@"' sh "$a" "$NET_RUN" sh "$NET_GONE|Permission denied" 5 "$NET_UNDER" find -P "${at[@]}" -writable -print)" || return 1
    [ "$out" = FXDONE ] || { echo "::error::the account $a is in another group or can still write: $(tr '\n' ' ' <<< "$out")"; return 1; }
  done
}
net_setup_run() {
  local m="$1" u h hosts
  mkdir -p -- "$NETD" && chmod 755 "$NETD" || return 1
  printf '%s\n' "$m" > "$NETD/mode" || return 1
  : > "$NETD/deps" && : > "$NETD/tests" || return 1
  read -r -a hosts <<< "${FACTORY_NET_DEPS:-}"
  for h in "${hosts[@]}"; do [[ "$h" =~ ^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$ ]] || return 1; printf '%s\n' "$h" >> "$NETD/deps"; done
  read -r -a hosts <<< "${FACTORY_NET_TESTS:-}"
  for h in "${hosts[@]}"; do [[ "$h" =~ ^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$ ]] || return 1; printf '%s\n' "$h" >> "$NETD/tests"; done
  : > "$NETD/agent" || return 1
  read -r -a hosts <<< "${FACTORY_NET_AGENT:-}"
  for h in "${hosts[@]}"; do [[ "$h" =~ ^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$ ]] || return 1; printf '%s\n' "$h" >> "$NETD/agent"; done
  for u in factory-agent factory-code; do
    sudo -n useradd -m -d "$RUNNER_TEMP/home-$u" -s /usr/sbin/nologin "$u" || return 1
    sudo -n chmod 700 "$RUNNER_TEMP/home-$u" || return 1
    # No cron or at job for the accounts (one would outlive the step that started it).
    sudo -n tee -a /etc/cron.deny <<< "$u" > /dev/null || return 1
    sudo -n tee -a /etc/at.deny <<< "$u" > /dev/null || return 1
  done
  # The one grant the accounts need to reach the work tree and the tools (N4); execute only, nothing readable.
  sudo -n chmod o+x "$NET_RHOME" || return 1
  # Before any code of the pull request runs.
  net_lock_tools || return 1
  net_close || return 1
  net_rules iptables "$m" || return 1
  net_rules ip6tables "$m" || return 1
  net_phase none || return 1
  net_agent_phase || return 1
  net_proxy_start || return 1
}
# The set-up step: accounts, rules, proxy. Any failure stops before repository code, and says so.
net_setup() {
  export FACTORY_NET=on
  case "${FACTORY_NET_MODE:-}" in report | enforce) ;; *) echo "::error::FACTORY_NET_MODE is not report or enforce"; net_stop ;; esac
  local rc=0
  net_no_submodules tgit HEAD || rc=$?
  if [ "$rc" -eq 1 ]; then echo "::error::the factory does not support submodules while the network limit is on"; comment "Factory stopped: the branch holds a git submodule (a gitlink). The factory does not support submodules while the network limit is on. Remove it, or set network.mode to off."; exit 1; fi
  [ "$rc" -eq 0 ] || net_stop
  net_keep || net_stop
  net_setup_run "$FACTORY_NET_MODE" || net_stop
  { echo "FACTORY_NET=on"; echo "FACTORY_NET_MODE=$FACTORY_NET_MODE"; } >> "$GITHUB_ENV" || net_stop
}
net_resume
