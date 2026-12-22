ROW=N21; source "$RUNNER_TEMP/fx/prelude.sh"; source "$RUNNER_TEMP/fx/lib.sh"
printf 'W=%q\nRD=%q\nSPID=%s\n' "$WORKTREE" "$RUNS/review-1" "$$" > fx-paths
open_review "bash scratch-assets/n21-app.sh"
S() { sha256sum .claude/settings.json .factory/factory.mjs .git/config .git/index factory-work/review/findings.json README.md; }
printf 'made by the row\0' > "$RD/argv"; stat -c 'N21 %n mode %a owner %U' "$RUNS" "$RD" "$RD/argv" "$RD/review-log.jsonl"
net_agent_begin ai-review; echo "N21 net_agent_begin exit $?"
S > "$RUNNER_TEMP/s1"
review_e2e; echo "N21 app started=$REVIEW_APP_STARTED $REVIEW_START_FINDING"
echo "--- app.log"; cat "$RD/app/app.log"
echo "N21 app alive: $(pgrep -u factory-code -a | tr '\n' ';' | cut -c1-200)"
echo "N21 find ... ! -type l ( -user factory-code -o -perm /022 ): [$(sudo -n find "$WORKTREE" -xdev ! -type l \( -user factory-code -o -perm /022 \) | head -20 | tr '\n' ' ')]"
S | diff - "$RUNNER_TEMP/s1" && echo "N21 the six target files are unchanged"
echo "N21 new names in the workspace: [$(sudo -n find "$WORKTREE" "$RD" -name 'fx-new' -o -name '.factory.gone' | tr '\n' ' ')]"
FX review http GET / 2>&1 | head -1
close_review
