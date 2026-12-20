# Acceptance: cloud integrations at the local level and the client's CI

Status: NOT YET EXECUTED

Purpose: real proof for what `test/` only proves against stand-ins (the render, the shell logic). No test starts a container or talks to GitHub; these rows do.

Repository: `iAveshh/factory-trial-pastebin` (default branch `goshujin`, local runs, `agents: []`).

Expected cost: none for E0-1. Later rows (`E1-*`, `C1-*`) add their own cost lines.

Record a result only if you saw it. Leave the Result cell empty until then.

| Row | What to do | What must be seen | Result |
| --- | --- | --- | --- |
| E0-1 | Add one Testcontainers Postgres test to factory-trial-pastebin through a normal factory ticket (local run). | The trusted test run passes in CI with the container started and removed. | |
