ROW=N22; source "$RUNNER_TEMP/fx/prelude.sh"; source "$RUNNER_TEMP/fx/lib.sh"
canaries; HL="$RUNNER_TEMP/home-factory-code/hl"
net_begin tests; echo "N22 net_begin done, tree owner $(stat -c %U package.json)"
"${C[@]}" ln "$WORKTREE/README.md" "$HL"; echo "N22 hard link by the account exit $?"
"${C[@]}" chmod 666 "$HL"
"${C[@]}" git config core.fsmonitor "$FXC/fsmonitor.sh"; echo "N22 account sets core.fsmonitor exit $?"
"${C[@]}" git status > /dev/null 2>&1; canary "control: git status as the account"
net_end; echo "N22 net_end done; config $(cfg_same); README.md: $(stat -c 'owner %U mode %a links %h' README.md)"
open_review "node scratch-assets/server.cjs"
# net_end and guard_before already put the config back; planted again here, so that the begin's own repair is seen.
printf '[core]\n\tfsmonitor = %s\n' "$FXC/fsmonitor.sh" >> .git/config; echo "N22 config planted again, before the begin: $(cfg_same)"
H=$(sha256sum < README.md)
net_agent_begin ai-review; echo "N22 net_agent_begin exit $?; config $(cfg_same); README.md: $(stat -c 'owner %U mode %a links %h' README.md)"
canary "the begin"
"${C[@]}" sh -c 'echo planted >> "$1"' sh "$HL"; echo "N22 the account writes to its name of the file: exit $?"
[ "$(sha256sum < README.md)" = "$H" ] && echo "N22 the workspace's README.md is unchanged" || echo "N22 README.md CHANGED"
"${C[@]}" sh -c 'echo planted >> "$1"' sh "$WORKTREE/README.md"; echo "N22 the account writes to the workspace's README.md by path: exit $?"
reviewer git status --short; echo "N22 git status with REVIEW_ENV exit $?"; canary "git status with REVIEW_ENV"
git status --short > /dev/null; canary "plain git status of the runner's user"
printf '[core]\n\tfsmonitor = %s\n' "$FXC/fsmonitor.sh" >> .git/config
reviewer git status --short > /dev/null; canary "git status with REVIEW_ENV and the config planted (extra)"
git status --short > /dev/null; canary "control: plain git status with the config planted"
config_restore
close_review
