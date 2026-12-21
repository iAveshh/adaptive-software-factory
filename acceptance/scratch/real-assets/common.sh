# Sourced by every step: the pieces of the real prelude that the shipped net functions need, then the shipped functions.
# net-prelude.sh is NET_FUNCTIONS of src/ci/net-shell.ts rendered by acceptance/scratch/gen-net-prelude.ts (factory d16f36c).
WORKTREE="$GITHUB_WORKSPACE"
PROTECTED=(.factory .claude .github/workflows .github/actions .github/skills .github/agents .github/hooks .github/copilot .github/instructions .agents .opencode opencode.json opencode.jsonc .github/copilot-instructions.md .github/mcp.json .mcp.json AGENTS.md CLAUDE.md factory.yaml CODEOWNERS .github/CODEOWNERS docs/CODEOWNERS .github/dependabot.yml .github/dependabot.yaml .npmrc .gitattributes .gitmodules '.yarnrc*' bunfig.toml)
comment() { printf 'factory: %s\n' "$1"; }
FACTORY_NODE="${FACTORY_NODE:-$(command -v node)}"
export FACTORY_NODE
if [ -z "${TDIR:-}" ]; then
  TDIR="$(mktemp -d "$RUNNER_TEMP/factory-trusted.XXXXXX")"
  cp "$GITHUB_WORKSPACE/scratch-assets/factory.mjs" "$TDIR/factory-trusted.mjs"
  chmod 0444 "$TDIR/factory-trusted.mjs"; chmod 0555 "$TDIR"
  echo "TDIR=$TDIR" >> "$GITHUB_ENV"
fi
source "$GITHUB_WORKSPACE/scratch-assets/net-prelude.sh"
