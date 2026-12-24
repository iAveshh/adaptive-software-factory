# Status app acceptance runbook (owner action)

**PARTLY EXECUTED.** Two rows observed in the card (Claude Code, 2026-12-15) and two live-board rows observed on the server side only; everything else is untested. Setup: `docs/status-app.md`. Run each row once per host and write what you saw in the result cell.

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
| Full board renders | 2026-12-16, Claude desktop app, Code tab (server in WSL): the `factory_overview` board card was shown and kept open while trial issue 30 ran from plan to merge (PR 31); the owner reported "It worked well". No detail was given per element (rows, timers, agent line, toasts, recently merged), so those rows stay empty |
| A CI change's timer runs live | |
| A local run shows its latest line within about 5 s | Server side only, 2026-12-15: two local runs at once on `iAveshh/factory-trial-pastebin` (issues 23 and 24, PRs 25 and 26, Claude Code 2.1.319, `claude-sonnet-5-5`). A script drove the bundled server over stdio like a host and called `factory_poll` every 5 s: each agent line reached `lines` in the next poll after `factory run` printed it, for both changes, with the change shown as `agent-local`. In 39 checks while lines were live, no line appeared in the text or structuredContent of `factory_in_flight`, `factory_overview` or `factory_waiting`. The card itself was not looked at (needs the owner) |
| A merge moves the change to recently merged | Server side only, 2026-12-15: after PRs 25 and 26 merged, the next poll removed both, and `factory_overview` listed them first under `health.recent` (ticket to merge 21m 39s and 21m 36s); merged went from 3 to 5. Not looked at in the card |

## The board with spend (Claude Code, desktop app)

Built 2026-12-24 (spec `docs/superpowers/specs/2026-12-24-status-card-spend-design.md`). Tested offline and looked at in a browser with sample data; no row below has been run in a host.

| Check | Result |
|---|---|
| The board shows pills, figures, waits, decisions, stage columns, open changes, spend by agent and recently merged | |
| A pill or a stage column filters the list, and a second click clears it | |
| A change pressed in a stage column opens in the list and scrolls into view | |
| A figure opens its merged changes, and one of them opens to its detail | |
| A decision shows the question and the wait, Details opens its text, and Reply opens GitHub | |
| Search, person and sort work | |
| A row shows dollars, and a stage of an open change opens its runs, waits and agents | |
| Spend view: total, scope, period, an agent, a merged change opened | |
| Merged changes arrive within a few seconds (Spend view, dollars in recently merged) | |
| An agent in the board table and "By pull request" open the Spend view | |
| Figures match the pull request's spend table | |
| View hides a section, makes rows compact and resets, and is kept after the card is opened again | |
| Light, dark and "same as the app" work | |
| View, filters and open items stay when the data refreshes | |
| Usable in a narrow chat pane, no sideways scroll | |
| A chip opens to the same detail | |
