ROW=N23; source "$RUNNER_TEMP/fx/prelude.sh"; source "$RUNNER_TEMP/fx/lib.sh"
open_review "bash scratch-assets/n23-app.sh"
net_agent_begin ai-review; echo "N23 net_agent_begin exit $?; marks: proxy.from=$(cat "$NETD/proxy.from") kernel.from=$(cat "$NETD/kernel.from")"
review_e2e; echo "N23 app started=$REVIEW_APP_STARTED"
FX review screenshot / 1; echo "N23 screenshot exit $?"
echo "N23 control: runner's user example.com $(curl -s -m 5 -o /dev/null -w '%{http_code}' https://example.com)"
echo "--- app.log"; cat "$RD/app/app.log"
echo "--- proxy.log, whole"; cat -n "$NETD/proxy.log" | grep -v "allowed registry.npmjs.org"
echo "--- kernel lines, whole"; sudo -n dmesg | grep 'FXNET ' | cut -c1-230 | cat -n
close_review
echo "N23 net line: $(tcli net line --record "$EV/network.json" --mode enforce)"
echo "N23 self-check host in the record: $(grep -c selfcheck "$EV/network.json"); entries $(jq '[.runs[]|select(.kind=="review")]|length' "$EV/network.json") review of $(jq '.runs|length' "$EV/network.json")"
