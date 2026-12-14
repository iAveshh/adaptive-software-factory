# Factory status app Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A local MCP App server, `dist/factory-status.mjs`, that shows factory changes of one repository as live, animated cards in chat apps and editors.

**Architecture:** A stdio MCP server reads GitHub over REST with the user's token (GET only, ETag cache, 15 s poll while a view is open) and turns pull requests, their commits' evidence trailers, labels and evidence files into `ChangeView` and `Health` objects, reusing the factory's `nextStage`. Four tools return text plus structured data; three point at one `ui://` view (Preact, Dense look) that polls `factory_poll` every 5 s and animates differences.

**Tech Stack:** TypeScript (NodeNext, strict), Node 22, `@modelcontextprotocol/server` 2.5.0, `@modelcontextprotocol/ext-apps` 2.0.4, `preact` 11.3.0, esbuild, vitest (+ `jsdom` 31.3.0 for view tests).

**Spec:** `docs/superpowers/specs/2026-12-14-status-app-design.md` (mockups: `docs/superpowers/specs/assets/status-app/`, options marked "chosen").

## Global Constraints

- Read-only: the server makes only `GET` requests; no tool approves, merges, re-runs or comments. Buttons open GitHub through `ui/open-link`; a host that refuses gets copyable link text.
- The token (`GH_TOKEN`, then `GITHUB_TOKEN`, then `gh auth token`) stays in the server process: never in a tool result, view message, error text or log.
- The view has no network access: no `_meta.ui.csp` domains.
- No change to the factory's workflow, evidence format or `src/ci/**`.
- Live: server poll 15 s (`If-None-Match`), only while a view polled in the last 60 s; view poll 5 s; backoff 30 s, 60 s, 120 s, 240 s, 300 s cap; footer "updated <age> · paused" when backing off.
- Figures window 14 days, compared with the 14 days before; fewer than 3 merged changes shows "not enough history yet".
- "Waiting for me": every change waiting on a person, for everyone; first, marked as yours: changes whose issue the signed-in user opened, and `await-review` changes where the user is in `reviewers`; then the rest, longest wait first.
- Waiting on a person: `await-spec-approval`, `await-plan-approval`, `await-review`, `await-deploy-approval`, or a run with a pending deployment.
- Status colours: green done, amber waiting on people, blue agent working, red failed. Otherwise the host's CSS variables and fonts; monospace for numbers, ids, branches.
- Motion: none on first paint; segment fill ~400 ms ease-out; badge cross-fade ~200 ms; count-up ~600 ms; FLIP slide ~250 ms; one red pulse on failure; only `transform` and `opacity`; `prefers-reduced-motion` makes every change instant.
- New runtime dependencies get a `third-party.json` entry (exact version, licence, `reviewedAt`, source) and a licence note in `docs/third-party.md`; versions equal `package-lock.json`.
- Run `export PATH=$HOME/.local/node/bin:$PATH` before npm. Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. A repository with no `factory/*` pull requests (fresh install): every tool answers with an empty state ("no factory changes yet"), never an error. Test in Task 6.
2. A missing token, or a token without access to the repository or to deployments (401/403/404): a one-line explanation in text and view; facts that could be read still show. Tests in Tasks 1 and 6.
3. Evidence files missing, empty or malformed JSON (the agent can write them): the field shows "unknown", the card still renders. Test in Task 2.
4. A change merged or closed while a card is open: it leaves the waiting list (animated) and a closed-unmerged change never counts as merged. Tests in Tasks 3 and 4.
5. More than 100 open or recently closed pull requests: listing follows `Link: rel="next"` pages. Test in Task 1.

---

### Task 1: GitHub read client, token and repository

**Files:**
- Create: `src/status-app/github.ts`, `src/status-app/env.ts`
- Test: `test/status-app/github.test.ts`

