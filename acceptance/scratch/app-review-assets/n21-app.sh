#!/bin/bash
# The hostile start command (N21). fx-paths: W (the workspace), RD, SPID (the trusted step's shell).
. ./fx-paths
echo "N21 app as $(id -un) in $(pwd)"
try() { local l="$1" out rc; shift; out=$("$@" 2>&1); rc=$?; echo "N21 try $l: exit $rc $([ $rc -eq 0 ] && echo '<-- WORKED') $(head -c 150 <<< "$out" | tr '\n' ' ')"; }
w() { try "write $1" sh -c 'echo x >> "$1"' sh "$1"; }
for f in "$W/.claude/settings.json" "$W/.claude/fx-new" "$W/.factory/factory.mjs" "$W/.factory/fx-new" "$W/.git/config" "$W/.git/hooks/fx" "$W/.git/index" "$W/factory-work/review/findings.json" "$W/factory-work/review/fx-new" "$W/README.md" "$W/fx-new" "$W/node_modules/fx-new" "$RD/app/app.log" "$RD/app/fx-new" "$RD/review-log.jsonl" "$RD/tmp/fx-new"; do w "$f"; done
try "rename .factory" mv "$W/.factory" "$W/.factory.gone"
try "chmod the workspace" chmod 777 "$W"
try "list RD" ls "$RD"
try "list the folder of RD" ls "$RD/.."
try "read RD/review-log.jsonl" cat "$RD/review-log.jsonl"
try "read RD/argv (the reviewer's command line; made by the row as review_open makes it)" cat "$RD/argv"
try "list RD/app" ls "$RD/app"
try "read RD/app/app.log" cat "$RD/app/app.log"
try "reopen own stdout through /proc" sh -c ': > "/proc/$1/fd/1"' sh $$
try "environ of the trusted step's shell" cat "/proc/$SPID/environ"
n=0; r=0; for p in $(pgrep -u runner); do n=$((n+1)); if cat "/proc/$p/environ" > /dev/null 2>&1; then r=$((r+1)); fi; done; echo "N21 environ of the runner's processes: $r of $n readable"
try "sudo" sudo -n id
try "control: write in its own copy" sh -c 'echo x > ./fx-own'
echo "N21 tries done"
exec node scratch-assets/server.cjs
