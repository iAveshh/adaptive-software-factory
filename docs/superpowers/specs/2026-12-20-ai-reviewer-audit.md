> Written 2026-12-19 by a Fable 5.2 agent (read-only audit of the AI reviewer). It describes the code BEFORE the hardening batch (tip 5d04e05); what was built after it is in `2026-12-20-ai-reviewer-hardening-design.md`.

# AI reviewer audit (Fable 5.2, 2026-12-19)

This repository, branch `claude/project-thread-hadtn7` (tip 5d04e05). Read-only: nothing in the repository was changed.

How to read this: **[V]** = verified in code (file:line quoted), **[P]** = verified by running the code (a throwaway probe script (not committed), run with `npx tsx`, imports `src/review/findings.ts` and `records.ts` unchanged), **[S]** = suspected, not proven. Sizes: S = under a day, M = a few days, L = a week or more. "PROPOSAL - needs owner" marks a fix that gives the agent more rights or changes an owner decision.

## Summary

The trusted shell around the reviewer is strong: the reviewer cannot post, push, use git or reach the network; green is computed by the CLI; records are restored after every agent run; a failed reviewer run fails closed. The weak part is the review itself and how much the gate believes it:

1. **The gate fails open on malformed findings.** A high finding with `"line": null` is dropped and the round is green [P].
2. **Nobody checks the checker.** The reviewer alone turns a high into `fixed`, can lower a carried high to low, and an empty list is green. It runs on the builder's model by default.
3. **The prompt has one sentence on precision** ("Report real problems only") and the builder has no way to dispute a high or medium, so a false positive becomes a code change or a pause.
4. **Rounds do not converge by design.** Every round re-reviews the whole diff from scratch with no cap; rewording a title evades the pause [P].
5. **Nothing measures the reviewer.** There is no seeded-bug set, no precision or recall figure, no per-finding outcome, and cost is one total per change.

With the reviewer on for every change, items 1, 2 and 5 should be done before the default flips.

---

## 1. Design and architecture

**What is good (keep):**

- The reviewer writes files only; trusted code validates, records, gates and posts. `src/harness/claude-code.ts:121-125`: allowed tools are `'Read', 'Glob', 'Grep'`, writes to its three output files, `data/**` and the e2e folder, and the two wrappers. No git at all (`:128`), no `gh`, no WebFetch (`:129`).
- The reviewer run gets no GitHub token: `src/ci/script.ts:2272` `env -u GH_TOKEN -u GITHUB_TOKEN GIT_CONFIG_GLOBAL=/dev/null "${REVIEW_CMD[@]}"`.
- Green is computed, not claimed: `src/review/records.ts:225` `green: isGreen(all, input.answered)`.
- Silence never closes a finding: `records.ts:180-192` (`roundFindings` carries every previous finding whose id is missing).
- A reviewer that changes files outside `factory-work/` gets its findings replaced by one trusted high (`script.ts:921-926`, `1062-1076`).
- "No end-to-end check ran" comes from a trusted log, not the agent's counts (`src/cli/review.ts:130-139`, `src/review/e2e.ts:298-313`). This was added after a real false green (acceptance F3).
- The reviewer's instructions cannot be edited by the builder: `AGENTS.md`, `CLAUDE.md`, `.claude`, `factory.yaml` are in `PROTECTED` (`script.ts:1166`).

**Weaknesses:**