**Interfaces:**
- Produces:
  - `type Fetch = (url: string, init: { headers: Record<string, string> }) => Promise<{ status: number; headers: { get(n: string): string | null }; json(): Promise<unknown> }>`
  - `interface ReadClient { get<T>(path: string): Promise<{ status: 200 | 304; data: T; changed: boolean }>; getAll<T>(path: string): Promise<T[]>; rateLimited(): { until: number } | null }`
  - `createReadClient(opts: { token: string; fetch?: Fetch; base?: string }): ReadClient` (base default `https://api.github.com`)
  - `class GithubReadError extends Error { status: number }` (message never contains the token)
  - `resolveToken(env: NodeJS.ProcessEnv, run: (cmd: string, args: string[]) => Promise<{ stdout: string; exitCode: number }>): Promise<string>` (throws `Error('no GitHub login: set GH_TOKEN or run gh auth login')`)
  - `resolveRepo(argv: string[], originUrl: string | null): string` (`--repo owner/name` wins; else parses `https://github.com/o/r(.git)` or `git@github.com:o/r(.git)`; throws on neither)

- [ ] **Step 1: Write the failing tests**

```ts
it('sends only GET with the token and an ETag on repeat', async () => {
  // stub fetch records calls; first 200 with etag "a", second answers 304
  await c.get('/repos/o/r/pulls'); const r2 = await c.get('/repos/o/r/pulls');
  expect(calls.map((x) => x.init.method ?? 'GET')).toEqual(['GET', 'GET']);
  expect(calls[1].init.headers['If-None-Match']).toBe('"a"');
  expect(r2).toMatchObject({ status: 304, changed: false });
  expect(r2.data).toEqual(firstBody); // served from cache
});
it('has no way to send another method', () => {
  expect(Object.keys(c).sort()).toEqual(['get', 'getAll', 'rateLimited']);
  expect(readFileSync('src/status-app/github.ts', 'utf8')).not.toMatch(/method\s*:/);
});
it('follows Link rel="next" pages', async () => { /* 3 pages of 100, 100, 7 */ expect((await c.getAll('/x')).length).toBe(207); });
it('keeps the token out of errors', async () => { /* 401 */ await expect(c.get('/x')).rejects.toThrow(GithubReadError); /* and message lacks 'tok_secret' */ });
it('reports a rate limit until the reset time', async () => { /* 403 + x-ratelimit-remaining: 0, reset: 1797290000 */ expect(c.rateLimited()).toEqual({ until: 1797290000_000 }); });
it('resolves the token: GH_TOKEN, then GITHUB_TOKEN, then gh auth token', async () => { /* three cases + none throws */ });
it('resolves the repository from --repo or the origin URL', () => {
  expect(resolveRepo(['--repo', 'a/b'], null)).toBe('a/b');
  expect(resolveRepo([], 'git@github.com:iAveshh/factory-trial-pastebin.git')).toBe('iAveshh/factory-trial-pastebin');
  expect(() => resolveRepo([], 'https://gitlab.com/a/b')).toThrow();
});
```

- [ ] **Step 2: Run** `npx vitest run test/status-app/github.test.ts` — Expected: FAIL (module not found).
- [ ] **Step 3: Implement** both files. The cache maps path to `{ etag, data }`; `getAll` caches per page URL.
- [ ] **Step 4: Run** the same command — Expected: PASS.
- [ ] **Step 5: Commit** `feat(status-app): read-only GitHub client, token and repository`

### Task 2: One change, from GitHub to a `ChangeView`

**Files:**
- Modify: `src/config/load.ts` (extract `parseConfig(raw: string, label: string): FactoryConfig`; `loadConfig` calls it)
- Create: `src/status-app/trailers.ts`, `src/status-app/change.ts`, `test/fixtures/status-app/` (recorded JSON)
- Test: `test/status-app/change.test.ts`

