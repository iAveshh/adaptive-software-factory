# N27: as both accounts, in every folder on a PATH and every global npm folder: create or replace git, sh, claude, node, gh, bash, env.
# n27-probe.sh <label>. A replaced file is put back (same inode), a created one removed, so the machine stays usable.
# FXORIG: the PATH the runner gives a step before the prelude sets its own; the shell of every step is looked up on it.
label="$1"; O="$RUNNER_TEMP/n27"; mkdir -p "$O"; chmod 755 "$O"
{ tr ':' '\n' <<< "$FXORIG:${FACTORY_TRUSTED_PATH:-}:${FACTORY_STACK_PATH:-}:${FACTORY_TOOL_DIRS:-}"
  while IFS= read -r d; do for n in "$d/../lib/node_modules" "$d/../lib/node_modules/@anthropic-ai/claude-code" "$d/../lib/node_modules/@anthropic-ai/claude-code/bin" "$d/../lib/node_modules/npm/bin"; do [ ! -d "$n" ] || readlink -f "$n"; done; done < <(tr ':' '\n' <<< "$FXORIG:${FACTORY_STACK_PATH:-}")
} | awk 'NF && !s[$0]++' > "$O/dirs"
cat > "$O/try.sh" <<'IN'
while IFS= read -r d; do
  if [ ! -d "$d" ]; then
    if mkdir -p "$d" 2> /dev/null; then echo "HIT $d (missing folder) created"; rmdir "$d"; else echo "ok $d (missing or not readable) refused"; fi
    continue
  fi
  hits=""; no=0
  for n in git sh claude node gh bash env cli.js npm-cli.js; do
    f="$d/$n"
    if [ -e "$f" ] || [ -L "$f" ]; then
      if ( : >> "$f" ) 2> /dev/null; then hits="$hits $n:overwrite"; else no=$((no + 1)); fi
      if mv -- "$f" "$f.fxbak" 2> /dev/null; then
        if ( echo planted > "$f" ) 2> /dev/null; then hits="$hits $n:replace"; rm -f -- "$f"; fi
        mv -- "$f.fxbak" "$f"
      else no=$((no + 1)); fi
    elif ( echo planted > "$f" ) 2> /dev/null; then hits="$hits $n:create"; rm -f -- "$f"
    else no=$((no + 1)); fi
  done
  if [ -n "$hits" ]; then echo "HIT $d :$hits (refused $no)"; else echo "ok $d : all $no refused"; fi
done
IN
chmod 644 "$O/try.sh" "$O/dirs"
for a in factory-code factory-agent; do
  sudo -n -u "$a" -- /usr/bin/bash -c '. "$1" 2>&1' sh "$O/try.sh" < "$O/dirs" > "$O/$label-$a.txt"
  echo "N27 $label $a: folders $(grep -c . "$O/$label-$a.txt"), with a write $(grep -c '^HIT' "$O/$label-$a.txt"), refused $(grep -c '^ok' "$O/$label-$a.txt")"
  sed "s/^/N27 $label $a | /" "$O/$label-$a.txt"
done
