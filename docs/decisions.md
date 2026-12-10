# Decisions

Every ruling and decision taken while building Phase 1 and 1b, in the order they were made, each with its cost if wrong. Source: the build ledger (kept outside the repository). The fixes after the final review are listed last.

## Owner decisions (before and during the build)

1. Approach C (design spec section 4): a contained per-client install (approach A) plus a learning loop in the consultant's own lab that ships improved versions; no hosted central service and no client code in the consultant's infrastructure. Phase 1 builds the client plane. Cost if wrong: rework of the delivery model.
2. The client's own API key and licences; scope is Claude Code, GitHub Copilot and Cursor. Cost if wrong: billing and licensing model change.
3. TypeScript is the proof stack (the factory and the sample app). Cost if wrong: a port of the CLI.
4. Node is installed to `~/.local` on the build machine (no system install). Cost if wrong: none for clients; build-machine setup only.
5. Cursor adapter DEFERRED (Phase 1b): its official CLI docs were unreachable, so its headless permission model is unverified; `getAdapter('cursor')` refuses. Cost if wrong: Cursor clients wait for an adapter (a small task once the owner confirms the real CLI; checklist in `docs/harness-research/cursor.md`).

## Build rulings

1. Work on branch `build/phase1` with a repo-local git identity; `main` holds docs only. Cost: rename the branch if wrong.
2. The root `vitest.config.ts` excludes `sample-app/**` (avoids the root and sample-app suites colliding). Cost: none.
3. The real `claude` JSON capture was replaced by a hand-written fixture using `total_cost_usd`, marked as not yet verified; verification is part of the owner acceptance run. Cost: `extractCost` returns null and acceptance fails loudly if the field name is wrong.
4. The acceptance runbooks are written and their code parts (acceptance check, conformance) built and tested; EXECUTING them needs owner infrastructure and is an owner action. Cost: the "proven" claim waits on the owner run.
5. `evidence verify` gets `--exclude deploy.json` so `deploy` can pre-check without `deploy.json`. Cost: a small API addition.
6. Commits carry the `Co-Authored-By` trailer of the implementing model. Cost: none.
7. After the evidence/gates tasks, an extra hardening task (gate integrity is the factory's core promise). Cost: one extra task.
8. Accept the scrubber's over-redaction of `Basic`/`Bearer` prose: it fails safe. Cost: noisier evidence text.
9. `verifyEvidence(folder, tier, gates)` keeps its signature; gates derive from `config.gates[tier]`; the real defence is governance: `factory.yaml` changes go through PR review and branch protection, CI reads `factory.yaml` from the BASE branch, the CLI derives gates from config only, CODEOWNERS covers `factory.yaml` and the workflow; `meta.json` records the gates at init and they are cross-checked. Cost: until then a PR weakening `factory.yaml` relied on human review.
10. Harness research is done by the controller, not by implementers (who may not dispatch subagents). Cost: none.
11. The Claude Code adapter installs PROJECT FILES (`.claude/skills`, `.claude/agents`, `.claude/settings.json` hooks and `advisorModel`, `CLAUDE.md` pointing at `AGENTS.md`), vendored in the client repo and reviewable in PRs, instead of a marketplace plugin. Deviation from the spec ("plugin"). Cost: no auto-update; updates arrive by re-running `factory install` as a PR.
12. Adapter `minVersion` is 2.1.300 (the documented version for the `advisorModel` setting), stricter than the spec's 2.1.260. Cost: clients on 2.1.260 to 2.1.299 must upgrade.
13. `headless()` does NOT pass `--bare` (it would skip hooks and `CLAUDE.md`); it uses `-p --output-format json --permission-mode dontAsk --allowedTools ... --max-turns ... --max-budget-usd ...`. CLI path convention: `node .factory/factory.mjs`, a bundled single-file CLI vendored by `factory install`. Cost: later tasks must honour this path.
14. `parseRun` returns `{ costUsd, raw, isError }`; an errored run never counts as a successful run. Cost: a small extension of the planned signature.
15. Hook contract: `factory hook stop` and `factory hook pre-deploy` read the hook JSON on stdin; exit 2 blocks, 0 allows (exit 1 is non-blocking and never used); `hook stop` honours `stop_hook_active` and allows the stop after 2 blocks per change, so it can never loop. Cost: an unverified hook field would weaken the Stop gate (checkpoints are re-checked elsewhere).
16. All CLI evidence writes go through `evidence write` / `writeEvidence` with secret values from the environment scrubbed; skills never write evidence ad hoc. Cost: none.
17. The CI checkout is the isolated, disposable workspace; `git worktree` is not on the allow list. Cost: no worktree isolation inside CI.
18. Evidence lives in `factory-evidence/<change-id>/` at the repository root (not under `.factory/**`, which the guardrails forbid editing, and not `evidence/`, which `.gitignore` ignored). Deviation from the spec's `evidence/<id>/`. Cost: path differs from the spec.
19. The CLI task was split into core commands and hooks/bundle/skill-text, each with its own test cycle. Cost: none.
20. The WORKFLOW records cost after every harness run (`cost record`), never the agent; `facts` derives run facts from the evidence folder. Cost: none.
21. Stale approvals: timestamp-based staleness is agent-forgeable, so the workflow removes approval labels on `synchronize` when the spec or plan evidence changed. (Superseded in part by final-fix A3, see below.) Cost: agent pushes do not trigger `synchronize`.
22. Workflow rulings: config from the DEFAULT branch; the workflow creates and checks out `factory/<change-id>`; ticket text is fetched to a file and referenced by path; no `${{ }}` inside `run:`; secrets only in the harness step env; the deploy job runs on the PR branch in the protected environment (staging semantics; post-merge production is out of scope); a schedule trigger runs only the health job; adapters gain `ciSetup`. Cost: Phase 1 deploys before merge.
23. The workflow never deletes or rewrites any ref except the run's own `refs/heads/factory/<id>`; every other suspicious ref is REPORT-ONLY (fail plus a comment); a failed post-run `ls-remote` fails closed. Cost: a stray agent branch stays on origin until a human deletes it.
24. The third-party registry was built before the installer, so the installer pins from `third-party.json`. Cost: none.
25. The acceptance runbook round 2 was accepted without a third re-review because a new lint guards the previously missed class (uncovered unverified items). Cost: a wrong runbook command surfaces at execution.
26. Copilot adapter: no hooks shipped (payload shape unverified), no `--trust-folder`, no cost reporting (`{costUsd:0, reported:false}`), `harnessVersion` required, `ciSetup` as a function of the config, and the Copilot customisation paths protected for every harness. Cost: weaker posture than Claude Code; the guard is the enforcement.
27. Final review: ONE fix wave by ONE fixer with designs decided by the controller, then ONE scoped re-review; no second wave; residual findings surface to the owner. Cost: the size of the wave; anything unfinished is reported, not hidden.

## Final-review fix decisions (designs decided by the controller)

- A1: effective tier = max(`meta.json`, trusted classify of the PR's paths and labels and the issue's labels), every iteration; raise-only `evidence raise-tier`. Cost: a label removed by a human no longer lowers the tier (raise-only by design).
- A2: the agent may run the configured test/build/install commands; the trusted `run-tests` produces the authoritative test evidence with a minimal environment; `deps` installs with no secrets. Cost: install scripts and tests run repository code (documented; not a sandbox).
- A3: the trusted workflow persists evidence (fresh repo, lease push) and uploads it as an artifact; spec/plan timestamps come from these trusted commits; own-branch history rewrites are violations. Cost: one extra commit per run.
- A4: `reviewers` config, `await-review` stage, `factory-ship` deleted (its duties are trusted workflow code). Cost: high tier needs a configured reviewer and a `/factory` comment after the review.
- A5: the agent may call only `evidence write/verify` and `checkpoint record/check`; `deploy` needs `FACTORY_DEPLOY_ALLOWED=1` (trusted deploy step only) and gets only `deploy.secrets`; evidence files are documented as records, not gates. Cost: none.
- A6: approvals ignore any `[bot]` login and need write, maintain or admin permission (failed lookup: not an approver). Cost: one API call per approver per run.

## Second fix wave (owner-authorised; designs per the wave-2 brief)

- E: the trusted `run-tests` runs after every build/verify run regardless of the agent's exit status (agent copies deleted first, a missing result recorded as failed, only trusted results persisted) and again in the deploy step immediately before the deploy, refusing on failure. Cost: one more test run per deploy.
- D: untrusted code inside a step (install, agent, tests, deploy command) is bracketed by a snapshot/restore of the step's runner command files; `deps` runs in its own killed session without the runner-file variables; every `run:` step uses `shell: env -u BASH_ENV -u ENV bash --noprofile --norc -eo pipefail {0}`. Cost: a daemon escaping the session can still write a later step's file (documented).
- I-1 (fix round 1): any failure after an agent run and before its evidence is persisted (persist failure, an uncontained run, or any exit while a run is pending via the EXIT trap) rewinds the own `factory/<id>` branch to its pre-run tip. Cost: the work of a failed run is lost on the remote (it is still in the logs and artifact).
- I-2 (fix round 1): trusted tools pinned in the config step (absolute gh/git/node, sha256, trusted PATH with system directories first, no ~/.local/bin); every later step resets PATH and checks the hashes. Same-UID code with passwordless sudo can still replace system binaries within the job (documented; only a separate user, container or job closes it). Cost: a hash pass over three binaries per step.
- B: chosen design is clean tree plus SHA check plus record (not dropping the deploy agent): predeploy outputs the verified tip, the tree is rewritten from the authenticated tip after the deploy agent, `deps` moved after the agent in the deploy job, and `deploy --commit` records the SHA. Cost: evidence-only commits after the verified tip are allowed; ignored files created by `deps`/tests are not inspected.
- C: persist trailers name remote evidence changes too; symlinked/non-regular/oversized spec/plan fail persist and fail `evidence_times`; a symlinked evidence folder fails persist. Cost: a legitimately huge spec/plan (over 5 MiB) stops the factory.
- A: the trusted test run is documented as a quality control, not a security gate; `/proc` token exposure, surviving daemons and `deploy.secrets` reaching agent-authored code are documented residuals.
- Minor: an approval in the same second as the trusted spec/plan timestamp is stale (strict comparison); the pipeline test's approval clock is deterministic.
- M-1 (fix round 1): the deploy job's work-tree restore drops the workspace index before cleaning, and a trusted `restore` step checks that no untracked OR ignored file is left before `deps`. Cost: one extra step.
- I-1 (fix round 2): a run stays pending until the remote is provably covered (unchanged, or tip == the commit persist created; persist commits whenever the remote moved); no enumeration of failure paths. A missing evidence folder fails persist. Cost: an extra (possibly empty-trailer) evidence commit after agent pushes that changed no evidence.
- I-2 (fix round 2): gh/git/node are re-hashed before their next use after every untrusted execution inside a step. Cost: one sha256 pass per tool after each untrusted run; a concurrent daemon and sudo remain residuals.
- N-1 (fix round 2): a rewind names the commits it drops; a persist lease lost to a concurrent push is never forced over (approval labels removed instead), and a failed rewind removes the approval labels. Choice when the goals conflict: fail closed on approval freshness rather than delete commits. Cost: a human push racing a run costs a re-approval.
- m-1 (fix round 3): a lost persist lease is retried on top of the new tip (never forcing), so a trusted commit covers the racing push; if every attempt loses, or a rewind fails, the run records a durable revocation (a workflow comment with `<!-- factory:revoke-approvals -->` that `facts --pr` honours) besides trying to remove the labels, and the comment says what happened to the labels. Cost: one extra comments API read per `facts --pr`; a comments read failure stops the job.
