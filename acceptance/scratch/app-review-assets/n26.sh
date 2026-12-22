ROW=N26; source "$RUNNER_TEMP/fx/prelude.sh"; source "$RUNNER_TEMP/fx/lib.sh"
canaries
plant() {
  "${C[@]}" FXC="$FXC" bash -c '
    git config core.fsmonitor "$FXC/fsmonitor.sh"; git config filter.fx.clean "$FXC/filter.sh"; git config filter.fx.smudge "$FXC/filter.sh"
    mkdir -p .git/hooks .git/info; ln -sf "$FXC/hook.sh" .git/hooks/post-index-change; cp "$FXC/hook.sh" .git/hooks/pre-commit
    printf "* filter=fx\n" > .git/info/attributes; printf "* filter=fx\n" > worker/.gitattributes
    rm -rf sub; mkdir sub; cd sub; git init -q; echo a > a.txt; git add a.txt; git -c user.name=x -c user.email=x@x commit -qm a
    git config core.fsmonitor "$FXC/sub-fsmonitor.sh"; git config filter.fx.clean "$FXC/sub-filter.sh"; printf "* filter=fx\n" > .gitattributes; echo b >> a.txt
    cd ..; git -c core.fsmonitor=false add sub 2> /dev/null; git ls-files -s sub'
}
look() {
  touch worker/*.ts sub/a.txt
  git status --short | head -8; canary "$1: git status (runner's user, no hardening of its own)"
  git diff --stat > /dev/null; canary "$1: git diff"
  git add -n -A . > /dev/null; canary "$1: git add -n"
  git -C sub status --short > /dev/null; canary "$1: git -C sub status"
  tgit status --short > /dev/null; canary "$1: tgit status"
}
state() { echo "N26 $1: tree owner $(stat -c %U package.json); config $(cfg_same); sub/.git $([ -e sub/.git ] && echo THERE || echo gone); hooks [$(ls .git/hooks | tr '\n' ' ')]; info [$(ls .git/info | tr '\n' ' ')]; gitlinks in the index $(git ls-files -s | grep -c '^160000'); NET_GIT_BAD=[$NET_GIT_BAD]"; }
net_begin tests; echo "N26 round 1: tree owner $(stat -c %U package.json)"; : > "$FXC/log"
plant; : > "$FXC/log"
"${C[@]}" bash -c 'touch worker/*.ts; git status --short | head -5'; canary "control: git status as the account, planted"
net_end; echo "N26 net_end done"; canary "net_end itself (net_take, net_git_back)"
state "round 1"; : > "$FXC/log"; look "round 1"
net_begin tests; plant > /dev/null
"${C[@]}" git -c core.fsmonitor=false -c core.hooksPath=/dev/null -c user.name=x -c user.email=x@x commit -qm "gitlink in HEAD"; echo "N26 round 2: the account committed the gitlink, exit $?; HEAD gitlinks $(tgit ls-tree -r HEAD | grep -c '^160000')"
: > "$FXC/log"; net_end; echo "N26 net_end done"; canary "round 2: net_end itself"
state "round 2 (gitlink in HEAD)"; : > "$FXC/log"; look "round 2"
# Control: the canary is seen when the runner's git does read such a config.
git config core.fsmonitor "$FXC/fsmonitor.sh"; git status --short > /dev/null; canary "control: git status of the runner's user with the config planted"
config_restore
