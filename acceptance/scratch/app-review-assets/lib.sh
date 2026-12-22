# Sourced by every row after the shipped prelude: what run_harness does around the reviewer, without its checks of a factory/<id> branch.
set +e +o pipefail
FXC=/tmp/fxc
C=(sudo -n -u factory-code -- env HOME="$RUNNER_TEMP/home-factory-code" PATH="$PATH")
canaries() {
  mkdir -p "$FXC"; chmod 777 "$FXC"; : > "$FXC/log"; chmod 666 "$FXC/log"
  local n
  for n in fsmonitor filter sub-fsmonitor sub-filter hook; do
    printf '#!/bin/bash\necho "%s ran as $(id -un)" >> %s/log\ncase "%s" in *filter) cat ;; esac\nexit 0\n' "$n" "$FXC" "$n" > "$FXC/$n.sh"; chmod 755 "$FXC/$n.sh"
  done
}
canary() { echo "$ROW canary after $1: $(if [ -s "$FXC/log" ]; then sort "$FXC/log" | uniq -c | tr -s ' ' | tr '\n' ';'; else echo 'nothing ran'; fi)"; : > "$FXC/log"; }
cfg_same() { if [ ! -L "$GITDIR/config" ] && [ "$(cat "$GITDIR/config"; echo x)" = "$SNAP_CFG" ]; then echo "equals the snapshot"; else echo "DIFFERS from the snapshot"; fi; }
# open_review [start command] [e2e command]: guard_before (locks the protected paths), factory-work/, RD, REVIEW_TREE. The
# commands go into the work tree's factory.yaml, which `review e2e` reads.
open_review() {
  tcli evidence init --change "$ID" --tier low --config "$FACTORY_CONFIG" > /dev/null; echo "$ROW evidence init exit $?"
  guard_before; echo "$ROW guard_before exit $?"
  rm -rf factory-work; mkdir -p factory-work/review; printf '*\n' > factory-work/.gitignore; printf '{"findings":[]}\n' > factory-work/review/findings.json
  RD="$RUNS/review-1"; rm -rf -- "$RD"; mkdir -p -- "$RD"; chmod 700 -- "$RD"; : > "$RD/review-log.jsonl"; export FACTORY_REVIEW_LOG="$RD/review-log.jsonl"
  if [ -n "${1:-}" ]; then
    chmod u+w factory.yaml
    sed -i "s|^    start: .*|    start: $1${2:+\\n    command: $2}|" factory.yaml; sed -n '/^  e2e:/,/^  rules:/p' factory.yaml
    chmod a-w factory.yaml
  fi
  REVIEW_TREE="$(tree_sig)"; echo "$ROW tree_sig $REVIEW_TREE"
}
# The reviewer's command words, as run_harness starts them.
reviewer() { setsid timeout -k 30 300 env -u GH_TOKEN -u GITHUB_TOKEN GIT_CONFIG_GLOBAL=/dev/null "${REVIEW_ENV[@]}" "$@"; }
FX() { reviewer node .factory/factory.mjs "$@"; }
close_review() {
  local copy="$REVIEW_COPY"
  net_agent_end ai-review; echo "$ROW net_agent_end exit $?"
  echo "$ROW after the end: pgrep -u factory-code [$(pgrep -u factory-code | tr '\n' ' ')]; copy $(sudo -n test -e "$copy" && echo STILL THERE || echo gone)"
  chmod_protected u+w && LOCKED=""
  review_check; echo "$ROW review_check: tamper=[${REVIEW_TAMPER}]"
  net_review_report; echo "$ROW net_review_report exit $?"
  echo "$ROW network.json: $(cat "$EV/network.json" 2>&1)"
}
