# N27: the whole machine, seen from outside the lock's own find: what each account can write anywhere, on every mount. n27-machine.sh <before|after>.
set +e +o pipefail
label="$1"; O="$RUNNER_TEMP/n27m"; mkdir -p "$O"
echo "N27M find: $(find --version | head -1); mounts: $(awk '$3 !~ /^(proc|sysfs|cgroup2?|devpts|mqueue|hugetlbfs|debugfs|tracefs|securityfs|configfs|fusectl|pstore|bpf|autofs|binfmt_misc|efivarfs)$/ {printf "%s(%s,%s) ", $2, $3, substr($4, 1, 2)}' /proc/self/mounts)"
cat > "$O/look.sh" <<'IN'
find -P / \( -path /proc -o -path /sys \) -prune -o ! -type l -writable -printf '%y %m %U %p\n'; echo "FXEXIT $?" >&2
IN
chmod 644 "$O/look.sh"; chmod 755 "$O"
for a in factory-code factory-agent; do
  f="$O/$label-$a"
  sudo -n -u "$a" -- sh -c 'cd /; sh "$1"' sh "$O/look.sh" > "$f" 2> "$f.err"
  # Control: the same look does list a folder that is writable by all.
  echo "N27M $label $a: id $(id -u "$a"):$(id -g "$a") groups [$(id -Gn "$a")]; control /tmp listed: $(grep -c ' /tmp$' "$f"); writable in all $(wc -l < "$f"); $(grep FXEXIT "$f.err")"
  grep -vE "^[a-z] [0-9]+ [0-9]+ (/tmp|/var/tmp|/run|/dev|/var/mail/$a|$RUNNER_TEMP/home-$a)(/|\$)" "$f" > "$f.out"
  echo "N27M $label $a: writable outside /tmp /var/tmp /run /dev and its own home and mail: $(wc -l < "$f.out") (files $(grep -c '^f' "$f.out"), folders $(grep -c '^d' "$f.out"))"
  awk '{print $4}' "$f.out" | cut -d/ -f1-4 | sort | uniq -c | sort -rn | head -12 | sed "s/^/N27M $label $a out | /"
  if [ "$label" = after ]; then grep -E " (/run|/dev|/tmp|/var/tmp|/var/mail)(/|\$)" "$f" | head -60 | sed "s/^/N27M after $a left alone | /"; fi
done
# What belongs to an account's number (it could chmod it back), and what root sees but an account cannot list.
echo "N27M $label owned by the accounts' uid or gid outside their places: $(sudo -n find -P / \( -path /proc -o -path /sys -o -path /tmp -o -path /run -o -path "$RUNNER_TEMP/home-*" -o -path '/var/mail/factory-*' \) -prune -o \( -uid "$(id -u factory-code)" -o -uid "$(id -u factory-agent)" -o -gid "$(id -g factory-code)" -o -gid "$(id -g factory-agent)" \) -print 2> /dev/null | tee "$O/own-$label" | wc -l) $(head -3 "$O/own-$label" | tr '\n' ' ')"
echo "N27M $label root sees with other-write outside those places: $(sudo -n find -P / \( -path /proc -o -path /sys -o -path /tmp -o -path /var/tmp -o -path /run -o -path /dev \) -prune -o ! -type l -perm -o=w -print 2> /dev/null | tee "$O/root-$label" | wc -l) $(head -5 "$O/root-$label" | tr '\n' ' ')"
# Folders whose default ACL gives "other" write (own count, over every mount; the lock has its own look).
sudo -n find -P / \( -path /proc -o -path /sys -o -path /tmp -o -path /var/tmp -o -path /run -o -path /dev \) -prune -o -type d -print0 2> /dev/null | sudo -n xargs -0 /usr/bin/getfacl -d -s -p 2> /dev/null | awk '/^# file: /{f=substr($0,9)} /^default:other::.w|^other::.w/{print f}' > "$O/dacl-$label"
echo "N27M $label folders with other-write in the default ACL: $(wc -l < "$O/dacl-$label") $(head -3 "$O/dacl-$label" | tr '\n' ' ')"
# What the runner's own user could write before and cannot now.
find -P / \( -path /proc -o -path /sys -o -path /dev -o -path /run -o -path /tmp -o -path "$RUNNER_TEMP" -o -path "$GITHUB_WORKSPACE" \) -prune -o ! -type l -writable -print 2> /dev/null | sort > "$O/runner-$label"
echo "N27M $label runner's user can write $(wc -l < "$O/runner-$label") paths outside its temp folder and work tree"
if [ "$label" = after ]; then comm -23 "$O/runner-before" "$O/runner-after" > "$O/lost"; echo "N27M runner's user lost write on $(wc -l < "$O/lost"): $(head -10 "$O/lost" | tr '\n' ' ')"; fi
exit 0