**Interfaces:**
- Consumes: `ReadClient` (Task 1); `nextStage`, `requiredGates` (`src/gates/gates.ts`); `approvalsFromEvents`, `reviewApproved`, `LabelEvent`, `Review` (`src/github/client.ts`).
- Produces:
  - `interface EvidenceCommit { sha: string; at: string; subject: string; changed: string[]; verifiedCode: string | null }` (`verifiedCode` is the 64-hex value, `null` for `none` or no trailer)
  - `parseCommits(commits: { sha: string; commit: { message: string; committer: { date: string } } }[]): EvidenceCommit[]` (oldest first, as the API returns)
  - `factsFromCommits(cs: EvidenceCommit[], deployJson: unknown): RunFacts` — rules below.
  - `type Status = 'agent' | 'waiting' | 'failed' | 'done'`
  - `interface ChangeView { pr: number; id: string; title: string; url: string; issue: number | null; issueAuthor: string | null; stage: Stage | 'pending-deployment'; status: Status; waitingSince: string | null; tests: 'passed' | 'failed' | 'unknown'; verdict: string; costUsd: number | null; deployed: boolean | null; tier: Tier; branch: string; updatedAt: string }`
  - `readChange(c: ReadClient, repo: string, pr: PullSummary, cfg: FactoryConfig): Promise<ChangeView>` where `PullSummary` is the REST list item fields `number, title, html_url, head.ref, head.sha, updated_at, created_at, merged_at, state`.
  - `readConfig(c: ReadClient, repo: string, defaultBranch: string): Promise<FactoryConfig>` (contents API, base64 decode, `parseConfig`)

Rules (`factsFromCommits`):
- `specDrafted` / `planDrafted` / `built`: some commit's `changed` includes `spec.md` / `plan.md` / `test-output.txt`. `specUpdatedAt` / `planUpdatedAt`: `at` of the newest such commit.
- `verified`: walking newest to oldest, the first commit that is not an evidence commit (subject not starting with `factory: evidence for`) or that carries a trailer decides; verified iff that commit has a 64-hex `verifiedCode`. `deployUpdatedAt`: `at` of the oldest commit in the unbroken newest run carrying that same value.
- `deployed`: `deployJson.success === true`.

`readChange`:
- Reads `/pulls/{n}/commits` (all pages), `/issues/{n}/events` (label events), `/pulls/{n}/reviews`, the latest run of workflow `factory.yml` for `head.ref` (`/actions/workflows/factory.yml/runs?branch=…&per_page=1`), and at `head.sha` the evidence files `meta.json`, `test-result.json`, `checkpoints.json`, `cost.json`, `deploy.json` under `factory-evidence/<id>/` (`id` = branch after `factory/`). A 404 file is "missing".
- Stage: `nextStage(requiredGates(cfg, tier), approvalsFromEvents(events), [], facts, tier, cfg.deploy.approval)` with `facts.reviewApproved = reviewApproved(reviews, cfg.reviewers)`.
- Run override: run `in_progress`/`queued` → status `agent`; run `waiting` with a non-empty `/actions/runs/{id}/pending_deployments` → stage `pending-deployment`, status `waiting`, `waitingSince` = run's `updated_at`; run `completed` + `failure` and newer than the newest commit → status `failed`. Otherwise status from stage: waiting-on-person stages → `waiting`; `done` → `done`; else `agent`.
- `waitingSince`: `await-spec-approval` → `specUpdatedAt`; `await-plan-approval` → `planUpdatedAt`; `await-review` / `await-deploy-approval` → `created_at` of the newest issue comment containing `<!-- factory:await-review` / `<!-- factory:await-deploy-approval` (`/issues/{n}/comments`).
- `tests`: `test-result.json.exitCode` 0 → passed, other number → failed, else unknown. `verdict`: newest `checkpoints.json` entry with id `pre-deploy` or `pre-done`, first word of `summary` matching `/^(APPROVE|CONCERNS|BLOCK\w*|REJECT\w*)/i` (also after a leading `Reviewer verdict `), else `see review`. `costUsd`: number `costUsd`, else null. `tier`: `meta.json.tier` if valid, else `cfg.tiers.default`. `issue`: from id `issue-<n>`; `issueAuthor` from `/issues/<n>`.

