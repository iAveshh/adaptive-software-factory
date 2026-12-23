# Under the new name: rows Z1 to Z8

What was tried on real GitHub after the rename to zenith-forge (design: `docs/superpowers/specs/2026-12-23-zenith-forge-rename-design.md`, section 8). A row counts only when it was seen; "not run" says why.

Release [2.0.0](https://github.com/iAveshh/zenith-forge/releases/tag/v2.0.0): tag on `8c1a24b`, 2026-12-23, [release run 51452061223](https://github.com/iAveshh/zenith-forge/actions/runs/51452061223), immutable. The full `ci` on that commit: [run 51444898427](https://github.com/iAveshh/zenith-forge/actions/runs/51444898427), green at the second attempt. The first had one failure, a test that depended on file timestamps.

| Row | What | State | Seen |
|---|---|---|---|
| Z1 | A project's move | in part | Python trial: [PR 4](https://github.com/iAveshh/factory-trial-python/pull/4), merged 2026-12-23, five labels renamed in place. `zforge check`: 11 ok, 0 missing, 6 unknown (this login may not read them). A `/factory` comment did nothing: [run 51462239267](https://github.com/iAveshh/factory-trial-python/actions/runs/51462239267), skipped. Bench: [PR 1](https://github.com/iAveshh/factory-bench/pull/1), stub run [51457121208](https://github.com/iAveshh/factory-bench/actions/runs/51457121208) green. Open: the pastebin trial, [PR 160](https://github.com/iAveshh/factory-trial-pastebin/pull/160); a new label that starts one run; a `factory/x` branch that starts none |
| Z2 | One ticket to merge with the licence, in CI | not run | needs PR 160 |
| Z3 | One ticket to merge with the API key | not run | needs API credit |
| Z4 | One Jira ticket to merge | not run | needs PR 160 |
| Z5 | `zforge setup` on a new private repository, and its first ticket | not run | needs the repository |
| Z6 | `zforge update` from 2.0.0 to the next version | not run | needs a second release |
| Z7 | The assistant with the API key | not run | needs API credit |
| Z8 | Install, `check` and signature check on Windows | in part | 2026-12-23: checksum, `gh attestation verify` and install of the published 2.0.0, `zforge --version` prints 2.0.0. Open: `zforge check` there |
