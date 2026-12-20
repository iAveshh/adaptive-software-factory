# Network limits: trial rows

Design: `docs/superpowers/specs/2026-12-20-network-limits-design.md`. Plan: `docs/superpowers/plans/2026-12-20-quality-batch-b.md`. Scratch files: `acceptance/scratch/`. Trial repository: `iAveshh/factory-trial-pastebin`.


A cell is filled only with what was seen. An empty "seen" cell stays empty and says why in the cell or below the table.

## Rows

| Row | What was done | Expected | Seen | Run link | Date |
|---|---|---|---|---|---|
| N1 | Account `factory-code`: groups; `setsid timeout` run, kill by user, `pgrep` | not in `sudo` or `docker`; `pgrep` prints nothing | | | |
| N2 | Owner-matched `LOG` and `REJECT` rules (iptables and ip6tables); `curl` as the account and as the runner's user; `dmesg` | account's call fails, runner's works, a log line is there | | | |
| N3 | As the account: `sudo -n`, `docker ps`, `/proc` environ count, `getent`, `dig` at 127.0.0.53, `nc` to another port, IPv6 control then `curl -6` | every one fails for the account; IPv6 control works and the account's call fails (else IPv6 not tested) | | | |
| N4 | What the account can read and pass: `$RUNNER_TEMP`, workspace, `/home/runner`; `ss -ltnp`; `node -v`, `claude --version`, Playwright Chromium start | written down as seen; the four commands work | | | |
| N5 | Stand-in proxy on 127.0.0.1:8899; as the account with `HTTPS_PROXY`: the trial's install, `git push`, `gh api rate_limit`, Node `fetch` | first three work through the proxy; `fetch` recorded either way | | | |
| N6 | Hosts each tool asked for, copied from the proxy log | a list per tool | | | |
| N7 | `chown -hR -P` of the tree with dependencies, timed; planted link to a root file; a swapping process; `stat` of the target | time written down; target still owned by `root` in both runs | | | |
| N8 | Rules as N2 plus loopback named ports; as the account `npm run test:factory` | passes | | | |
| N9 | `npm run build:frontend && npm run dev` as `factory-code`; Playwright screenshot of `http://localhost:8787` as `factory-agent` | a PNG is written | | | |
| N10 | Canary made at run time, passed with `sudo --preserve-env`; search all `/proc/*/cmdline` and `ps` as root and as `factory-code`; control with a known command line | variable arrives; control found; otherwise no hit | | | |
| N11 | Tree root owned by the account, `.factory` by the runner's user; as the account `mv .factory .factory.gone && mkdir .factory` | the rename works | | | |
| N12 | Real `factory net proxy` on a runner: `CONNECT localtest.me:443` and `CONNECT example.com:8443` | both refused, both logged (needs Task 3 code) | | | |
| N13 | **Paid, at most 0.05 USD.** `claude -p` as `factory-agent` through the stand-in proxy, Haiku | an answer; proxy log names the hosts Claude Code asked for | | | |

## Phase acceptance

| Row | What was done | Expected | Seen | Run link | Date |
|---|---|---|---|---|---|
| AN1 | Phase 3, free: `network.mode: report`, one push that runs the trusted tests of an open change | `Network:` line in the pull-request body; `network.json` in the evidence folder | | | |
| AN2 | Phase 3, paid (at most 1 USD): one small ticket with `network.mode: enforce`, ticket to deploy approval | stages run as `factory-agent`; `deps` and tests pass as `factory-code`; a test call to `https://example.com` is a refused call in the facts and does not fail the run | | | |