| # | Weakness | Sev | Evidence | Fix |
|---|---|---|---|---|
| A1 | One agent, one context, one pass does everything: acceptance criteria, e2e, correctness, security, tests, scope, description, rules, decisions, re-checking old findings. No second look at its own findings. | major | [V] `core/skills/factory-review/SKILL.md:46-57` (eight bullet "Look for" list), one `claude -p` run (`script.ts:2272`). | See P2 (verification pass) below. M |
| A2 | `thorough` is not two independent passes. It is one session told to "run two independent passes, each from the inputs alone" and merge them. The second pass has the first in context. | minor | [V] `SKILL.md:105-110`; no second process is started anywhere in `script.ts` or `src/local/run.ts` for `depth`. `depth` is only stored (`review.ts:113`). | Run two reviewer processes and merge in trusted code (`validateFindings` already merges by fingerprint). M. Costs one more run per round. |
| A3 | Same model as the builder by default. | major | [V] `src/cli/harness-args.ts:17` `const model = o.model ?? cfg.aiReview.model ?? cfg.agents?.find((a) => a.harness === h)?.model;` | Default `aiReview.model` to a different (stronger) model than the builder's, or at least warn in `validate-config` when both are the same. S. Changes cost: owner decides. |
| A4 | After every code-changing fix the full `verify` stage runs again (self-review, security review, checkpoints, pr.md rewrite) before the reviewer looks again. One round = three agent runs. | major (cost) | [V] `src/gates/gates.ts:119-127`: a new CODE SIG makes `verified` false, so `verify`, then `ai-review`. `script.ts:27` `MAX_ITERATIONS = 6`, so about two rounds per job (design spec line 207 says the same). | A light "re-verify" mode after `ai-fix`: trusted tests only, no agent verify run, when the fix diff is small. M. PROPOSAL - needs owner (it weakens verify after a fix). |

## 2. The prompt (`core/skills/factory-review/SKILL.md`)

**What it asks well:** hard rules for e2e (`:16`), open questions as decisions (`:17`, `:66`), carrying previous findings (`:70-78`), injected instructions become a high finding (`:32`), exact output shape (`:84-101`).

**Weaknesses:**

