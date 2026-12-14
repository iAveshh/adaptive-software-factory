# Status app

A small local MCP App. It shows the state of the factory's changes as cards in a chat app. It is read-only. The buttons only open GitHub in your browser.

The app is built and tested offline. It has not been seen in any chat app yet. See `acceptance/status-app.md`.

## What it shows

- An overview of open `factory/*` changes, ordered by what needs you most.
- A list of changes waiting for a human.
- One card per change: stage, checks, gates, cost.
- Health figures for the last 14 days. The merged count and the cost always show. The median ticket-to-merge time and the waiting share need 3 merged changes in the window.
- The waiting share is the share of tracked time spent waiting on people, against the time the agent's runs took (waits ÷ (waits + agent runs)). It is not a share of lead time.

If the host cannot show the card, the tools return plain text with the same facts.

## Before you start

1. Build it: `npm ci && npm run bundle`. This writes `dist/factory-status.mjs`.
2. Confirm the `@modelcontextprotocol/ext-apps` licence note in `docs/third-party.md` before you install it for a client.
3. Sign in to GitHub with `gh auth login`. This is the recommended way. The app then asks `gh` for a token and no token is stored in a config file.
4. Only if you cannot use `gh`: make a fine-grained token for one repository, read-only. Give it contents, pull requests, issues, actions and metadata. Add deployments if you use `deploy.approval: environment`. Pass it as `GH_TOKEN` in the environment the host starts the app from.

The repository comes from `--repo owner/name`. Without it the app reads `origin` of the current git checkout.

## Add it to a host

Use the absolute path to the file.

Claude Desktop, in `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "factory-status": {
      "command": "node",
      "args": ["/abs/path/dist/factory-status.mjs", "--repo", "owner/name"]
    }
  }
}
```

With `gh auth login` no token goes in this file. As a last resort only, when `gh` cannot be used, the token can be added here as `"env": { "GH_TOKEN": "<fine-grained read-only token>" }`. The token is then stored in plain text in this file: never commit this file, and keep the token read-only and limited to one repository.

VS Code, in `.vscode/mcp.json`:

```json
{
  "servers": {
    "factory-status": {
      "type": "stdio",
      "command": "node",
      "args": ["/abs/path/dist/factory-status.mjs", "--repo", "owner/name"]
    }
  }
}
```

Claude Code (untested: it may show the plain-text answers instead of cards):

```
claude mcp add factory-status -- node /abs/path/dist/factory-status.mjs --repo owner/name
```

Restart the host after you change its config.

## Limits

- The card can be up to about 20 seconds behind GitHub.
- The median ticket-to-merge time and the waiting share need 3 merged changes in the last 14 days; the merged count and cost always show.
- With `deploy.approval: environment`, waits for changes that were closed are not counted.
- The view never contacts the network. Only the server talks to GitHub, with read requests.
- Buttons open GitHub in your browser. They change nothing.