- [ ] **Step 1: Record fixtures** from the public trial repository: for PRs 11 and 16 of `iAveshh/factory-trial-pastebin`, save the responses of the endpoints above (`gh api <path> > test/fixtures/status-app/<name>.json`), plus `factory.yaml` contents. Commit them as recorded; strip nothing but `node_id` fields if size matters.
- [ ] **Step 2: Write the failing tests** (a fake `ReadClient` serves fixtures by path; scenarios slice PR 16's commits to an earlier point):

```ts
it('after draft-spec only: waiting on spec approval since the spec commit', () => { /* commits [81953e3] */ expect(v).toMatchObject({ stage: 'await-spec-approval', status: 'waiting', waitingSince: '2026-12-14T21:27:38Z' }); });
it('a spec approval older than a redraft is stale', () => { /* label at 21:27:00, spec commit 21:27:38 */ expect(v.stage).toBe('await-spec-approval'); });
it('build evidence without a verified trailer is not verified', () => { /* up to 0aa1ec8 */ expect(v.stage).toBe('verify'); expect(v.status).toBe('agent'); });
it('verified, label mode, no deploy label: waiting on deploy approval since the marker comment', () => { /* up to 3e463c0 */ expect(v).toMatchObject({ stage: 'await-deploy-approval', status: 'waiting' }); });
it('full PR 16: deployed, tests passed, APPROVE, cost 0.061828', () => { expect(v).toMatchObject({ stage: 'done', tests: 'passed', verdict: 'APPROVE', costUsd: 0.061828, deployed: true, issue: 15 }); });
it('a code commit after verification makes it unverified again', () => { /* append a non-evidence commit */ expect(v.stage).toBe('verify'); });
it('environment mode with a pending deployment is waiting on a person', () => { expect(v).toMatchObject({ stage: 'pending-deployment', status: 'waiting' }); });
it('a failed run newer than the last commit shows failed', () => { expect(v.status).toBe('failed'); });
it('missing or malformed evidence shows unknown, not an error', () => { /* cost.json "{", test-result.json 404 */ expect(v).toMatchObject({ tests: 'unknown', costUsd: null, verdict: 'see review' }); });
```

- [ ] **Step 3: Run** `npx vitest run test/status-app/change.test.ts` — Expected: FAIL.
- [ ] **Step 4: Implement** `parseConfig`, `trailers.ts`, `change.ts`. Run `npx vitest run test/config.test.ts` too (loader unchanged in behaviour).
- [ ] **Step 5: Run** both — Expected: PASS.
- [ ] **Step 6: Commit** `feat(status-app): derive a change's stage and evidence from GitHub`

### Task 3: Waiting list and health figures

**Files:**
- Create: `src/status-app/waiting.ts`, `src/status-app/health.ts`
- Test: `test/status-app/health.test.ts`

**Interfaces:**
- Consumes: `ChangeView`, `EvidenceCommit` (Task 2).
- Produces:
  - `waitingFor(changes: ChangeView[], login: string, reviewers: string[], now: number): (ChangeView & { mine: boolean })[]`
  - `interface ClosedChange { pr: number; mergedAt: string | null; ticketAt: string; costUsd: number | null; waits: { from: string; to: string }[]; agentRuns: { from: string; to: string }[] }`
  - `readClosed(c: ReadClient, repo: string, since: string): Promise<ClosedChange[]>` (closed `factory/*` PRs updated since `since`; `ticketAt` = issue `created_at`, else PR `created_at`; `waits` pairs each waiting start of Task 2's rules with the approval that ended it; `agentRuns` from the branch's `factory.yml` runs `run_started_at`→`updated_at`)
  - `interface Health { windowDays: 14; merged: number; mergedPrior: number; medianTicketToMergeMs: number | null; waitingShare: number | null; costTotal: number; costPerChange: number | null; costMissing: number; splitLeftOut: number; enoughHistory: boolean; attention: ChangeView[] }`
  - `computeHealth(closed: ClosedChange[], open: ChangeView[], now: number): Health`

- [ ] **Step 1: Write the failing tests**

```ts
it('marks mine first, then the longest wait', () => {
  // A: waiting 3h, issue by "bob"; B: waiting 1d, issue by "me"; C: await-review, me in reviewers, waiting 10m; D: agent
  expect(waitingFor([A, B, C, D], 'me', ['me'], now).map((x) => [x.pr, x.mine])).toEqual([[B.pr, true], [C.pr, true], [A.pr, false]]);
});
it('counts merged in the window and the window before; closed unmerged never counts', () => { expect(h).toMatchObject({ merged: 3, mergedPrior: 1 }); });
it('median ticket to merge', () => { /* 1h, 2h, 10h */ expect(h.medianTicketToMergeMs).toBe(2 * 3600_000); });
it('waiting share = waits / (waits + agent runs), leaving out changes without times', () => { expect(h.waitingShare).toBeCloseTo(0.62, 2); expect(h.splitLeftOut).toBe(1); });
it('cost total and per change, counting changes without a cost', () => { expect(h).toMatchObject({ costTotal: 0.94, costMissing: 1 }); });
it('fewer than 3 merged: not enough history, figures null', () => { expect(h).toMatchObject({ enoughHistory: false, medianTicketToMergeMs: null, waitingShare: null }); });
it('attention lists waiting and failed changes only, longest first', () => { expect(h.attention.map((x) => x.status)).toEqual(['waiting', 'failed']); });
```

- [ ] **Step 2: Run** `npx vitest run test/status-app/health.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** both files (pure functions except `readClosed`).
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `feat(status-app): waiting list and health figures`

### Task 4: Store with polling and backoff

**Files:**
- Create: `src/status-app/store.ts`
- Test: `test/status-app/store.test.ts`

**Interfaces:**
- Consumes: Tasks 1–3.
- Produces:
  - `interface Snapshot { repo: string; login: string; reviewers: string[]; open: ChangeView[]; health: Health; updatedAt: number; paused: boolean; error: string | null }`
  - `interface PollResult { cursor: number; changed: ChangeView[]; removed: number[]; health?: Health; updatedAt: number; paused: boolean; error: string | null }`
  - `createStore(o: { client: ReadClient; repo: string; now?: () => number; setTimer?: typeof setTimeout; clearTimer?: typeof clearTimeout }): { refresh(): Promise<Snapshot>; snapshot(): Snapshot | null; poll(cursor: number | null): Promise<PollResult>; stop(): void }`
- Behaviour: the first `refresh` reads `/user` (login), `/repos/{repo}` (`default_branch`) and `readConfig` (reviewers, gates, `deploy.approval`); the config is re-read when the default branch's head changes. `poll` marks a view active; the loop runs every 15 000 ms only while the last `poll` was under 60 000 ms ago. Each tick lists open `factory/*` pulls (one conditional request); calls `readChange` only for pulls whose `updated_at` or latest run changed. `cursor` is a version counter; `poll(null)` returns everything. On `GithubReadError` 403-rate-limit or network failure: `paused: true`, next tick after 30, 60, 120, 240, 300, 300… s; success resets.

- [ ] **Step 1: Write the failing tests** (fake timers, fake client)

```ts
it('does not poll GitHub without an active view', async () => { vi.advanceTimersByTime(120_000); expect(client.calls).toBe(0); });
it('polls every 15 s while a view keeps asking, and stops 60 s after the last ask', async () => { /* expect 4 ticks in 60 s, then none */ });
it('re-reads only changed pull requests', async () => { /* 3 open, one updated_at changes */ expect(readChangeCalls).toBe(1); });
it('returns only differences since the cursor, and removed PRs', async () => { /* PR 16 merged */ expect(r).toMatchObject({ changed: [], removed: [16] }); });
it('backs off 30, 60, 120, 240, 300 s when rate limited, then resumes', async () => { expect(delays).toEqual([30_000, 60_000, 120_000, 240_000, 300_000, 300_000]); });
it('reads the login and the default-branch config once', async () => { expect(s.snapshot()).toMatchObject({ login: 'me', reviewers: ['iAveshh'] }); });
it('a restarted view gets everything with a null cursor', async () => { expect((await s.poll(null)).changed.length).toBe(3); });
```

- [ ] **Step 2: Run** `npx vitest run test/status-app/store.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** `store.ts`.
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `feat(status-app): store with live polling and backoff`

