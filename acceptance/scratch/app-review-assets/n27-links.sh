# N27: does the lock's `readlink -e` (all links of the PATH folders in one call) answer for every link?
set +e +o pipefail
echo "N27L $(. /etc/os-release; echo "$PRETTY_NAME"); readlink: $(readlink --version | head -1) at $(readlink -f "$(command -v readlink)")"
links=(); while IFS= read -r -d '' l; do links+=("$l"); done < <(find -P /usr/local/bin /usr/bin /usr/sbin "${FACTORY_NODE%/*}" -maxdepth 1 -type l -print0)
n=0; dead=(); for l in "${links[@]}"; do if readlink -e -- "$l" > /dev/null 2>&1; then n=$((n + 1)); else dead+=("$l"); fi; done
echo "N27L links ${#links[@]}; one call each: $n resolve, ${#dead[@]} dangling: ${dead[*]:0:8}"
echo "N27L all in one call: $(readlink -e -z -- "${links[@]}" 2> "$RUNNER_TEMP/rl" | tr -cd '\0' | wc -c) answers, exit ${PIPESTATUS[0]}, stderr: $(head -c 300 "$RUNNER_TEMP/rl")"
echo "N27L control: $(readlink -e -z -- /usr/bin/env /nonexistent/x /usr/bin/git | tr '\0' ';')"
for c in mvn ant java swift pwsh google-chrome dotnet; do
  p="$(command -v "$c")" || { echo "N27L $c: not installed"; continue; }
  r="$(readlink -f "$p")"; d="${r%/*}"
  echo "N27L $c: $p -> $r ($(stat -c '%U %a' "$r")); factory-code can write $(sudo -n -u factory-code -- find -P "$d" ! -type l -writable 2> /dev/null | wc -l) paths in $d"
done
