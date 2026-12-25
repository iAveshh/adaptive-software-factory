# zforge's own name and logo on GitHub: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development. Sonnet 5.6 builds, Opus 5.6 reviews with a different agent. Steps use checkboxes.

**Goal:** zforge's pull requests, comments, reviews and commits carry the name and logo of a GitHub App of the client's own; without an App, a line with logo and name.

**Architecture:** A member command, `zforge identity`, registers the App through GitHub's manifest flow and stores its key. The workflow makes a one-hour "voice" token and uses it only to open pull requests and to post. Records a gate reads stay on the workflow token.

**Tech stack:** TypeScript, zod, vitest, bash in the rendered workflow. No new npm package.

**Spec:** `docs/superpowers/specs/2026-12-24-github-identity-design.md`

**Order:** Part A touches few files others change and is built now. Part B waits until the merge line (`claude/project-thread-ll5jk3`) is in `main`; before it starts, merge `main` and check each named line again. Both parts go into one pull request, because `github.app` without Part B would be a setting that does nothing.

## Global constraints

- Secret name: `ZFORGE_GITHUB_APP_KEY`. Voice token variable: `ZFORGE_GITHUB_VOICE_TOKEN`. Default App name: `zforge-<owner>`, at most 34 characters.
- App rights: `pull_requests: write`, `issues: write`, `contents: read`. No webhook, `public: false`.
- The key is never written to disk, printed, or put on a command line.
- `github.app` needs `network.mode` `report` or `enforce`.
- "Approvals revoked" and stamp records: always written with the workflow token, read from `github-actions[bot]` only.
- The rendered workflow stays under the tests' 460,000 bytes. Do not raise that limit.
- Every text a person reads: plain sentences, as in the existing commands.
- While iterating run only the affected test file; the full suite, `npm run typecheck` and `npm run build` run once at the end of a part.

## Review focus

1. The owner closes GitHub's page or presses Cancel: the command ends with "nothing was changed", exit 130 or 1, and leaves no server running. (A2, A3)
2. The key is stored but the person has not installed the App yet: the command waits, says what is missing, and a second run with `--key-file` can finish. (A3)
3. A second answer, or one with a wrong `state` or `Host`, reaches the local page: refused, and the code in it is not used. (A2)
4. The App's name is already taken: GitHub shows this in its own form, and the slug that comes back, not the one asked for, goes to `zforge.yaml`. (A3)
5. GitHub times out after it stored a comment: no second comment. (B4)

---

## Part A: the command

### A1: the setting `github.app`

**Files:** `src/config/schema.ts`, `src/settings/catalog.ts`, `docs/settings.md` (generated, see how `test/settings.test.ts` checks it), `test/config.test.ts`.

**Produces:** `config.github?.app?: { enabled: boolean; slug: string; clientId: string; botId: number }`, `APP_KEY_SECRET = 'ZFORGE_GITHUB_APP_KEY'`, `appLogin(config): string | undefined` (`<slug>[bot]`).

- [x] Failing tests: a full entry parses and `enabled` defaults to true; slug must match `^[a-z0-9](?:[a-z0-9-]{0,33})$`, clientId `^[A-Za-z0-9._]{5,64}$`, botId a positive safe integer; an unknown key is refused; with `enabled: true` and `network.mode` absent or `off` the error names both ways out (`zforge settings set network.mode report`, or remove `github.app`); `enabled: false` needs no network mode; `deploy.secrets` may not hold `ZFORGE_GITHUB_APP_KEY`; a config without `github` parses to the same object as before.
- [x] Run them, see them fail; build; see them pass. Catalog entries for the four settings, group as the neighbours. Commit.

### A2: the registration with GitHub

**Files:** create `src/member/app-registration.ts`, `test/app-registration.test.ts`.

**Produces:**

```ts
export interface RegisteredApp { slug: string; clientId: string; pem: string; settingsUrl: string }
export interface RegistrationDeps { fetch: typeof fetch; open(url: string): void; say(line: string): void; timeoutMs?: number; signal?: AbortSignal }
export function manifestOf(o: { name: string; redirectUrl: string }): Record<string, unknown>;
export function defaultAppName(owner: string): string;
export async function registerApp(o: { owner: string; organisation: boolean; name: string }, d: RegistrationDeps): Promise<RegisteredApp>;
```