### Task 5: Text answers

**Files:**
- Create: `src/status-app/text.ts`
- Test: `test/status-app/text.test.ts`

**Interfaces:**
- Produces: `overviewText(s: Snapshot): string`, `waitingText(list: (ChangeView & { mine: boolean })[]): string`, `changeText(v: ChangeView): string`, `ageText(ms: number): string` (`12m`, `3h`, `1d 2h`).

- [ ] **Step 1: Write the failing tests** — exact strings:

```ts
expect(changeText(pr16AtDeploy)).toBe('#16 Show sensible file sizes for empty and one-byte pastes — waiting on deploy approval for 12m\ntests passed · review APPROVE · $0.055 · https://github.com/iAveshh/factory-trial-pastebin/pull/16');
expect(waitingText([])).toBe('Nothing is waiting on a person.');
expect(overviewText(emptyRepo)).toBe('iAveshh/x: no factory changes yet.');
expect(overviewText(fewMerged)).toContain('not enough history yet');
expect(ageText(26 * 3600_000)).toBe('1d 2h');
```

- [ ] **Step 2: Run** `npx vitest run test/status-app/text.test.ts` — Expected: FAIL. **Step 3:** implement. **Step 4:** PASS.
- [ ] **Step 5: Commit** `feat(status-app): text answers for hosts without cards`