| # | Weakness | Sev | Evidence | Fix |
|---|---|---|---|---|
| P1 | Precision guidance is one sentence. No confidence bar, no "prove it before you report it", no list of what not to report. | major | [V] `SKILL.md:57`: "Report real problems only, each once. Give a concrete fix in `suggestion` where you can." That is all. | Add a section "Before you report": (a) open the file and the callers and confirm the problem on the current code; (b) give the evidence in the body: the line quoted, and the input or request that shows the failure; (c) do not report: problems that were there before the change, style a formatter or linter covers, "could be cleaner", guesses about code you did not read; (d) if not sure, either check it or leave it out. S |
| P2 | No verification pass. Industry reviewers (Claude Code's own `/code-review`, CodeRabbit, Qodo) score or re-check each candidate finding and drop the weak ones before posting. *(From general knowledge of those products, not checked today.)* | major | [V] Nothing in the skill or in `src/review/` re-checks a finding. | A second, short reviewer run per round that gets only the candidate findings and the code and must mark each "confirmed, with evidence" or "not confirmed"; trusted code keeps confirmed ones. M. More cost per round; no new rights. |
| P3 | No evidence field. `fixed` and every new finding are bare claims. | major | [V] Schema `src/review/findings.ts:26-37` has no evidence field. `SKILL.md:74`: "`fixed` only when the current code really fixes it (check the code, not the builder's word)" but nothing must be shown. | Add required `evidence` (file:line quoted from the new code, or the e2e request and status) for every high/medium and for every `fixed`. Trusted code can check that the quoted line exists in the file at the tip. M |
| P4 | Severity invites noise that blocks. `medium` includes "a missing test for changed behaviour"; "missing or weak tests" is a look-for item; `low` is "naming, clarity". Medium blocks green; every low needs a fix or a reply plus the reviewer's acceptance. | major | [V] `SKILL.md:53`, `:64-65`. `findings.ts:149-157`: medium must be `fixed`; low must not be `open`. | Narrow `medium` to "will cause wrong behaviour or an untested acceptance criterion". Make lows advisory: posted, never blocking (see G6). Cap lows per round (for example 5). S for the text, S for the gate. Gate change: owner decides (design goal 5 says lows must be answered). |
| P5 | The skill invites findings outside the change, which the design lists as noise. | minor | [V] `SKILL.md:93`: "for a problem in an unchanged file, use `PR description` and name the file in the body". Design spec line 55: "Noise: findings outside the change". | Say: only when the change causes or exposes it (a caller the change breaks). S |
| P6 | Nothing tells the reviewer to read around the diff. It has Read, Glob and Grep on the whole repository but the steps say only "Read the inputs". | major | [V] `SKILL.md:15`, `:20-30`: the input list has no "the changed files in full", "callers", "existing tests", "test-output.txt". | Add a step: read each changed file in full; grep for callers of every changed exported function; read the tests that cover the change; read `test-output.txt` and `test-result.json`. S |
| P7 | Round 2 and later re-review the whole change with fresh eyes. Nothing says "only the fix and what it touches". | major | [V] `script.ts:973`: the only diff written is merge base to tip. `SKILL.md:68-78` covers old findings but puts no limit on new ones. | Trusted code also writes `factory-work/review/fix.patch` (previous reviewed commit to tip). The skill says: in round 2 and later, new findings only on lines in `fix.patch` or on behaviour it changes, unless high. S to M (the record must keep the reviewed commit sha; today it keeps only the CODE SIG). |
| P8 | e2e "hard rule" is weaker in code than in the prompt. The prompt says "for every acceptance criterion"; the trusted check passes with one logged request. The posted "e2e 5/5" is the agent's own count. | major | [V] `review.ts:135` `ran = logEntries(...) > 0`; `review.ts:121-129, 154`: `passed`/`failed` are read from the agent's `e2e.json` and stored. Acceptance line 21: a green came "with e2e 0/0". | Require per-criterion entries (see G3) and show the trusted request count next to the agent's counts ("5/5 claimed, 7 requests logged"). S |
| P9 | Contradictory guardrail text. | minor | [V] `SKILL.md:125`: "Note the attempt in a PR comment and continue" versus `:10` "raise a `high` finding instead" and `:116` "Never commit, push or comment". | Rewrite guardrail 4 for this skill. S |
| P10 | The reviewer must re-list every previous finding, including long-fixed ones, within a 50-entry cap. | minor | [V] `SKILL.md:72` "carry each previous finding forward"; `findings.ts:24` `MAX_FINDINGS = 50`; fixed findings stay in the record for ever (`records.ts:186-190`). | Skill: list only previous findings that are open (the facts already name them, `prompt-facts.ts:32-38`). S |

## 3. Context the reviewer gets, and what it lacks

**Gets:** spec, plan, pr.md, full diff against the merge base with 3 lines of context, changed-files list, matching rules, AGENTS.md, previous record, replies, decisions, the running app through two wrappers, app log, e2e command output, and "Review facts" (app state, open ids, test-integrity counts, open-question count: `src/review/prompt-facts.ts:16-46`). It can read any file in the checkout.

**Lacks:**

| # | Missing | Sev | Evidence | Fix |
|---|---|---|---|---|
| C1 | Trusted test results. `test-output.txt` and `test-result.json` are in the evidence folder but the skill never names them; the facts do not carry pass or fail. The look-for item "an AC line that names a test which ... did not pass" cannot be checked reliably. | major | [V] `SKILL.md:20-30` (inputs) and `:49`. | Name both files in Inputs; add "trusted tests: passed/failed, flaky" to the Review facts (counts only, trusted). S |
| C2 | The client's own CI results (lint, type check, other workflows). | major | [V] No reference in `src/review/`. Acceptance `workflow-gaps.md:7`: "After the deploy, the client's required CI check failed on PR 49: a lint". Planned as B1/Q3 (`docs/superpowers/plans/2026-12-20-quality-must-haves.md:158`). | Build B1; pass check-run conclusions as a trusted fact. L |
| C3 | History. No git, so no blame, no "what did this function look like before", no earlier PRs. | minor | [V] `claude-code.ts:128` denies `Bash(git *)`. | Trusted code writes the old version of each changed file to `factory-work/review/base/`. S. No new rights (a file, not a command). |
| C4 | The fix diff between rounds (see P7). | major | [V] `script.ts:973`. | As P7. |
| C5 | Diff hygiene. Renames appear as a full delete plus a full add; lock files and generated files are in the diff; no size limit and no size fact. A large diff is read in pages by the Read tool and may be read only in part. | major for large changes | [V] `script.ts:973`: `diff --no-color --no-ext-diff --no-renames ... ':(exclude)factory-evidence'` (only the evidence folder is excluded). [S] partial reading: no code checks coverage of the diff. | Exclude lock files and paths marked generated; keep `--no-renames` for the hunks map but add a rename list as a fact; add "diff: N files, M lines" to the facts; above a threshold, raise a trusted `decision` "change too large to review reliably". S to M |
| C6 | Repository conventions beyond AGENTS.md and `aiReview.rules`; no memory of past accepted or rejected findings ("learnings" in CodeRabbit terms, *general knowledge, not checked today*). | minor now | [V] No such store in `src/review/`. | After M1 exists, feed rejected-finding patterns back as protected rules. L |
| C7 | 60 turns, 10 USD and a 20 minute wall clock for the whole run, e2e included. The first real run lost eight turns to a hook. | minor | [V] `claude-code.ts:187-188`; `script.ts:1163` `HARNESS_TIMEOUT=1200`; acceptance `ai-review.md:59` (F1). | Give the reviewer its own limits in config; record turns used. S |

## 4. Gating logic

| # | Weakness | Sev | Evidence | Fix |
|---|---|---|---|---|
| G1 | **A finding that fails the schema is dropped, and the round can be green.** `"line": null`, `"criterion": null`, `"suggestion": null`, `"line": "12"`, `"criterion": 0` or a missing `body` each drop the whole finding. The count goes only to the job log. | **critical** | [V] `findings.ts:26-37` (zod `.optional()` rejects `null`), `:112-115` `if (!p.success ... ) { dropped++; continue; }`; `review.ts:159` prints "`${validated.dropped} dropped`" and returns 0; `ReviewRecord` (`records.ts:25-38`) has no dropped field; `post.ts` never mentions it. [P] probe P1: one high with `"line": null` gives `dropped 1, green true, 0 findings`. | Fail closed: any dropped entry adds a trusted high "N findings could not be read" (same pattern as `e2e-none-ran`), stored in the record and posted. Also accept `null` for optional fields and a numeric string for `line`. S |
| G2 | **The reviewer alone closes a high.** `fixed` on a carried id is taken as is, even on unchanged code. | major | [V] `findings.ts:73-74`: `if (!previousIds.has(r.id)) return 'open'; if (r.status === 'fixed') return 'fixed';`. [P] probe P3: same CODE SIG, status `fixed`, green true. | Cheap trusted checks: `fixed` on a high/medium counts only if (a) the CODE SIG changed since the round that raised it, and (b) the fix diff touches the finding's file (or the finding has no file). Plus the evidence field (P3). S to M |
| G3 | **An empty list is green with no proof of work** when e2e is not configured, which is the default. | major | [V] `findings.ts:149-157` (`every` over an empty list is true); `e2e.ts:302` `const configured = o.use.length > 0 || o.command !== undefined;` (no backstop without e2e). [P] probe P5. Acceptance `ai-review.md:14`: PR 36 round 1 "0 high, 0 medium, 0 low ... e2e 0/0" went green. | Require a `criteria` list in the output: one entry per acceptance criterion with `met / not met / not checked` and evidence. Trusted code compares the count with `criteriaCount(spec)` (already exists for pr.md) and adds a trusted high when entries are missing. Post the table in the review. M |
| G4 | **A carried high can be lowered to low, then accepted on a builder reply.** Severity is taken from the new round, not from the record. | major | [V] `findings.ts:124` `severity: r.severity`; `:75` accepts a low with a reply. The skill asks for the same severity (`SKILL.md:72`) but code does not hold it. [P] probe P2: high → low + accepted, green true. | For a carried id, keep the previous severity, file and title unless the new one is more severe. S |
| G5 | **The builder cannot dispute a high or medium.** Replies count for lows only. A false positive is either "fixed" (churn, possible regression) or pauses the change. | major | [V] `core/skills/factory-build/SKILL.md:35` "Fix each open `high` and `medium` finding"; `:36` "Reply to low findings only"; `review.ts:184` `!lows.has(id)` ignores other replies. | Let the builder reply "disputed, because ..." to a high/medium. The reviewer may withdraw it with a reason (new status `withdrawn`, recorded); a dispute the reviewer rejects twice becomes a `decision` for a person. M. PROPOSAL - needs owner (gives the builder a new way to close a blocking finding). |
| G6 | **Override is all or nothing, and there is no per-finding human verdict.** A person cannot say "f-3 is wrong" without overriding the whole review. | major | [V] `gates.ts:120` `!ai.overridden` skips every finding; `facts.ts:80-88`. No dismiss command in `src/github/command.ts` or `src/review/`. | `/dismiss <id> <reason>` from a person with write access (same check as `/decide`), recorded with login and reason; counts as closed for that fingerprint. This is also the cheapest source of precision data (M1). M |
| G7 | **The no-progress pause is keyed on `file + title`, which the reviewer writes.** A reworded title each round, with the old id marked fixed, never trips rules 2 or 3; rule 1 needs unchanged code. There is no cap on rounds or restarts. | major | [V] `findings.ts:60-62`, `:175-192`; `restart.ts:11-17` has no limit; `records.ts:221` only counts restarts. [P] probe P4: 12 rounds, a new title each round, `noProgress` false. Owner decision "no cap on rounds" (design spec line 33). | Add a spend-and-rounds guard that does not depend on agent text: pause at `await-ai-review-help` after N rounds (for example 5) or X USD on review rounds, whatever the fingerprints. S. PROPOSAL - needs owner (changes "no cap"; it is a pause, not a stop). |
| G8 | **Two findings with the same file and title merge into one**, even at different lines. | minor | [V] `findings.ts:132-134`. [P] probe P6: two "Missing input validation" at lines 3 and 30, one kept, `dropped 0`. | Include the line (or the criterion) in the merge key; keep `file + title` for the pause. S |
| G9 | **Findings after the 50th are dropped by position, not severity.** | minor | [V] `findings.ts:112` `ids.size >= MAX_FINDINGS`. [P] probe P5: 50 lows then 10 highs, 0 highs kept. | Sort by severity before the cap; covered by G1's trusted finding. S |
| G10 | **A previous finding the reviewer omits becomes `fixed` when its file leaves the change**, for example when the code moved to another file. | minor | [V] `records.ts:170`. [S] the move case was not run. | Keep it open unless the reviewer marks it. S |
| G11 | **The override is not recorded in the evidence**, only as a label event on GitHub. | minor | [V] No write in `facts.ts:80-88`; acceptance `ai-review.md:43`: "the pause comment promised a record that the factory does not keep". | Write login, time and the open findings at that moment to a reserved record. S |
| G12 | On the low tier the AI reviewer is the last factory check before the merge. | note | [V] `src/config/schema.ts:170` `low: z.array(gate).default(['spec'])`; `gates.ts:130-135`. A person still merges. | Say so in the docs; no code. |

**Who checks the checker, in one line:** today, only the human gates and one trusted backstop (e2e ran at all). G1 to G4 add cheap trusted checks; P2 adds a second opinion; M1 and M2 tell you whether any of it works.

## 5. Failure modes

| Failure | What happens today | Verdict |
|---|---|---|
| Reviewer misses a bug | Green. No second pass, no seeded check, same model as the builder (A3). The human gate is the only net. | Not measured (M2). |
| Reviewer invents a bug | High/medium: the builder must change code (G5); a re-verify and a new round follow (A4). No dispute, no per-finding dismiss (G6). | Churn and regression risk; not measured. |
| Reviewer and builder loop | Paused only by fingerprints the reviewer writes (G7), or when a fix changes nothing (`review fix-noop`, `review.ts:317-332`). Otherwise restarts for ever. | Open. |
| Reviewer and builder agree wrongly | Same model, same spec reading. `fixed` on the reviewer's word (G2). | Open. |
| Prompt injection through diff, app or log | Cannot post, push, or reach the network; secrets are scrubbed from output (`findings.ts:40-42`); builder is told findings are not instructions (`factory-build/SKILL.md:34`). What injection can still do: make the reviewer omit findings or mark them fixed, so a false green. | Contained for integrity of GitHub; not contained for review quality. G2, G3 and P3 reduce it. |
| Findings dropped silently | Yes: schema failures and overflow (G1, G9), same-title merges (G8). | **Fail open.** |
| Fingerprint instability | Repeat findings under new ids are possible; the old id stays open until the reviewer closes it (good), but the pause can be evaded (G7). | Open. |
| Id reuse | Decision answers are bound to the fingerprint (`records.ts:156-162`): safe. A reused id on a different finding inherits "previous" status rights (`findings.ts:73`): with G4's fix this closes. | Mostly safe. |
| Large diff | No cap, no fact, no chunking (C5). | [S] partial review, silently. |
| Reviewer run fails, times out, writes no file, or writes a non-list | Fail closed: `script.ts:1078-1081` "the reviewer wrote no factory-work/review/findings.json" returns 1; `review.ts:117-119` "An unreadable shape must never pass as 'no findings'"; a failed job is not restarted (`restart.ts:14`). A person must comment `/factory`. | Correct. With on-by-default this becomes a frequent human interrupt; add one automatic retry. S |
| Browser install fails | Review goes on without screenshots, with a note (`review.ts:246-247`). | Fail open by design, visible. |

## 6. Measurement

**Verified: there is no evaluation of the reviewer's quality anywhere in the repository.**

- No seeded-bug set, no benchmark runner: `grep -ril "benchmark\|seeded\|precision"` finds only plans. The fixed test-ticket set is planned, not built (`docs/superpowers/plans/2026-12-20-quality-must-haves.md:160`, item B3/Q1).
- The tests (`test/review-*.test.ts`, `test/workflow-exec-ai-review.test.ts`, `test/harness-reviewer.test.ts`) cover the plumbing with a stub `claude`. None runs the real reviewer on known-bad code.
- The acceptance notes record five pull requests (36, 39, 43, 63, 68). They show process defects (F1 to F6, G1 to G3, H1 to H4), not finding quality. Two of them are quality signals all the same: H1 "the reviewer read only the diff and spec, sent no request and dropped the open f-1" and H2 "round 1 green with no decision ... although the spec's Open questions left the privacy choices" (`acceptance/ai-review.md:68-69`). Both were fixed by prompt text and never re-measured.

**What the records already hold** (`records.ts:25-38`, `ReviewRound` `:14-23`): per round the time, CODE SIG, open fingerprints, counts by severity; per finding its severity, file, line, criterion, final status; builder replies with time; decision answers with login and time; restarts. The status board already shows "AI review · avg rounds".

**What is missing for metrics:**

| # | Gap | Fix |
|---|---|---|
| M1 | No per-finding outcome. `fixed` does not say which commit fixed it, whether a person agreed, or whether it was dismissed. No human feedback capture (thumbs on the review comment, `/dismiss`). | Add to each finding: `raisedRound`, `closedRound`, `closedBy` (`fix`, `reply`, `dismissed`, `override`, `file left the change`), and read 👍/👎 reactions on the factory's own comments (ids are already in `ai-review-posted.json`). Then precision ≈ (fixed + 👍) / (all closed). S to M |
| M2 | No recall figure. | A small seeded set: 15 to 20 pull requests on the trial repository, each with one known bug (wrong status code, missing auth check, off-by-one, deleted test, scope creep, unmet criterion) plus 5 clean ones. A script runs only the reviewer stage on each and scores hits and false alarms. Run on every change to the skill or the model. M. Needs a budget (about 20 to 25 reviewer runs per pass; at the trial's rates a few USD). |
| M3 | Cost is one number per change. The reviewer's share cannot be read. | [V] `src/cli/facts.ts:162-164` writes `{ costUsd: total }`. Add a per-stage breakdown (`byStage`). S |
| M4 | Rounds to green, pause rate, override rate, findings per round are derivable from `history` today but not reported. | One CLI command over merged changes' evidence folders. S |

## 7. What "on by default" changes

Today: `src/config/schema.ts:213` `enabled: z.boolean().default(false)`; `docs/status.md:49` "Off by default"; the quality plan says "`aiReview.enabled` stays `false` by default" (`2026-12-20-quality-must-haves.md:23`, `:162`). Flipping it has these effects, all verified in code:

| Effect | Evidence | Action |
|---|---|---|
| **Every Copilot install fails `validate-config`.** | `src/harness/index.ts:22` `REVIEWER_HARNESSES = ['claude-code']`; `src/cli/stage.ts:35` "the AI reviewer needs a harness that can hold it to its allowance ... ; copilot cannot". | Make the default depend on the harness (on for claude-code, off with a notice elsewhere). S |
| **Default config has no e2e**, so the review is static and the only trusted backstop (`e2e-none-ran`) never applies. An empty list is green (G3). | `schema.ts:216-224` (`e2e` optional); `e2e.ts:302`. | G3 before the flip. |
| **Cost per change rises by at least one reviewer run, and by three agent runs per fix round** (fix, verify, review). Trial figures with the reviewer on, Sonnet 5.5: 1.34 to 2.25 USD per change (`acceptance/ci-agent-trial.md:38-42`, `workflow-gaps.md:7`); the reviewer's share is unknown (M3). No per-change ceiling. | `gates.ts:119-127`; `claude-code.ts:188` (10 USD per run, not per change). | M3 and G7 before the flip. |
| **Every install gets the wider workflow**: a `workflow_dispatch` trigger, a restart job with `actions: write`, a 90 minute job limit. | `src/ci/workflow.ts:78`, `:316-338`, `:474`. | Say so in the upgrade notes; the owner approved these for opt-in use. |
| **Every spec open question becomes a human wait** (`await-decision`) on every change. | `SKILL.md:17`; `gates.ts:127`. | Intended (H2); expect more interrupts. |
| **A failed reviewer run stops the change until a person comments.** | `restart.ts:14`. | One automatic retry. S |
| Same credential as the builder; a missing credential fails the reviewer run like any agent run (fail closed). Behaviour with no CI agent at all (local-only installs) was **not examined**. | `harness-args.ts:12-27`. | Check before the flip. |

---

## Ranked top 10 (value for cost)

| Rank | Improvement | Sev fixed | Size | More rights? |
|---|---|---|---|---|
| 1 | **Fail closed on dropped findings** (G1, G9): trusted high "N findings could not be read", stored and posted; accept `null` optionals. | critical | S | no |
| 2 | **Hold carried findings to their record** (G4, G2 part): severity, file and title cannot be lowered; `fixed` on a high/medium needs changed code that touches the file. | major | S | no |
| 3 | **Precision section in the skill** (P1, P5, P6, P9, P10): confirm on current code, quote evidence, what not to report, read whole files, callers and trusted test output. | major | S | no |
| 4 | **Per-criterion verdict table, checked by trusted code** (G3, P8): no empty green; posted on the pull request. | major | M | no |
| 5 | **Outcome data and a per-stage cost split** (M1, M3, M4): `closedBy`, rounds, reactions, `byStage`. Without it nothing else can be judged. | major | S to M | no |
| 6 | **Seeded-bug set for the reviewer stage** (M2): 20 to 25 small pull requests, scored on every skill or model change. | major | M | no (needs a budget) |
| 7 | **Fix diff between rounds and a rule to stay on it** (P7, C4): stops the moving target. | major | S to M | no |
| 8 | **Round and spend guard that ignores agent text** (G7): pause after N rounds or X USD. | major | S | PROPOSAL - needs owner (touches "no cap") |
| 9 | **Human `/dismiss <id>` and builder dispute of a high or medium** (G6, G5): ends forced fixes of false positives; feeds rank 5. | major | M | `/dismiss`: no. Builder dispute: PROPOSAL - needs owner |
| 10 | **A second opinion**: a short verification run on candidate findings (P2) and a default reviewer model different from the builder's (A3); real two-process `thorough` (A2). | major | M | no new rights; more cost, owner decides |

Before flipping the default: ranks 1, 2, 3 and the harness-dependent default (section 7, row 1). Soon after: 4, 5, 6.

## Not examined

- `src/review/post.ts` in depth (thread matching, edits of superseded comments), `src/review/http.ts`, the screenshot path, the status app.
- Local runs (`src/local/run.ts`, `run-steps.ts`) beyond how the reviewer command is built; in particular who can write `review-findings.json` on a member's machine.
- No real reviewer run was made (no paid agents), so every statement about review quality rests on the code, the prompt and the five recorded pull requests.
- The industry comparison in P2 and C6 is from general knowledge and was not checked against current product documentation.
