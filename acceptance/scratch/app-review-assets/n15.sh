ROW=N15; source "$RUNNER_TEMP/fx/prelude.sh"; source "$RUNNER_TEMP/fx/lib.sh"
net_agent_begin build; echo "N15 net_agent_begin exit $?; AGENT_CMD words ${#AGENT_CMD[@]}"
k() { sudo -n dmesg | grep -c 'FXNET '; }
try() {
  local label="$1" b a rc code; shift; b=$(k)
  code=$("$@" -sS -o /dev/null -w '%{http_code}/%{http_connect}' 2> "$RUNNER_TEMP/err"); rc=$?
  sleep 0.5; a=$(k)
  echo "N15 $label: exit $rc http/connect $code; new kernel lines $((a-b)); $(head -c 200 "$RUNNER_TEMP/err" | tr '\n' ' ')"
}
A=(sudo -n -u factory-agent --); K=(sudo -n -u factory-code --)
try "1 agent to the code port 8899" "${A[@]}" curl -m 5 --proxy http://127.0.0.1:8899 https://api.github.com
try "2 agent direct, by name" "${A[@]}" curl -m 5 --noproxy '*' https://api.github.com
try "2b agent direct, by address (extra)" "${A[@]}" curl -m 5 --noproxy '*' https://1.1.1.1
try "3 agent port, host not listed" "${A[@]}" curl -m 5 --proxy http://127.0.0.1:8898 https://example.com
try "4 code account to the agent port 8898" "${K[@]}" curl -m 5 --proxy http://127.0.0.1:8898 https://api.github.com
try "control: agent port, listed host" "${A[@]}" curl -m 5 --proxy http://127.0.0.1:8898 https://api.github.com
try "control: runner's user direct" curl -m 5 https://api.github.com
echo "--- rules and counters"; sudo -n iptables -L FXNET_OUT -v -n
echo "--- kernel lines"; sudo -n dmesg | grep 'FXNET ' | cut -c1-260
echo "--- agent-proxy.log"; cat "$NETD/agent-proxy.log"; echo "--- proxy.log"; grep -v "allowed registry.npmjs.org" "$NETD/proxy.log"
net_agent_end build; echo "N15 net_agent_end exit $?"
