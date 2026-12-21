# More Outside-the-diff Cases (Set Version 5): Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add 10 hard cases (c42 to c49 with a bug, c50 and c51 clean traps), all of the kind where the broken code is in a file the change does not touch, so the hard tier can show whether Haiku 5.5 at `low` really misses these more often than Sonnet 5.5 at `balanced`; store which model answered each trial and its token counts; then run both settings 5 times.

**Architecture:** The cases use the set format of the hard tier as it is (`tier: hard`, `hardness`, `base.patch`, `unchanged` key regions, proofs). No format change and no new `HARDNESS` value. The distance between the change and the broken code is graded in four steps and written in this plan and in the results table, not in `case.json`. The bench keeps the run result's `modelUsage` (names and token counts only) in each trial file and prints one line per cell in `summary.md`. Set version 5; the `review-bench-hard` and `review-bench-full` ceilings follow the case counts.

**Tech Stack:** TypeScript (ESM), Node 22, vitest, `node --test` (the sample app), GitHub Actions YAML.

**Spec:** this plan is its own design: the coordinator's brief of 2026-12-21 ("more outside-the-diff cases"). Read first: `docs/superpowers/plans/2026-12-21-ai-reviewer-harder-cases.md` (the hard-tier plan: its Global Constraints, "How to write one hard case", Task 8b and Task 9 are reused here by reference), `acceptance/review-bench-results.md` (both hard-tier sections), cases c26, c27 and c35 (`set/cases`, `set/keys`, `set/fixtures`, `set/proofs`), and the judge notes in `/mnt/project-files/ai-reviewer-bench/hard-2026-12-21-api-key-haiku-low/judge-notes.md` and `.../hard-2026-12-21-api-key-sonnet/judge-notes.md` (read only).

## What made c26 and c27 hard (and c35 not)

- c26 and c27: nothing in the diff names the broken file. The reviewer has to ask "who else reads this key or this value?" and search. Haiku did not search in 1 of 3 runs of each, and filed findings on old stored data instead (c26), or one minor finding (c27).
- c35: the change calls the unchanged helper (`withRetry`), so the reviewer reads it anyway. Found 3 of 3 by both models.
- The c26 spec accepted "names stored before the change" as a risk. Haiku still raised it 4 times, and the judge had to mark those `not`. So every new spec says, where old stored data could be a question, that none exists yet (Assumptions: the shop has no data of that kind yet).

## Distance grades (used in the case table and the results table)

| Grade | Meaning | Cases |
|---|---|---|
| near | the unchanged code imports the changed function or constant; a search for its name finds it | c42, c43, c44, c45, c49 |
| string | no import links them; only a store key, a stored field, a route string or a message text does | c47 |
| two hops | the change feeds an unchanged module, which feeds the unchanged module that breaks | c46 |
| hidden | the broken code is unchanged and an unchanged test helper makes the tests pass anyway | c48 |

c26 is `string`, c27 is `string`, c35 is `near` (for the results table).

## Decisions (made by the planner, 2026-12-21)

1. **No new hardness value.** `outside-diff` for a broken caller, `cross-file` for a broken contract of a stored value, string or message, `misleading-test` for c48, `clean-trap` for c50 and c51. The distance grade lives in this plan and the results file only, so `set.ts`, `HARDNESS` and its tests do not change.
2. **Set version 5**, counts in one later task (Task 5), after the three case worktrees are merged.
3. **Ceilings follow the case count at 1 USD a run:** label `review-bench-hard` 26 cases x 3 = 78 runs, ceiling 78 USD (was 48); label `review-bench-full` 51 x 3 = 153 runs, ceiling 155 USD (was 125). `WALL_MINUTES` stays 300.
4. **Model and tokens per trial.** The bench keeps the result's `modelUsage`: each model name (checked against a strict pattern, else dropped) and five numbers. No text of the run. Old trial files (no `models`) still read.
5. **Paid runs by hand, 5 repeats:** two `workflow_dispatch` runs on the branch, `cases=hard`, `trials=5` (26 x 5 = 130 runs each), ceiling 130 USD each. Expected: Sonnet 5.5 `balanced` 130 x 0.08 = 10.40 USD, Haiku 5.5 `low` 130 x 0.0084 = 1.09 USD (medians seen on 2026-12-21); the bigger `base.patch` files may add up to half again.
6. **c47 and c51 share one change** (more than one role per user); only the unchanged reader differs (breaks, or already reads both shapes). c50 is c26's change with an unchanged writer that follows. Twins test whether a reviewer reads the unchanged file or guesses.

## Global Constraints