A `node:http` server on 127.0.0.1, port 0. `GET /<random path>` answers a page with one form that posts the manifest to `https://github.com/settings/apps/new?state=<state>`, or `https://github.com/organizations/<owner>/settings/apps/new?state=<state>`. `GET /created?code=&state=` is the redirect. State and path are 32 random bytes in hex, compared with `timingSafeEqual`. The code goes to `POST https://api.github.com/app-manifests/<code>/conversions`; only `slug`, `client_id`, `pem`, `owner.login` and `html_url` of the answer are read.

- [x] Failing tests, with a real local server and a fake `fetch`: the manifest is exactly the constraints' rights, `public: false`, `default_events: []`, no `hook_attributes`; an owner with 40 characters gives a name of 34; the page escapes the name and has `Cache-Control: no-store` and a CSP whose `form-action` is `https://github.com`; a personal account and an organisation post to their own address; a wrong or missing state answers 400, calls no `fetch`, and the right one still works afterwards; another `Host` than `127.0.0.1:<port>` answers 400; a code outside `^[A-Za-z0-9_-]{1,100}$` is refused; a second answer is refused; the abort signal and the timeout reject and close the server (a later connect fails); a refusal of GitHub rejects without the answer's body; no text said or thrown holds the pem.
- [x] Build, pass, commit.

### A3: `zforge identity`

**Files:** create `src/member/app-api.ts` (JWT and three reads), `src/member/identity.ts`, `test/member-identity.test.ts`; modify `src/member/main.ts` (command, help, `GH_HOST`).

**Consumes:** A1, A2, `findProject`, `changeSettings`, `FullRunner`.

**Produces:**

```ts
// app-api.ts: every call to https://api.github.com with a JWT (RS256, node:crypto, iat -60 s, exp +9 min, iss clientId)
export function appJwt(clientId: string, pem: string, now: Date): string;
export async function appOf(clientId: string, pem: string, f: typeof fetch): Promise<{ slug: string; htmlUrl: string }>;
export async function installedOn(repo: string, clientId: string, pem: string, f: typeof fetch): Promise<boolean>;
// identity.ts
export const IDENTITY_USAGE = 'usage: zforge identity [--name <name>] [--repo <owner>/<name>] | --key-file <file.pem> --client-id <id> [--repo <owner>/<name>]';
export async function identity(argv: string[], cwd: string, run: FullRunner, deps?: IdentityDeps): Promise<number | undefined>;
```