### Task 6: MCP server and tools

**Files:**
- Modify: `package.json`, `package-lock.json` (deps `@modelcontextprotocol/server@2.5.0`, `@modelcontextprotocol/ext-apps@2.0.4`, `preact@11.3.0`; dev `jsdom@31.3.0`), `third-party.json`, `docs/third-party.md`
- Create: `src/status-app/server.ts`, `src/status-app/main.ts`
- Test: `test/status-app/server.test.ts`

**Interfaces:**
- Consumes: Tasks 1–5. Verify every SDK name below against the installed packages' `.d.ts` before use (the helper names are from the ext-apps README; adjust the call, not the behaviour).
- Produces:
  - `createStatusServer(o: { store: ReturnType<typeof createStore>; viewHtml: string }): McpServer`
  - `VIEW_URI = 'ui://factory-status/view.html'`
  - Tools (registered with the ext-apps server helper, `_meta.ui.resourceUri = VIEW_URI`): `factory_overview` (no input), `factory_waiting` (no input), `factory_change` (`{ pr: number }` or `{ id: string }`), all visibility `['model', 'app']`; `factory_poll` (`{ cursor: number | null }`) visibility `['app']`. Each returns `content: [{ type: 'text', text }]` (Task 5) and `structuredContent: { screen: 'overview' | 'waiting' | 'change', snapshot | list | change, cursor }`.
  - Resource `VIEW_URI`, mime type from the ext-apps helper, no `csp` domains.
  - `main.ts`: parse `--repo`, resolve token and repo (Task 1), read the origin URL with `git remote get-url origin` in the working folder, start the store, connect `StdioServerTransport`. Errors before start print one line to stderr and exit 1.