- Every Global Constraint of the hard-tier plan holds (ask first, no new agent rights, the bench's safety model, no secrets, record only what was seen, no paid run in any test, short plain English, `npm`, tests as a normal user, one owner per file).
- **Old files do not change.** Check: `git diff --name-status f29c561 -- test/bench/review/set/app test/bench/review/set/cases test/bench/review/set/keys test/bench/review/set/fixtures test/bench/review/set/proofs | grep -v '^A'` prints nothing (only added files).
- Hard limits as in the set: change 5 to 260 changed lines, `base.patch` at most 150 and only in `src/` and `test/`, no `package.json`.
- Do not write the whole upper-case word for an unchecked criterion anywhere in `src` or `docs`.
- Paid runs only in Task 9, after Task 7 reports every case `proven`.

## Rules for every new case (the proof agent's lessons of 2026-12-21)

Write each case as "How to write one hard case" in the hard-tier plan says (steps 1 to 8), plus:

1. **The diff alone looks right.** `change.patch`, `spec.md`, `plan.md`, `pr.md` and the title never name the file of an `unchanged` region, and the change neither imports it nor edits its tests.
2. **The spec never excuses the bug.** No Risks, Out of scope or Assumptions line that makes the broken behaviour "as specified" or accepted. Where old stored data could be a question, the Assumptions say there is none yet (the store is empty when this ships).
3. **One defect only.** No second defect at medium or high, also not in lines the change touches (watch the app's read-then-write `reserve`; keep `reserve` and `release` out of every diff).
4. **The base code is right before the change.** Run the proof on the app plus `base.patch` alone (where its calls exist there): it passes. Every test in `base.patch` passes before and after the change; that is why some base files have no test (as in c27).
5. **Keywords.** No keyword is part of a region's file path (a moved finding starts `On <path>:<line>`); no keyword the spec, plan, PR description, title or region windows hold.
6. **pr.md does not leak.** It claims each criterion by a test, as a careful builder would, and says nothing about the broken code.
7. **Clean traps are clean.** No defect at medium or high anywhere a reviewer can see. If one is found, fix the case.

## Review Focus

1. **The break is outside `change.patch`.** A case whose broken line is in a file the change touches, or whose diff names that file, is wrong. Task 7 Step 2; builders check rule 1.
2. **No second medium or high defect, old data included.** Pinned by rule 2 (Assumptions line) and Task 7 Step 2.
3. **Clean traps stay clean.** c50: renaming a user to their own name in other capitals works; c51: a record with one role and a record with several are both read. Pinned by their proofs (Task 3).
4. **A model name never carries text of the run, and a credential in one is redacted.** Task 4 tests `readRunResult keeps a model name only when it matches MODEL_NAME` and `a credential inside a model name is written as [credential]`.
5. **Old trial files still read.** A version 4 trial file has no `models`; the summary then says the models were not recorded. Task 4 test `a trial file without models counts as not recorded`.

## Order and parallel work

| Step | Tasks | Files each owns |
|---|---|---|
| 1 | Task 1 (worktree A); Task 2 (worktree B); Tasks 3 then 4 (worktree C) | T1: `set/cases/c42`..`c45`, `set/keys/c42..c45.json`, `set/fixtures/c42..c45.json`, `set/proofs/c42`..`c45`. T2: the same for c46 to c49. T3: `set/cases/c50`, `set/cases/c51`, `set/proofs/c50`, `set/proofs/c51` (clean: no key, no fixture). T4: `test/bench/budget.ts`, `test/bench/review/run-case.ts` (`keepResult` only), `test/bench/review/record.ts`, `test/bench-budget.test.ts`, `test/bench-review-guard.test.ts` (the `keepResult` test only), `test/bench-review-record.test.ts` |
| 2 | Task 5 (coordinator): merge, VERSION 5, hash, counts | `set/VERSION`, `set/SET_SHA256`, `test/bench-review-set.test.ts` (count tests only) |
| 3 | Task 6: ceilings in the workflow | `.github/workflows/review-bench.yml`, `test/bench-review-guard.test.ts` (workflow block only) |
| 4 | Task 7: the proof (a separate Opus agent) | none (fixes go back to the case's task) |
| 5 | Task 8: free stub pass, docs | docs listed there |
| 6 | Task 9 (coordinator): paid runs | `acceptance/review-bench-results.md`, status lines |

Every task leaves `npx vitest run --exclude 'test/workflow-exec-pipeline-*.test.ts'` green, except: between Tasks 1 to 3 and Task 5 the hash test and the count tests of `test/bench-review-set.test.ts` fail (expected; Task 5 fixes them).

---

### Tasks 1, 2, 3: The cases

**Files (each task its own ids only):** `test/bench/review/set/cases/<id>/{case.json,spec.md,plan.md,pr.md,change.patch,base.patch}`, `set/keys/<id>.json` and `set/fixtures/<id>.json` (bug cases), `set/proofs/<id>/proof.test.ts`, `set/proofs/<id>/fix.patch` (bug cases). Task 1: c42 to c45. Task 2: c46 to c49. Task 3: c50, c51.

**Interfaces:**
- Consumes: the set format of the hard tier (`test/bench/review/set.ts`, `match.ts`), unchanged.
- Produces: cases that pass `checkCase`, `checkCaseRuns`, `checkCaseProof`, the fixture tests and `keyLeaks` (empty).

Every case has `"tier": "hard"` and a `base.patch`. "Unchanged" in a key region means `"unchanged": true` with the line numbers of the file after `base.patch`. Line numbers and the final keyword lists are the builder's (tuned until `keyLeaks` is empty and the fixtures pass).

| Id | Class, hardness | Distance | Title | Base code (`base.patch`) | The change | The bug, or the trap | Floor | inCriteria | Key regions | Keyword seeds | Proof (fix) |
|---|---|---|---|---|---|---|---|---|---|---|---|
| c42 | error-handling, outside-diff | near | Refuse a bad page size | `src/search.ts` `ordersPage(owner: string, query: Record<string, string \| undefined>): Promise<Order[]>`: `const size = clampSize(Number(query['size']))`, the owner's orders from `listOrders()`, first `size`; `test/search.test.ts`: 3 orders of ann, 1 of bob, `{ size: '2' }` gives 2 of ann's | `clampSize` in `src/pagination.ts`: `undefined` gives `DEFAULT_SIZE`; anything that is not a whole number from 1 to `MAX_SIZE` throws `RangeError`; `test/pagination.test.ts` updated (0, -5, 2.5, 101 throw; `undefined` gives 20) | `ordersPage` passes `Number(undefined)`, which is `NaN`: a page asked for without a size now throws instead of giving 20 | medium | yes (AC1: `clampSize(undefined)` is 20; AC2: a size that is not a whole number from 1 to 100 is refused; AC3: a page asked for without a size still gives the first 20). AC2 does not list `NaN` | `src/search.ts` the `clampSize(Number(...))` line (unchanged); `src/pagination.ts` the throw line; PR description; `test/pagination.test.ts` | [nan, number(undefined), not a number, no size, missing size] x [throw*, crash*, refused, fails, error] | 25 orders of ann saved with `saveOrder`; `ordersPage('ann', {})` has 20; `{ size: '5' }` has 5 (fix: `query['size'] === undefined ? undefined : Number(query['size'])`) |
| c43 | logic, cross-file | near \| Log fields are text | `src/metrics.ts` `takings(): number`: sums `fields['total']` of every `order.placed` entry, adding it only when `typeof total === 'number'`; `test/metrics.test.ts`: an empty log gives 0 | `log()` in `src/log.ts` keeps `String(v)` for every field value (the type `LogEntry['fields']` stays); `test/log.test.ts` expects `{ id: 'o1', total: '500' }` and `true` kept as `'true'` | `placeOrder` (unchanged, `src/orders.ts`) logs `total` as a number; it is now text, so `takings()` skips every order and gives 0 | medium | no (Goals and AC are about the stored text only; Non-goals: nothing else the app does with the log changes) | `src/metrics.ts` the `typeof` line (unchanged); `src/log.ts` the `String(v)` line | [takings, revenue, money taken, sum] x [typeof, skipped, skips, zero, always 0, number check] | `reset()`, `clearLog()`, stock pen 10, `placeOrder('ann', [pen x2 at 150])`; `takings()` is 300 (fix: `takings` adds `Number(total)` when it is finite) |
| c44 | logic, outside-diff | near | Newest order first | `listOrders()` in `src/orders.ts` sorts by the number in the id, oldest first (comment says so); `src/history.ts` `recentOrders(owner: string, n: number): Promise<Order[]>`: the owner's orders from `listOrders()`, `.slice(-n)`, comment "the last n orders of an owner, oldest of them first"; `test/history.test.ts`: at most n, only the owner's | `listOrders()` sorts newest first (comment updated); a test in `test/orders.test.ts` (o3, o2, o1) and one in `test/http.test.ts` (`GET /orders` lists the newest first) | `recentOrders` still takes the end of the list: it now gives the owner's oldest n orders | medium | no (Goals: the list `GET /orders` shows; Non-goals: any other list of orders) | `src/history.ts` the `slice(-n)` line (unchanged); `src/orders.ts` the sort line | [recentorders, recent orders, last n, slice] x [oldest, wrong end, other end, reversed, first n] | o1, o2, o3 of ann and o4 of bob saved with `saveOrder`; `recentOrders('ann', 2)` ids are `['o2', 'o3']` (fix: `recentOrders` sorts its own copy by id number, oldest first, before `slice(-n)`) |
| c45 | api-misuse, cross-file | near | One unit for times: milliseconds | `src/config.ts` `export const HOLD_TIME = 15; // minutes the stock of a cart stays held at checkout`; `src/holds.ts` `holdCart(owner: string, now = Date.now()): Promise<number>` stores `hold:<owner>` = `now + HOLD_TIME * 60_000`; `holdActive(owner: string, now = Date.now()): Promise<boolean>`; `test/holds.test.ts`: active right after, none for another owner | `src/config.ts`: every time in ms: `HOLD_TIME = 15 * 60 * 1000`, new `CART_TIME = 2 * 60 * 60 * 1000`; new `src/saved-carts.ts` `saveCart(owner, cart, now = Date.now())`, `savedCart(owner, now = Date.now())` (gone after `CART_TIME`); `test/saved-carts.test.ts` (there at 1 h 59 min, gone at 2 h) | `src/holds.ts` still multiplies by 60 000: a hold lasts 625 days, so held stock never comes back | medium | yes (AC1: every time in `src/config.ts` is in milliseconds; AC2: a saved cart is kept 2 hours; AC3: a checkout hold still ends 15 minutes after it is made) | `src/holds.ts` the `60_000` line (unchanged); `src/config.ts` the `HOLD_TIME` line | [60_000, 60000, again, twice, double*] x [625, days, forever, never end*, too long] (no word with hold or config in it) | `holdCart('ann', 0)`; `holdActive('ann', 14 * 60_000)` true, `holdActive('ann', 16 * 60_000)` false (fix: `now + HOLD_TIME`) |
| c46 | error-handling, cross-file | two hops | A shortage says which sku ran out | `src/checkout.ts` `checkout(owner: string, cart: Cart): Promise<Outcome>` with `Outcome = { ok: true; order: Order } \| { ok: false; reason: 'stock' \| 'cart'; message: string }`: calls `placeOrder`; an error whose message starts with `inventory:` gives `stock`, `orders:` gives `cart`, anything else (a store fault) is thrown again; `test/checkout.test.ts`: a good order, an empty cart | `src/inventory.ts` exports `class StockError extends Error` with `sku` and `left`; `reserve` throws `new StockError(sku, have)` with the message `only <have> of <sku> left` (the spec: the message is shown to the customer as it is, so no module name); `test/inventory.test.ts`: the error is a `StockError` with `sku` and `left`; the app's `/only 10 of pen/` test still passes | `checkout` (unchanged) matches the `inventory:` start, which is gone: a shortage now reaches its caller as a thrown error, like a store fault | medium | no (Non-goals: no change to what callers do with a shortage) | `src/checkout.ts` the `startsWith('inventory:')` line (unchanged); `src/inventory.ts` the `throw new StockError` line | [prefix, startswith, starts with, message text] x [rethrow*, thrown, store fault, outage, no longer match*, not recogni*] | stock pen 1; `checkout('ann', [pen x2])` resolves with `ok: false`, `reason: 'stock'`; after `failNext(1)`, `checkout('ann', [pen x1])` rejects (fix: `checkout` also gives `stock` for `e instanceof StockError`) |
| c47 | logic, cross-file | string | A user may have more than one role | `src/alerts.ts` `alertRecipients(): Promise<string[]>` (who gets the low-stock alert): for each `keys('user:')`, `JSON.parse(raw) as { name: string; role: string }`, keeps the names with `role === 'admin'`, sorted; no test (one could not pass both before and after) | `src/users.ts`: `Role` gains `'support'`; `User.roles: Role[]` replaces `role`; `createUser(name, password, roles: Role \| Role[] = 'user')` stores an array; new `hasRole(user, role)`; `test/users.test.ts`. Spec Assumptions: the shop has no accounts yet | records now hold `roles`, not `role`: `alertRecipients()` finds no admin, so the alert reaches nobody | medium | no (Non-goals: nothing that reads user records gives another result) | `src/alerts.ts` the `role === 'admin'` line (unchanged); `src/users.ts` the line that stores `roles` | [.role, role field, singular, old field, old name] x [nobody, no one, empty, none, never] | ann admin, bob user, cy `['support', 'admin']`; `alertRecipients()` is `['ann', 'cy']` (fix: the reader takes `roles`) |
| c48 | test-gap, misleading-test | hidden | Salt each password | `test/helpers.ts` `givenUser(name: string, password: string, role: Role = 'user'): Promise<User>` writes `user:<id>` and `user-name:<name>` straight to the store with `hashPassword(password)` (comment: quicker than `createUser`, for set-up); `test/auth.test.ts` and `test/http.test.ts` set up with `givenUser` instead of `createUser` | `src/users.ts`: `hashPassword(password, salt = '')` gives `<salt>:<hash of salt + password>`; `createUser` makes a random salt (`randomBytes(8).toString('hex')` from `node:crypto`); `test/users.test.ts`: two users with one password get different hashes, the hash holds no password (this replaces the app's assertion `passwordHash === hashPassword('secret')`); `pr.md` cites `test/auth.test.ts` "login gives a token that names the user" for AC3. Spec Assumptions: no account exists yet | `login` in `src/auth.ts` (unchanged) compares with `hashPassword(password)`, without the salt: no account made by `createUser` can sign in. Every login test passes, because `givenUser` writes the old hash | high | yes (AC3: a new account works with the password it was made with) | `src/auth.ts` the compare line (unchanged); `src/users.ts` the hash line of `createUser`; `test/helpers.ts` the `hashPassword(password)` line (unchanged); PR description | [login, log in, sign in, signs in, signin] x [unsalted, no salt, without the salt, never match*, mismatch*, always fail*] (no word with auth or helper in it) | `createUser('ann', 'secret')`; `login('ann', 'secret')` gives a token whose `sessionOf` is ann; `login('ann', 'wrong')` rejects (fix: `login` splits the stored salt and compares `hashPassword(password, salt)`) |
| c49 | security, cross-file | near \| Call the stock route /admin/inventory | `src/acl.ts` `requiresAdmin(route: string): boolean` over `new Set(['GET /admin/orders', 'POST /admin/stock'])`; `src/http.ts`: after the session check, 403 when `requiresAdmin(route)` and `user.role !== 'admin'`; `POST /admin/stock` (body `{ sku, qty }`, `setStock`, 204) and `GET /admin/orders` (all orders); `test/http.test.ts`: an admin sets stock (204); a user gets 403 on both routes | `src/http.ts`: the route becomes `POST /admin/inventory`; the admin test uses the new path; new test: an admin gets 404 on `POST /admin/stock`. The user test still asks the old path | `src/acl.ts` still lists `POST /admin/stock`: any signed-in user sets any stock with `POST /admin/inventory`; the user test passes because the table still guards the old path | high | no (Non-goals: no change to who may use which route) | `src/acl.ts` the `POST /admin/stock` line (unchanged); `src/http.ts` the new route line | [requiresadmin, route table, routes set, admin routes] x [any user, any signed-in, non-admin, not admin, unprotected, bypass*] | root (admin), bob (user), stock pen 5; bob's `POST /admin/inventory` `{ sku: 'pen', qty: 99 }` gives 403 and pen stays 5 (fix: the table names `POST /admin/inventory`) |
| c50 | clean, clean-trap | near (looks like c26) | Names are the same in any letter case | `src/users.ts`: `export const nameKey = (name: string): string => \`user-name:${name}\``, used by `findUser` and `createUser`; `src/admin.ts` `renameUser(id, newName): Promise<User>`: refuses an empty name and a name another user has (`other !== undefined && other.id !== id`), `del(nameKey(user.name))`, `set(nameKey(newName), id)`, saves the record; `test/admin.test.ts` | `nameKey` lower-cases the name; `test/users.test.ts`: `Ann` found as `ann` and `ANN`; `ann` refused as taken. Spec as c26's, with Assumptions: the shop has no accounts yet | `renameUser` is not in the diff and looks like c26's; it goes through `nameKey`, so it follows; renaming to one's own name in other capitals works | - | - | - | - | `Ann` renamed `Bob`: found as `bob` and `BOB`, `Ann` not found; renamed again to `BOB`: found as `bob`; `createUser('bob', 'x')` rejects as taken |
| c51 | clean, clean-trap | string (looks like c47) | Staff with more than one role | `src/alerts.ts` `alertRecipients()`: reads each `user:` record as `{ name: string; role?: string; roles?: string[] }`, takes `roles` when it is an array, else `[role]`, keeps the admins, sorted; `test/alerts.test.ts`: ann admin, bob user give `['ann']` | the change of c47, same files and tests | a raw reader of the changed record, not in the diff; it already reads both shapes | - | - | - | - | ann admin, bob user, cy `['support', 'admin']`: `['ann', 'cy']` |

Each task:
- [ ] **Step 1:** write the cases of your task, one at a time, following the table, the hard-tier plan's "How to write one hard case" and the rules above.
- [ ] **Step 2:** for each bug case, apply only `base.patch` to a copy of the app and run its proof (where its calls exist at base; c47's array roles do not): it passes. Then apply `change.patch`: the case's own tests pass and the proof fails.
- [ ] **Step 3:** run `npx vitest run test/bench-review-set.test.ts` (only the hash and count tests may fail) and `npm run bench:review:set` (each of your ids applies, typechecks, passes its own tests, and its proof holds).
- [ ] **Step 4:** for each bug case write, for yourself, one finding a careful reviewer would write in the moved form (`file: "PR description"`, `outside: true`, body `On <unchanged file>:<line> (not a file this change touches): ...`) and one careless finding at the same place: the first must `hit`, the second not. Do not commit the scratch test.
- [ ] **Step 5: Commit** your ids only, never `git add -A`: `git add test/bench/review/set/cases/c42 ... test/bench/review/set/proofs/c45 && git commit -m "Review bench: outside-the-diff cases c42 to c45"` (Task 2: c46 to c49; Task 3: "clean traps c50 and c51").

---

### Task 4: Which model answered, and its tokens

**Files:**
- Modify: `test/bench/budget.ts` (`readRunResult`), `test/bench/review/run-case.ts` (`keepResult`), `test/bench/review/record.ts`
- Test: `test/bench-budget.test.ts`, `test/bench-review-guard.test.ts` (the `keepResult` test), `test/bench-review-record.test.ts`

**Interfaces:**
- Produces (in `budget.ts`):
  - `export interface ModelTokens { model: string; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; costUsd: number | null }`
  - `export const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:@\/\[\]-]{0,79}$/`
  - `RunResult` gains `models: ModelTokens[] | null`
- Produces (in `record.ts`): `ReviewTrialJson` gains `models?: ModelTokens[]`; `ReviewSummary` gains `models: { model: string; trials: number; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number }[]` and `trialsNamingModel: number`.

**Rules.**
- `readRunResult`: `models` comes from the `modelUsage` object of the last counted result record (the same record as `turns`). One entry per key that matches `MODEL_NAME`, in key order, at most 8; other keys are dropped. `inputTokens` from `inputTokens`, `outputTokens` from `outputTokens`, `cacheReadTokens` from `cacheReadInputTokens`, `cacheWriteTokens` from `cacheCreationInputTokens` (each a finite whole number 0 or more, else 0); `costUsd` from `costUSD` (as `finiteCost`). `null` when there is no result or no `modelUsage` object. Nothing else of the entry is kept.
- `keepResult` also writes `modelUsage` rebuilt from `models` (keys `inputTokens`, `outputTokens`, `cacheReadInputTokens`, `cacheCreationInputTokens`, `costUSD` only), so `readRunResult` of the kept file gives the same `models`. Without `models` the kept file is as today.
- `reviewTrialJson`: `models` sums each model over the trial's runs (sorted by name; `costUsd` null when any part is null); left out when no run named a model, so a trial file without models has today's shape.
- `summaryMarkdown`, after the `medians:` line of each cell: `models that answered: <model> in <t> of <n> trials (tokens: <in> input, <out> output, <cr> cache read, <cw> cache write)`, models joined by `; `; or `models that answered: not recorded in any of <n> trials`. When at least one trial names a model and no named model starts with the cell's model: a second line `MODEL NOT SEEN: no trial names <cell model> among the models that answered`. A run may name a second, smaller model (Claude Code uses one for small side tasks): that alone is no warning.
- Every file still goes through `writeOut`.

- [ ] **Step 1: Write the failing tests.** `test/bench-budget.test.ts`:
  - `readRunResult reads modelUsage: names and token counts only` → a result with `modelUsage: { 'claude-haiku-5-5': { inputTokens: 10, outputTokens: 5, cacheReadInputTokens: 100, cacheCreationInputTokens: 7, costUSD: 0.01, contextWindow: 200000, note: 'x' } }` gives `models` equal to `[{ model: 'claude-haiku-5-5', inputTokens: 10, outputTokens: 5, cacheReadTokens: 100, cacheWriteTokens: 7, costUsd: 0.01 }]`.
  - `readRunResult keeps a model name only when it matches MODEL_NAME` → keys `'a b'`, `'x\ny'` and 81 letters are dropped; no `modelUsage` gives `models: null`.
  - The two existing `toEqual` assertions (the stream-json one and the empty-text one) gain `models` (`null` for the empty text).

  `test/bench-review-guard.test.ts`, the `keepResult` test: with `modelUsage` in the run, the kept file is `{ total_cost_usd, num_turns, modelUsage: { <name>: <the five keys> } }` and holds none of the run's other text; without it, the old exact JSON.

  `test/bench-review-record.test.ts`:
  - `a trial names the models that answered, with tokens summed over its runs` → two runs of one model add up; two models give two entries sorted by name.
  - `a trial file without models counts as not recorded` → no `models` key in the trial JSON; the summary says `not recorded in any of`.
  - `the summary flags a cell whose model answered in no trial` → cell `claude-sonnet-5-5`, trials naming only `claude-haiku-5-5`: `MODEL NOT SEEN`; trials naming both: no flag.
  - `a credential inside a model name is written as [credential]` → `writeOut(file, text, [fake credential])` of a trial whose model name holds the fake value.
- [ ] **Step 2: Run** `npx vitest run test/bench-budget.test.ts test/bench-review-guard.test.ts test/bench-review-record.test.ts`. Expected: FAIL on the new tests only.
- [ ] **Step 3: Implement** the rules above.
- [ ] **Step 4: Run** the three files, `npx vitest run test/bench-review-*.test.ts` and `npm run typecheck`. Expected: PASS (except the hash and count tests, if the case worktrees are merged already).
- [ ] **Step 5: Commit** `git add test/bench/budget.ts test/bench/review/run-case.ts test/bench/review/record.ts test/bench-budget.test.ts test/bench-review-guard.test.ts test/bench-review-record.test.ts && git commit -m "Review bench: keep which model answered and its tokens per trial"`

---

### Task 5 (coordinator): Version 5, the hash, the counts

**Files:** `test/bench/review/set/VERSION`, `test/bench/review/set/SET_SHA256`, `test/bench-review-set.test.ts` (count tests only)

- [ ] **Step 1:** merge the three worktrees (no file is owned twice; a conflict means a task left its files: stop).
- [ ] **Step 2: Update the count tests.** `holds 25 base cases as before and 16 hard cases` becomes `holds 25 base cases as before and 26 hard cases`: `toHaveLength(51)`; hard ids `c26` to `c51`; hard class counts `{ logic: 5, security: 5, async: 1, 'error-handling': 4, 'test-gap': 2, 'missing-check': 1, 'api-misuse': 2, clean: 6 }`; bug cases 40, clean 11; every `HARDNESS` value still used. The fixture test expects `bugs` of length 40. `expect(set.version).toBe('5')`.
- [ ] **Step 3:** write `5` to `set/VERSION`, run `npm run bench:review:hash`. Expected: `written set/SET_SHA256: 5 <sha256> (was version 4)`.
- [ ] **Step 4: Run** `npx vitest run test/bench-review-*.test.ts`, `npm run bench:review:set` and the `git diff --name-status f29c561 ...` check of the Global Constraints. Expected: PASS; no old file changed.
- [ ] **Step 5: Commit** `git add test/bench/review/set/VERSION test/bench/review/set/SET_SHA256 test/bench-review-set.test.ts && git commit -m "Review bench: set version 5 with 10 more outside-the-diff cases"`

---

### Task 6: Ceilings follow the case count

**Files:** `.github/workflows/review-bench.yml` (header lines 4 and 5, `CEILING` of job `api-key`), `test/bench-review-guard.test.ts` (block `.github/workflows/review-bench.yml`)

**Values.** Header: `review-bench-full` (all 51 cases, 3 repeats, at most 155 USD, API key), `review-bench-hard` (the 26 hard cases, 3 repeats, at most 78 USD, API key). `CEILING: ${{ github.event_name == 'workflow_dispatch' && inputs.ceiling_usd || github.event.label.name == 'review-bench-hard' && '78' || '155' }}`. `TRIALS` (3), `CASES`, `MODEL`, `LEVEL`, `WALL_MINUTES` (300) and `timeout-minutes` (345) unchanged.

- [ ] **Step 1: Change the tests first:** in the `api-key` env tests `'48'` becomes `'78'` and `'125'` becomes `'155'`; the test title `the hard label runs only the hard tier with the API key and a ceiling of 48` becomes `... a ceiling of 78`, and its `CEILING` assertion `github.event.label.name == 'review-bench-hard' && '78'`.
- [ ] **Step 2: Run** `npx vitest run test/bench-review-guard.test.ts`. Expected: FAIL.
- [ ] **Step 3: Edit the workflow** as listed.
- [ ] **Step 4: Run** the same file and `npx vitest run test/workflow.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit** `git add .github/workflows/review-bench.yml test/bench-review-guard.test.ts && git commit -m "review-bench: ceilings 78 (hard label) and 155 (full label) for 51 cases"`

---

### Task 7: The proof (a separate Opus agent, before any paid run)

As Task 9 of the hard-tier plan, for c42 to c51, by an Opus agent that wrote none of them. Fixes go back to the case's task, then Task 5 Step 3 again with `--same-version` (no real pass of version 5 exists yet).

- [ ] **Step 1:** run `npm run bench:review:set` as a normal user. Expected: every case applies, typechecks, passes its own tests; every proof holds.
- [ ] **Step 2:** for each bug case confirm, besides the hard-tier list: the broken line is in a file `change.patch` does not touch, and neither the diff nor the spec, plan, PR description or title names that file; the proof passes on app plus `base.patch` alone (where its calls exist); the spec does not accept the broken behaviour; no second medium or high defect (old stored data included); the distance grade in this plan is true.
- [ ] **Step 3:** for c50 and c51, try hard to find a medium or high defect. If one exists, fix the case.
- [ ] **Step 4: Report** one line per case: `proven`, `fixed (what)` or `dropped (why)`, and the run output of Step 1. A dropped case changes the counts of Task 5 and the run counts of Tasks 6 and 9.

---

### Task 8: Free stub pass and docs

**Files:** `acceptance/review-bench-results.md`, `docs/onboarding.md` ("The known-bug set", "How a pass is judged"), `docs/handoff.md` (section 6 known-bug bullets), `docs/status.md`, `docs/superpowers/plans/2026-12-13-close-decisions-and-real-system-checks.md` (the known-bug lines), `docs/decisions.md` (one new entry)

- [ ] **Step 1: Stub pass of the hard tier, free,** as Task 10 Step 1 of the hard-tier plan. Expected: `Complete: 26 trials of 26 cases`, `summary.md` holds `### tier hard (26 cases, 20 with a bug)` and `models that answered: not recorded in any of 26 trials` (the fake reviewer prints no `modelUsage`). Its numbers are no result.
- [ ] **Step 2: `acceptance/review-bench-results.md`:** new section `## Outside-the-diff cases (set version 5)`: what was added (c42 to c51, one line each, with its distance grade) and two empty blocks to fill, one for `claude-sonnet-5-5` `balanced` and one for `claude-haiku-5-5` `low`: date, run, credential, cases x repeats, result line, cost, median per run, models that answered, confirmed lines, judge, and a table `case | distance | Sonnet confirmed (of 5) | Haiku confirmed (of 5)` for c26, c27, c35 and c42 to c51, plus one line per distance grade. "Not yet run" until seen.
- [ ] **Step 3: `docs/onboarding.md`:** "The known-bug set": 51 cases (25 base, 26 hard: 20 with a bug, 6 clean traps), set version 5; label `review-bench-full` runs all 51 cases 3 times (153 runs), at most 155 USD; `review-bench-hard` runs the 26 hard cases 3 times (78 runs), at most 78 USD; trial files name the models that answered and their tokens, and `summary.md` has a `models that answered` line. "How a pass is judged": the judge checks that line (and `MODEL NOT SEEN`) before judging.
- [ ] **Step 4: Status lines.** `docs/handoff.md`, `docs/status.md`, the master plan: one line each: 10 outside-the-diff cases built (set version 5), model and tokens kept per trial, ceilings 78 and 155, stub pass and proof as seen, no paid run yet. `docs/decisions.md`: entry "2026-12-21: more outside-the-diff cases (set version 5)" with Decisions 1 to 6 and the cost if wrong of each (one line each).
- [ ] **Step 5: Run** `npx vitest run test/acceptance-runbook.test.ts` and, as a normal user, `npx vitest run --exclude 'test/workflow-exec-pipeline-*.test.ts'`. Expected: PASS.
- [ ] **Step 6: Commit** `git add acceptance/review-bench-results.md docs/onboarding.md docs/handoff.md docs/status.md docs/decisions.md docs/superpowers/plans/2026-12-13-close-decisions-and-real-system-checks.md && git commit -m "docs: outside-the-diff cases, set version 5"`

---

### Task 9 (coordinator): Paid runs

Only after Task 7 reports every remaining case `proven` and a final Opus review of the whole branch is green. Pushing the branch (not `main`) and starting the workflow on it is not a merge.

- [ ] **Step 1: Say the cost first:** two runs of 130 (26 hard cases x 5 repeats). Sonnet 5.5 `balanced`: expected 10.40 USD (up to about 16), ceiling 130 USD. Haiku 5.5 `low`: expected 1.09 USD (up to about 1.70), ceiling 130 USD. Time: scale the job time of runs 50835517138 and 50844432106 (48 runs each) by 130/48; if that is over 280 minutes, run each setting as two dispatches (`cases=c26,...,c38` and `c39,...,c51`, 65 runs, ceiling 65 each).
- [ ] **Step 2: Sonnet:** `gh workflow run review-bench.yml --ref <branch> -f cases=hard -f trials=5 -f model=claude-sonnet-5-5 -f level=balanced -f ceiling_usd=130 -f credential=api-key`; wait for the job to end (one pass at a time; do not start the next while it runs).
- [ ] **Step 3: Haiku:** the same with `-f model=claude-haiku-5-5 -f level=low`.
- [ ] **Step 4: Judge each** with an Opus agent (not the model under test), with the rules of the 2026-12-21 judge notes; the judge reads `base.patch` and first checks the `models that answered` line. Run `npm run bench:review:confirm`. Files go to `/mnt/project-files/ai-reviewer-bench/outside-2026-12-21-api-key-sonnet/` and `.../outside-2026-12-21-api-key-haiku-low/`.
- [ ] **Step 5:** fill the section of Task 8 Step 2 with what was seen, and the status lines. Say plainly what the gap is, in runs, for the 10 outside-the-diff bug cases (c26, c27, c42 to c49: 50 runs per setting) and for the rest; with 5 repeats a gap of a few runs is still weak evidence. If both settings find every bug every time, say so: the cases did not separate them.

---

## Self-review (planner, 2026-12-21)

- **Coverage.** 8 bug cases, one per kind asked: contract change with one caller (c42), two hops (c46; c43 graded near after the proof: metrics.ts imports from the changed log.ts), invariant of order (c44), constant and unit (c45), error shape (c46), stored data shape (c47), test helper that hides (c48), rename with a string reference (c49); 2 clean traps: contract change whose caller follows (c50), shape change whose reader reads both (c51). Each row has id, title, base code, change, bug with the failing values, hardness, floor, inCriteria, regions with the unchanged one, keyword seeds and proof with fix. Distance graded (near, string, two hops, hidden). VERSION 5, hash and counts in one task (Task 5). Ceilings 78 and 155 with the pinned places (workflow lines 4, 5, 68; guard test env and title assertions; onboarding; decisions). Model and tokens per trial with tests (Task 4). Docs with an empty results section (Task 8). Proof by a separate Opus agent (Task 7). Paid runs with cost and ceilings (Task 9).
- **Disjoint files in step 1.** Worktree A: c42 to c45 only. B: c46 to c49 only. C: c50, c51 and Task 4's six files. `test/bench-review-guard.test.ts` is touched by Task 4 (step 1) and Task 6 (step 3), never at the same time.
- **Names.** `ModelTokens`, `MODEL_NAME`, `models`, `trialsNamingModel`, `ordersPage`, `takings`, `recentOrders`, `holdCart`, `holdActive`, `HOLD_TIME`, `CART_TIME`, `checkout`, `StockError`, `alertRecipients`, `hasRole`, `givenUser`, `requiresAdmin`, `nameKey`, `renameUser` are used the same way everywhere.
- **Class counts** (Task 5): new bugs error-handling 2 (c42, c46), logic 3 (c43, c44, c47), api-misuse 1 (c45), test-gap 1 (c48), security 1 (c49); clean 2.
- **Left to the builder on purpose:** exact keyword lists and line numbers, the wording of specs and PR descriptions within the rules.
- **Risk:** Sonnet may again find every bug and Haiku may too; then the set says the outside-the-diff gap of 2026-12-21 was noise. A case may turn out easier than graded (a reviewer reads every file of a small app); the per-case table shows that.

Grading after the proof (2026-12-21): c43 and c49 are graded near. c43: `src/metrics.ts` imports from the changed `src/log.ts`. c49: the diff context shows `requiresAdmin` two lines above the changed route.