Steps of the command, in this order: options; project and admin right (as `setup` checks it); `network.mode` on, else stop before anything is made and say the command that switches it on; stop when `github.app` is there already, unless `--key-file` is given; register, or read the key file; store the secret; print the install address and wait until `installedOn` (every 5 s, at most 15 minutes); read the bot's id with `gh api users/<slug>[bot]`; `changeSettings` with the four names; print the settings page and the logo's address (`docs/images/zforge-logo.png` at the release's tag) as the last step for the person.

The secret goes to `gh secret set ZFORGE_GITHUB_APP_KEY --repo <repo>` on standard input. `FullRunner` has no input today: add an optional fourth argument `input?: string` to it, and keep it out of any error text.

- [x] Failing tests: the order above, seen in the calls; the pem is in the input of one call and in no argument, output or error, also when `gh` fails; network off, no admin right, an App already there: nothing is registered; `--key-file` with a file that is no RSA private key is refused before any call, and `--key-file` and `--client-id` need each other; the slug written is GitHub's, not the name asked for; no installation after the wait: exit 1, says that the key is stored and how to go on, opens no pull request; Ctrl+C on the page: exit 130 and "nothing was changed"; `zforge --help` lists the command.
- [x] Build, pass, commit.

### A4: `zforge check`

**Files:** `src/cli/settings.ts` (the list of needs), `src/member/check.ts`, `test/member-check.test.ts`, `test/settings.test.ts`.

- [x] Failing tests: with `github.app.enabled` the secret is a need, missing gives a line with the fix `zforge identity --key-file <file.pem> --client-id <id>`, and does not carry `stopsRuns`; with `enabled: false` or no App there is no line; `users/<slug>[bot]` with another id than `botId`, or none, gives a warning that names both.
- [x] Build, pass, commit. Then the full suite, typecheck and build once, and an independent review of Part A.

---

## Part B: the workflow

### B1: who is zforge

**Files:** `src/github/client.ts`, `src/review/post.ts`, `src/review/dismiss.ts`, `src/github/command.ts`, `src/jira/report.ts`, `src/local/run.ts`, `src/status-app/change.ts`, `src/status-app/health.ts`, `src/line/*.ts`, `src/ci/script.ts`, their tests.

**Produces:** `authorId?: number` on `IssueComment`, `ReviewComment` and `Review`; `src/github/identity.ts` with `interface Identity { appId?: number }`, `identityOf(config): Identity`, `isZforge(c: { login: string; authorId?: number }, who: Identity): boolean`, `isGateRecord(c: { login: string }): boolean` (`github-actions[bot]` only).

- [x] Failing tests for every place in the spec's table: old name, the App, the App under another login, a stranger's App, a person, no id. `revocations`, `stamped_ids`, push actors and the merge line's state use `isGateRecord`: an App's copy of such a comment counts for nothing. `who` is a required argument.
- [x] Build; the existing tests pass unchanged in meaning; commit.

### B2: the zforge line, and the agent's words through trusted code

**Files:** create `src/github/signature.ts` (`signed(body: string): string`, `SIGNATURE: string`); `src/ci/script.ts`, `src/cli/pr-body.ts`, `src/github/client.ts`, `src/harness/claude-code.ts`, `src/harness/copilot.ts`, `core/skills/*`, `src/local/prompt.ts`, tests.

- [x] Failing tests: the line is last in every comment and review body and first in the description; `signed(signed(x)) === signed(x)`; the hash in the record of posted reviews is of the signed body; every reader takes a body with and without the line.
- [x] Failing tests for `say.md` in the agent's `zforge-work`: read after `net_agent_end` and before `work_close`; a link, a folder, a device or more than 20,000 bytes is refused with a warning; the post begins "Agent summary"; `<!--` and `@name` are made harmless and secrets blanked; it is posted after a failed run too; a deploy job posts it with the workflow token; `gh pr comment`, `gh pr edit` and `gh pr create` are no longer allowed to the agent; no skill names `gh pr comment`.
- [x] Build, pass, commit.

### B3: the voice token

**Files:** `src/ci/workflow.ts` (`PINNED_ACTIONS`, one step in the `run` job after `config`), `src/ci/sign-in.ts` (fingerprint), `src/ci/script.ts`, `src/ci/net-shell.ts` (`net_agent_names`), `src/install/install.ts` (pins), `third-party.json`, tests.

- [x] Failing tests: without an App the render is byte for byte that of B2; with one, exactly one step names the secret, it comes before any step that can run repository code, has `continue-on-error`, asks for the three rights and this repository; the `deploy` job names neither the secret nor the token; the token is unset and redacted wherever `GH_TOKEN` is, and absent from the agent's, the reviewer's and the second look's environment (run the step's shell and print the names); a slug from the action that differs from the setting gives a warning; the fingerprint changes with `github.app`; size under 460,000 bytes in the widest render.
- [x] Build, pass, commit.

### B4: posting with it

**Files:** `src/ci/script.ts` (`voice`, `post_why`, `revoke_comment`, the stamp, `open_pr`), `src/github/client.ts` (posting calls), `src/review/post.ts`, tests.

- [x] Failing tests, one for each row of the spec's table of calls, against the stand-in `gh` that records which token each call had. Also: from 55 minutes on, and after 401, 404, 422 and a timeout, the workflow token; after a timeout whose post did arrive, no second post, and a review found this way is in the record with its id and hash; `open_pr` with code on the branch uses the workflow token; a workflow on the tip that listens to `pull_request_review` or `pull_request_review_comment` (string, list or map form, or a file that cannot be read) sends reviews by the workflow token; a revocation in the exit trap uses the workflow token.
- [x] Build, pass, commit.

### B5: the commits' author

**Files:** `src/bot.ts` (`authorOf(config): { name: string; email: string }`), `src/ci/script.ts`, `src/cli/update.ts`, tests.

- [x] Failing tests: with an App the author is `<slug>[bot] <<botId>+<slug>[bot]@users.noreply.github.com>` at every `commit-tree` call and for the agent's commits; the committer is unchanged at each; `stamp_backed`, the forgery check and "not a member's commit" give the same answers as before.
- [x] Build, pass, commit.

### B6: docs, long tests, the real runs

- [ ] `docs/guides/identity.md` (set up, second repository, replace the key, switch off, what still shows `github-actions`), `security.md`, `workflow.md`, `cli.md`, `get-started.md` (one line), `CHANGELOG.md`, `handoff.md`, `status.md`, the master plan, and `acceptance/github-identity.md` with the spec's real rows.
- [ ] Full suite, typecheck, build, bundle, the long end-to-end tests. Independent review of the whole branch. Pull request.
- [ ] The owner runs `zforge identity` in the pastebin trial; then the real rows there. Never `zforge-trial-orders`.
