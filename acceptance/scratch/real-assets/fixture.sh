# Set-up step as the workflow does it: enforce mode, deps list as the CLI/trial would have it.
set -e
source "$GITHUB_WORKSPACE/scratch-assets/common.sh"
export FACTORY_NET_MODE=enforce FACTORY_NET_DEPS="registry.npmjs.org localtest.me example.com api.anthropic.com" FACTORY_NET_TESTS=""
net_setup
net_phase deps
echo "setup done; FACTORY_NET=${FACTORY_NET:-} proxy pid $(cat "$NETD/proxy.pid")"