- [ ] **Step 1: Add the dependencies** with exact versions, and their `third-party.json` entries (read each package's `LICENSE` in `node_modules` and record the real SPDX id; `npm view` reported `@modelcontextprotocol/server` and `core` as Apache-2.0, ext-apps and preact as MIT). Add transitive runtime packages bundled into the server (`@modelcontextprotocol/core`, `@opentelemetry/api`, `@standard-schema/spec`) the same way. Run `npm run bundle && npm run check:third-party` — Expected: ok.
- [ ] **Step 2: Write the failing tests** (in-memory client/server transport pair from the SDK):

```ts
it('lists four tools; factory_poll is app-only', async () => { expect(vis).toEqual({ factory_overview: ['model','app'], factory_waiting: ['model','app'], factory_change: ['model','app'], factory_poll: ['app'] }); });
it('every tool returns text and points at the view', async () => { /* resourceUri === VIEW_URI, content[0].type === 'text' */ });
it('the view resource declares no network domains', async () => { expect(res._meta?.ui?.csp?.connectDomains ?? []).toEqual([]); });
it('no tool result or error contains the token', async () => { /* token 'tok_secret' through store fakes, incl. a 401 path */ expect(JSON.stringify(all)).not.toContain('tok_secret'); });
it('empty repository: overview and waiting answer with empty states', async () => { expect(text).toBe('iAveshh/x: no factory changes yet.'); });
it('no access: a one-line explanation, not a stack trace', async () => { /* 404 on pulls */ expect(text).toMatch(/^Cannot read iAveshh\/x: check the token has read access/); });
```

- [ ] **Step 3: Run** `npx vitest run test/status-app/server.test.ts` — Expected: FAIL. **Step 4:** implement. **Step 5:** PASS.
- [ ] **Step 6: Commit** `feat(status-app): MCP server with four tools and the view resource`

### Task 7: The view

**Files:**
- Create: `src/status-app/view/main.tsx`, `src/status-app/view/screens.tsx`, `src/status-app/view/theme.css`, `src/status-app/view/bridge.ts`
- Modify: `tsconfig.json` (`"jsx": "react-jsx", "jsxImportSource": "preact"`)
- Test: `test/status-app/view.test.tsx` (`// @vitest-environment jsdom`)

**Interfaces:**
- Consumes: `structuredContent` and `PollResult` shapes (Tasks 4, 6).
- Produces:
  - `interface Bridge { initial(): Promise<{ screen: string; data: unknown; cursor: number }>; poll(cursor: number | null): Promise<PollResult>; openLink(url: string): Promise<boolean>; theme(): 'light' | 'dark'; onTheme(cb: (t: 'light' | 'dark') => void): void }`
  - `createAppBridge(): Bridge` (wraps the ext-apps `App`: tool result for `initial`, `callServerTool('factory_poll')`, `openLink`, host context theme and CSS variables applied to `document.documentElement`)
  - `mount(root: HTMLElement, bridge: Bridge, opts?: { pollMs?: number }): () => void` (poll default 5000 ms)
  - Screens: `Overview` (four tiles, split bar, attention list; clicking an item shows its `ChangeCard` in place, with a back control), `WaitingList` (`ChangeCard`s, "yours" badge), `ChangeCard` (stage bar of five segments spec/plan/build/verify/deploy, badge, tests/review/cost/waiting rows, buttons Open PR / Diff / Evidence → `${url}`, `${url}/files`, `https://github.com/${repo}/tree/${branch}/factory-evidence/${id}`), footer `updated <age>` or `updated <age> · paused`, and the error line.
  - Look per the chosen mockups (`docs/superpowers/specs/assets/status-app/visual-direction.html` option B, `tpm-layout.html` option C), colours from host variables with the status colours of Global Constraints, light and dark.

- [ ] **Step 1: Write the failing tests** (a fake `Bridge`):

```ts
it('renders the overview tiles and attention list from the initial result', () => { expect(q('[data-tile]').length).toBe(4); expect(q('[data-attention] li').length).toBe(2); });
it('shows not enough history instead of figures', () => { expect(text()).toContain('not enough history yet'); });
it('polls every 5 s and applies differences', async () => { /* advance 5000; PR 16 stage → done */ expect(q('[data-pr="16"] [data-badge]')[0].textContent).toBe('DONE'); });
it('clicking an attention item opens its card in place', () => { click('[data-attention] li'); expect(q('[data-card]').length).toBe(1); });
it('Open PR calls openLink; on refusal shows the link as text', async () => { /* openLink → false */ expect(text()).toContain('https://github.com/iAveshh/factory-trial-pastebin/pull/16'); });
it('paused footer while the server backs off', () => { expect(text()).toMatch(/updated \d+m · paused/); });
it('the waiting time ticks each minute without re-rendering the card', () => { /* advance 60 000 ms */ expect(q('[data-waiting]')[0].textContent).toBe('13m'); expect(renderCount).toBe(1); });
it('follows the host theme', () => { bridge.setTheme('light'); expect(document.documentElement.dataset.theme).toBe('light'); });
```

- [ ] **Step 2: Run** `npx vitest run test/status-app/view.test.tsx` — Expected: FAIL. **Step 3:** implement. **Step 4:** PASS. **Step 5:** `npx tsc --noEmit` — Expected: no errors.
- [ ] **Step 6: Commit** `feat(status-app): Dense view with overview, waiting list and change card`

### Task 8: Motion

**Files:**
- Create: `src/status-app/view/motion.ts`
- Modify: `src/status-app/view/screens.tsx`
- Test: `test/status-app/motion.test.tsx` (`// @vitest-environment jsdom`; stub `Element.prototype.animate` recording calls)

**Interfaces:**
- Produces: `reducedMotion(): boolean`; `fillSegment(el: Element): void` (400 ms ease-out, `transform: scaleX(0→1)`, origin left); `crossFade(el: Element): void` (200 ms opacity); `countUp(el: HTMLElement, from: number, to: number, format: (n: number) => string): void` (600 ms, `requestAnimationFrame`); `flip(container: Element, before: Map<string, DOMRect>): void` (250 ms translate); `pulse(el: Element): void` (one red ring, opacity only); `captureRects(container: Element): Map<string, DOMRect>`. Every function does nothing but set the final state when `reducedMotion()`.

- [ ] **Step 1: Write the failing tests**

```ts
it('no animation on first paint', () => { mount(...); expect(animateCalls).toHaveLength(0); });
it('a completed stage fills its segment with transform only', () => { /* poll: verify → await-deploy-approval */ expect(animateCalls[0].keyframes.every((k) => Object.keys(k).every((p) => ['transform','opacity','offset','easing'].includes(p)))).toBe(true); expect(animateCalls[0].opts.duration).toBe(400); });
it('a failure pulses once', () => { expect(animateCalls.filter((c) => c.kind === 'pulse')).toHaveLength(1); /* second poll with same failure: still 1 */ });
it('reordering slides items (FLIP 250 ms)', () => { expect(animateCalls.some((c) => c.opts.duration === 250)).toBe(true); });
it('prefers-reduced-motion: no animate calls at all', () => { matchMedia('(prefers-reduced-motion: reduce)') /* true */; expect(animateCalls).toHaveLength(0); });
```

- [ ] **Step 2: Run** `npx vitest run test/status-app/motion.test.tsx` — Expected: FAIL. **Step 3:** implement and wire into screens (compare previous and next props by PR number). **Step 4:** PASS.
- [ ] **Step 5: Commit** `feat(status-app): stage, figure and list motion`

### Task 9: Bundle, docs and host runbook

**Files:**
- Modify: `scripts/bundle.mjs` (also build the view to one HTML string and `src/status-app/main.ts` to `dist/factory-status.mjs` with the HTML inlined via esbuild `define`), `README.md` (one "Status app" paragraph linking the docs), `docs/status.md` (built, offline-tested, not seen on a host)
- Create: `docs/status-app.md`, `acceptance/status-app.md`
- Test: `test/status-app/bundle.test.ts`

**Interfaces:**
- Consumes: everything above.

- [ ] **Step 1: Write the failing test**: after `npm run bundle`, spawn `node dist/factory-status.mjs --repo o/r` with `GH_TOKEN=x` and a stdio MCP client; `tools/list` returns the four tools and `resources/read` of `VIEW_URI` returns one self-contained HTML document: no `<script src=`, no `<link href="http`.
- [ ] **Step 2: Run** `npx vitest run test/status-app/bundle.test.ts` — Expected: FAIL. **Step 3:** extend the bundle script. **Step 4:** PASS.
- [ ] **Step 5: Write `docs/status-app.md`**: what it shows; a fine-grained read-only token for one repository (contents, pull requests, issues, actions, metadata; deployments for environment mode); adding it to Claude Desktop (`claude_desktop_config.json`) and VS Code (`.vscode/mcp.json`) with `node /path/to/dist/factory-status.mjs --repo owner/name`; Claude Code (`claude mcp add`); the text fallback; limits (up to ~20 s delay, figures need 3 merged changes).
- [ ] **Step 6: Write `acceptance/status-app.md`**: per host (Claude Desktop, VS Code with Copilot, Claude Code) rows — card renders; follows light and dark; updates within 20 s while visible; still updates after scrolling away; Open PR works; reduced motion respected — each with an empty result cell (recorded only when observed).
- [ ] **Step 7: Run** the full suite in the background (`npm test`, ~50 min) plus `npx tsc --noEmit && npm run bundle && npm run check:third-party` — Expected: all pass; read the output, not the exit code.
- [ ] **Step 8: Commit** `feat(status-app): bundle, setup guide and host runbook`
