# N27, after the shipped set-up and deps steps: the later uses, and what the accounts can still write elsewhere.
set +e +o pipefail
echo "N27 step PATH (runner's): $FXORIG"
echo "N27 runner's user: git $(git --version); node $(node -v); claude $(claude --version 2>&1 | head -1) at $(command -v claude)"
for p in "$FXORIG" "$FACTORY_STACK_PATH"; do
  echo "N27 npm at $(PATH="$p" command -v npm), prefix $(PATH="$p" npm prefix -g)"
  PATH="$p" npm install -g is-number@7.0.0 2>&1 | tail -2; echo "N27 npm install -g exit ${PIPESTATUS[0]}; $(PATH="$p" npm ls -g --depth 0 2>&1 | grep is-number)"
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
# The case that counts for the later steps: a bash or env planted in a folder of the runner's PATH that comes before /usr/bin.
sudo -n -u factory-code -- /usr/bin/bash -c '
  IFS=: read -r -a l <<< "$1"
  for d in "${l[@]}"; do
    case "$d" in /usr/bin | /bin) echo "N27 reached $d: no folder before it took a planted env"; exit ;; esac
    if [ -d "$d" ] && [ ! -e "$d/env" ] && printf "#!/bin/sh\necho \"FXPLANT env ran as \$(/usr/bin/id -un)\"\nexec /usr/bin/env \"\$@\"\n" 2> /dev/null > "$d/env"; then chmod 755 "$d/env"; echo "N27 planted $d/env"; exit; fi
  done' sh "$FXORIG" 2>&1
