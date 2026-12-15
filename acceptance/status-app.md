# Status app acceptance runbook (owner action)

**PARTLY EXECUTED.** Two rows observed (Claude Code, 2026-12-15); everything else is untested. Setup: `docs/status-app.md`. Run each row once per host and write what you saw in the result cell.

How to record: write only what you observed, with the host version and the date. If a row was not run, leave it empty. If it failed, write what happened. Do not write what you expect.

Prerequisites: `npm run bundle` done, the app added to the host, a repository with at least one open `factory/*` change.

## Claude Desktop

| Check | Result |
|---|---|
| Card renders | |
| Follows light and dark | |
| Updates within 20 s while visible | |
| Still updates after scrolling away | |
| Open PR works | |
| Reduced motion respected | |

## VS Code with Copilot

| Check | Result |
|---|---|
| Card renders | |
| Follows light and dark | |
| Updates within 20 s while visible | |
| Still updates after scrolling away | |
| Open PR works | |
| Reduced motion respected | |

## Claude Code

| Check | Result |
|---|---|
| Card renders | 2026-12-15, Claude desktop app, Code tab (Windows, server in WSL via `wsl.exe`): the `factory_overview` card (health view) appeared, as reported by the owner. Repository `iAveshh/factory-trial-pastebin`, no open changes, so no change card was shown. 2026-12-15, same host, `factory-acceptance-env`: the `factory_change` card for PR 2 appeared (owner) |
| Follows light and dark | |
| Updates within 20 s while visible | |
| Still updates after scrolling away | |
| Open PR works | 2026-12-15, Claude desktop app, Code tab: Open PR on the PR 2 card opened GitHub, as reported by the owner |
| Reduced motion respected | |
| Chips render in the Claude Code tab | |
| Full board renders | |
| A CI change's timer runs live | |
| A local run shows its latest line within about 5 s | |
| A merge moves the change to recently merged | |
