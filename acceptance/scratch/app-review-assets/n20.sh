ROW=N20; source "$RUNNER_TEMP/fx/prelude.sh"; source "$RUNNER_TEMP/fx/lib.sh"
echo "N20 tree: $(find . | wc -l) entries, $(du -sh . | cut -f1); node_modules $([ -d node_modules ] && echo there || echo MISSING)"
ln -s /etc/hostname fx-link
open_review
time net_agent_begin ai-review; echo "N20 net_agent_begin done; REVIEW_AS words ${#REVIEW_AS[@]}, copy $REVIEW_COPY"
[ -n "$REVIEW_COPY" ] || exit 1
echo "N20 copy size $(sudo -n -u factory-code -- du -sh "$REVIEW_COPY" | cut -f1), $(sudo -n -u factory-code -- find "$REVIEW_COPY" | wc -l) entries; .git $(sudo -n test -e "$REVIEW_COPY/.git" && echo THERE || echo absent), factory-work $(sudo -n test -e "$REVIEW_COPY/factory-work" && echo THERE || echo absent)"
echo "N20 link in the copy: $(sudo -n stat -c '%F %N owner %U' "$REVIEW_COPY/fx-link")"
time review_e2e; echo "N20 app started=$REVIEW_APP_STARTED"
echo "--- processes of the app's account"; ps -u factory-code -o user:14,pid,sid,args | cut -c1-150
P=$(pgrep -u factory-code -f 'wrangler' | head -1); echo "N20 cwd of an app process: $(sudo -n readlink "/proc/$P/cwd")"
FX review http GET / > "$RUNNER_TEMP/http.out" 2>&1; echo "N20 review http GET / exit $?: $(head -1 "$RUNNER_TEMP/http.out"); $(grep -o '<title>[^<]*' "$RUNNER_TEMP/http.out" | head -1)"
# N25: the listening sockets while claude --version runs in a loop and a screenshot is taken.
sudo -n ss -Hltnp | awk '{print $4, $6}' | sort -u > "$RUNNER_TEMP/ss.before"
( while [ ! -e "$RUNNER_TEMP/ss.stop" ]; do sudo -n ss -Hltnp | awk '{print $4, $6}'; sleep 0.1; done > "$RUNNER_TEMP/ss.all" ) & SS=$!
( for i in 1 2 3 4 5 6 7 8; do reviewer claude --version; done > "$RUNNER_TEMP/cv.out" 2>&1 ) & CV=$!
FX review screenshot / 1; echo "N20 review screenshot exit $?"
wait "$CV"; touch "$RUNNER_TEMP/ss.stop"; wait "$SS"
file factory-work/e2e/review-e2e-1.png; stat -c 'N20 PNG %s bytes owner %U' factory-work/e2e/review-e2e-1.png
echo "N25 claude --version: $(sort "$RUNNER_TEMP/cv.out" | uniq -c | tr '\n' ';')"
echo "N25 samples $(wc -l < "$RUNNER_TEMP/ss.all") lines; every listener seen (address, process):"; sed -E 's/fd=[0-9]+//g' "$RUNNER_TEMP/ss.all" | sort | uniq -c
echo "N25 pids and their users:"; for p in $(grep -o 'pid=[0-9]*' "$RUNNER_TEMP/ss.all" | cut -d= -f2 | sort -u); do echo "  $p $(ps -o user:14=,args= -p "$p" 2> /dev/null | cut -c1-140 || true)"; done
echo "--- review-log"; cat "$RD/review-log.jsonl"
echo "--- app.log"; tail -25 factory-work/e2e/app.log
echo "--- proxy.log"; grep -v "allowed registry.npmjs.org" "$NETD/proxy.log"
close_review
