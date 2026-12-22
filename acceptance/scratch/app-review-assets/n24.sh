ROW=N24; source "$RUNNER_TEMP/fx/prelude-cmd.sh"; source "$RUNNER_TEMP/fx/lib.sh"
echo "N24 use_pty in sudoers: [$(sudo -n grep -rnE 'use_pty' /etc/sudoers /etc/sudoers.d 2>&1 | tr '\n' ';')]"; sudo -n sudo -V | grep -iE '^Sudo version|pty|pseudo'
open_review "bash scratch-assets/n24-app.sh" "bash scratch-assets/n24-cmd.sh"
# The command's limit is 300 s in the CLI; 8 s in this scratch copy.
T2="$(mktemp -d "$RUNNER_TEMP/factory-trusted.XXXXXX")"; sed 's/CHECK_TIMEOUT_MS = 3e5;/CHECK_TIMEOUT_MS = 8e3;/' "$TDIR/factory-trusted.mjs" > "$T2/factory-trusted.mjs"; echo "N24 lines changed in the CLI copy: $(diff "$TDIR/factory-trusted.mjs" "$T2/factory-trusted.mjs" | grep -c '^>')"
cp "$TDIR/factory.yaml" "$T2/"; chmod 444 "$T2"/*; chmod 555 "$T2"; TDIR="$T2"
net_agent_begin ai-review; echo "N24 net_agent_begin exit $?"; [ -n "$REVIEW_COPY" ] || exit 1
PS() { ps -eo user:14,pid,ppid,pgid,sid,tty,args | grep -E '[s]leep [89]0[0-9]|[s]erver.js|[n]24-|[e]2e (start|command)' | cut -c1-230; }
( for i in $(seq 1 200); do if pgrep -u factory-code -f 'sleep 803' > /dev/null; then sleep 1; PS > "$RUNNER_TEMP/ps.during"; break; fi; sleep 0.2; done ) &
S=$(date +%s); review_e2e; echo "N24 review_e2e (start and command) took $(( $(date +%s)-S ))s; app started=$REVIEW_APP_STARTED"
echo "--- while the command ran"; cat "$RUNNER_TEMP/ps.during"
echo "--- after the command timed out"; PS
for n in 801 802 803 901 902 903; do echo "N24 after the command, sleep $n: $(pgrep -u factory-code -f "sleep $n" > /dev/null && echo alive || echo dead)"; done
FX review http GET / 2>&1 | head -1
echo "--- command.txt"; cat "$RD/app/command.txt"
close_review
