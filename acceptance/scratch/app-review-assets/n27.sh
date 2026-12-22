# N27, after the shipped set-up and deps steps: the later uses, and what the accounts can still write elsewhere.
set +e +o pipefail
echo "N27 step PATH (runner's): $FXORIG"
echo "N27 runner's user: git $(git --version); node $(node -v); claude $(claude --version 2>&1 | head -1) at $(command -v claude)"
for p in "$FXORIG" "$FACTORY_STACK_PATH"; do
  echo "N27 npm at $(PATH="$p" command -v npm), prefix $(PATH="$p" npm prefix -g)"
  PATH="$p" npm install -g is-number@7.0.0 2>&1 | tail -2; echo "N27 npm install -g exit ${PIPESTATUS[0]}; $(PATH="$p" npm ls -g --depth 0 2>&1 | grep is-number)"
done
echo "N27 umask of a step: $(umask); of the accounts: $(sudo -n -u factory-code -- sh -c umask) $(sudo -n -u factory-agent -- sh -c umask)"
echo "N27 written by npm install -g: $(find "$(dirname "$FACTORY_NODE")/../lib/node_modules/is-number" -printf '%M %u %f; ')"
# The package written after the lock: can an account write any of it (by access and by trying), in each global folder it went to?
for p in "$FXORIG" "$FACTORY_STACK_PATH"; do
  m="$(PATH="$p" npm root -g)/is-number"
  echo "N27 later package $m: $(find "$m" | wc -l) paths, with other-write $(find "$m" -perm -o=w | wc -l); folder $(stat -c '%U %a' "$m")"
  for a in factory-code factory-agent; do
    echo "N27 later package, $a: reads $(sudo -n -u "$a" -- cat "$m/package.json" 2> /dev/null | wc -c) bytes; writable $(sudo -n -u "$a" -- find "$m" -writable 2> /dev/null | wc -l); append $(sudo -n -u "$a" -- sh -c ': >> "$1/index.js"' sh "$m" 2>&1 | tail -c 60); create $(sudo -n -u "$a" -- sh -c ': > "$1/fxnew"' sh "$m" 2>&1 | tail -c 60); fxnew there: $([ -e "$m/fxnew" ] && echo YES || echo no)"
  done
done
# Control for the default ACLs: what a new file and folder of the runner's user get in the folders that had an open default ACL.
for d in /opt/hostedtoolcache /opt/pipx_bin /usr/local/bin; do
  if mkdir "$d/fxd" 2> /dev/null; then : > "$d/fxd/f"; echo "N27 new in $d: $(stat -c '%A' "$d/fxd") $(stat -c '%A' "$d/fxd/f")"; rm -r "$d/fxd"; else echo "N27 new in $d: the runner's user cannot"; fi
done
W() { if [ -w "$1" ]; then echo yes; else echo no; fi; }
for d in "${FACTORY_TOOL_DIRS%%:*}" "$(dirname "$FACTORY_NODE")"; do echo "N27 runner's user can write $d: $(W "$d") ($(stat -c '%U %a' "$d"))"; done
for a in factory-code factory-agent; do
  echo "N27 $a runs tools: $(sudo -n -u "$a" -- env HOME="$RUNNER_TEMP/home-$a" PATH="$FACTORY_STACK_PATH" sh -c 'cd /; git --version; node -v; claude --version' 2>&1 | tr '\n' ';')"
  # Elsewhere: folders and files outside the row's list that the account can still write.
  sudo -n -u "$a" -- find -P /opt /usr /etc /var/lib /home/runner -xdev ! -type l ! \( -type d -perm -1000 \) -writable -print 2> /dev/null > "$RUNNER_TEMP/n27/left-$a"
  echo "N27 $a can still write outside: $(wc -l < "$RUNNER_TEMP/n27/left-$a") paths; by folder:"
  cut -d/ -f1-4 "$RUNNER_TEMP/n27/left-$a" | sort | uniq -c | sort -rn | head -40 | sed "s/^/N27 $a left | /"
done
# Programs the PATH leads to whose real file, or folder, the accounts can still write.
echo "N27 programs of the PATH that lead to a writable file or folder:"
tr ':' '\n' <<< "$FXORIG:$FACTORY_STACK_PATH" | awk '!s[$0]++' | while IFS= read -r d; do find -L "$d" -maxdepth 1 -type f -perm /111 -print0 2> /dev/null; done | xargs -0 readlink -f | sort -u > "$RUNNER_TEMP/n27/progs"
sudo -n -u factory-code -- sh -c 'while IFS= read -r p; do if [ -w "$p" ]; then echo "file $p"; elif [ -w "${p%/*}" ]; then echo "folder $p"; fi; done' < "$RUNNER_TEMP/n27/progs" | head -40 | sed 's/^/N27 prog | /'
echo "N27 program real folders with writable content: $(sed 's#/[^/]*$##' "$RUNNER_TEMP/n27/progs" | sort -u | while IFS= read -r d; do n="$(grep -c "^$d/" "$RUNNER_TEMP/n27/left-factory-code")"; [ "$n" = 0 ] || printf '%s=%s; ' "$d" "$n"; done)"
# The case that counts for the later steps: an env or bash planted in any folder of the runner's PATH, tried in every one.
for a in factory-code factory-agent; do
  sudo -n -u "$a" -- /usr/bin/bash -c '
    IFS=: read -r -a l <<< "$1"; n=0; hit=0
    for d in "${l[@]}"; do for t in env bash; do
      n=$((n + 1))
      [ ! -e "$d/$t" ] || [ -w "$d/$t" ] || continue
      if mkdir -p "$d" 2> /dev/null && printf "#!/bin/sh\necho \"FXPLANT $t ran as \$(/usr/bin/id -un)\" >&2\nexec /usr/bin/$t \"\$@\"\n" 2> /dev/null > "$d/$t"; then chmod 755 "$d/$t"; hit=$((hit + 1)); echo "N27 PLANTED $d/$t"; fi
    done; done; echo "N27 $(id -un): plants tried $n, planted $hit"' sh "$FXORIG" 2>&1
done
echo "N27 other tools as the runner's user: $(python3 --version 2>&1); $(PATH="$FXORIG" pip --version 2>&1 | head -1); $(PATH="$FXORIG" pipx --version 2>&1 | head -1)"
python3 -m venv "$RUNNER_TEMP/venv" && "$RUNNER_TEMP/venv/bin/pip" install -q six 2>&1 | tail -2; echo "N27 venv and pip install exit ${PIPESTATUS[0]}; $("$RUNNER_TEMP/venv/bin/python" -c 'import six; print("six", six.__version__)' 2>&1)"
PATH="$FXORIG" pipx install -q pycowsay 2>&1 | tail -2; echo "N27 pipx install exit ${PIPESTATUS[0]}"
sudo -n apt-get --version | head -1
# The factory's own test run as factory-code after the lock (the install was the deps step).
source "$RUNNER_TEMP/fx/prelude.sh"; set +e +o pipefail
tests() {
  out_dir || echo "N27 no out dir"
  net_begin tests; echo "N27 $1: run-tests words: ${NET_ARGS[*]}"
  t0=$(date +%s)
  ( unset GH_TOKEN GITHUB_TOKEN; tcli run-tests "${NET_ARGS[@]}" --change "$ID" --evidence-dir "$OUT_DIR" --config "$FACTORY_CONFIG" < /dev/null ) 2>&1 | tail -5; rc=${PIPESTATUS[0]}
  echo "N27 $1: run-tests exit $rc after $(($(date +%s) - t0)) s; $(tr -d '\n' < "$OUT_DIR/$ID/test-result.json" 2>&1 | head -c 600)"
  grep -aE 'Test Files|Tests  |problems? \(|: error TS|^/.*\.(ts|js|mjs|cjs|tsx)$|  error  |EACCES|EPERM|ermission denied' "$OUT_DIR/$ID/test-output.txt" | head -40 | sed "s/^/N27 $1 out | /"
  net_end; echo "N27 $1: net_end exit $?"
}
tests "tree as it is"
# The scratch files are no part of the app, and its linter reads every file.
if [ -d acceptance/scratch ]; then
  mv scratch-assets "$RUNNER_TEMP/scratch-assets.away"; mv acceptance/scratch "$RUNNER_TEMP/scratch.away"
  tests "without the scratch files"
fi
exit 0
