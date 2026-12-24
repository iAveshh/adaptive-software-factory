/**
 * One step of the merge line (`zforge line step`, the trusted job `line`; the five points of part 4 of the design):
 * take in the run that ended, end its turn, free what is lost, merge when everything holds, give the next turn.
 *
 * The state is only a schedule. Every merge is decided from GitHub and Git, read in this step, and every read that
 * fails means no merge. Comments are posted once each (marker), so a step that is done again says nothing twice.
 */
import type { RunGit } from '../git/branch-update.js';
import { APPROVER_ROLES, isBotLogin, WORKFLOW_BOT, type BranchPull, type BranchPush, type IssueComment, type MergeMethod } from '../github/client.js';
import { LOGIN_RE } from '../github/ticket.js';
import { failedMergeComment, gaveUpComment, mergingComment, movedComment, notFinishedComment, notFinishedMarker, outComment, placeComment, refusedMergeComment, scopeComment } from './comments.js';
import { requestOf, type RequestState } from './request.js';
import { turnScope } from './scope.js';
import { nextInLine, turnLost, type LineState } from './state.js';
import type { LineStore } from './store.js';

/** The run this step follows. `token`: the turn it was dispatched with (''), `command`: a merge comment started it. */
export interface RunEnd {
  change: string;
  token: string;
  outcome: 'success' | 'failure' | 'cancelled';
  stage: string;
  tip: string;
  /** The default branch commit the run saw. */
  base: string;
  restarted: boolean;
  command: boolean;
}

export interface LineClient {
  branchPull(branch: string): Promise<BranchPull | null>;
  issueComments(pr: number): Promise<IssueComment[]>;
  comment(pr: number, body: string): Promise<void>;
  permissionStrict(login: string): Promise<string | null>;
  branchActivity(branch: string): Promise<BranchPush[]>;
  mergeMethods(): Promise<Record<MergeMethod, boolean>>;
  mergePull(pr: number, o: { sha: string; method: MergeMethod }): Promise<{ merged: true; sha: string } | { merged: false; reason: string }>;
}

export interface LineDeps {
  gh: LineClient;
  /** git in a fresh bare repository whose `origin` is the repository. */
  git: RunGit;
  store: LineStore;
  dispatch(change: string, token: string): Promise<boolean>;
  token(): string;
  now(): Date;
}

const SHA = /^[0-9a-f]{40}$/;
const branchOf = (change: string): string => `zforge/${change}`;

async function revParse(git: RunGit, what: string): Promise<string> {
  const r = await git(['rev-parse', '--verify', '-q', what]);
  if (r.code !== 0 || !SHA.test(r.stdout.trim())) throw new Error('a commit could not be read');
  return r.stdout.trim();
}

/** The present tip of a branch, fetched with its history. */
async function fetchTip(git: RunGit, branch: string): Promise<string> {
  const ref = `refs/zforge-line/${branch}`;
  const r = await git(['fetch', '-q', '--no-tags', 'origin', `+refs/heads/${branch}:${ref}`]);
  if (r.code !== 0) throw new Error(`could not fetch ${branch}`);
  return revParse(git, `${ref}^{commit}`);
}

/** Fetches a commit that no fetched branch brought (a force push left it behind). */
async function ensure(git: RunGit, sha: string): Promise<void> {
  if (!SHA.test(sha)) throw new Error('not a commit id');
  if ((await git(['cat-file', '-e', `${sha}^{commit}`])).code === 0) return;
  if ((await git(['fetch', '-q', '--no-tags', 'origin', sha])).code !== 0) throw new Error('a commit could not be fetched');
}

/** False also when either commit cannot be read. */
async function contains(git: RunGit, tip: string, commit: string): Promise<boolean> {
  try {
    await ensure(git, commit);
    await ensure(git, tip);
  } catch {
    return false;
  }
  return (await git(['merge-base', '--is-ancestor', commit, tip])).code === 0;
}

export interface Request {
  request: RequestState;
  /** The change's branch now. */
  tip: string;
  comments: IssueComment[];
}

/** The change's request, read now from GitHub and Git. Rejects when GitHub or the branch cannot be read. */
export async function readRequest(d: { gh: LineClient; git: RunGit }, change: string, pr: number): Promise<Request> {
  const branch = branchOf(change);
  const comments = await d.gh.issueComments(pr);
  const tip = await fetchTip(d.git, branch);
  const roles = new Map<string, Promise<boolean>>();
  // A lookup that fails rejects: a `merge off` must not be lost to it.
  const isPerson = (login: string): Promise<boolean> => {
    if (!LOGIN_RE.test(login) || isBotLogin(login)) return Promise.resolve(false);
    const key = login.toLowerCase();
    if (!roles.has(key)) roles.set(key, d.gh.permissionStrict(login).then((r) => r !== null && APPROVER_ROLES.has(r)));
    return roles.get(key)!;
  };
  const tree = async (commit: string): Promise<string> => {
    await ensure(d.git, commit);
    return revParse(d.git, `${commit}^{tree}`);
  };
  const sameTree = async (a: string, b: string): Promise<boolean> => {
    // A branch made or deleted: no files to compare with.
    if (/^0+$/.test(a) || /^0+$/.test(b)) return false;
    return (await tree(a)) === (await tree(b));
  };
  // An unreadable list is an empty one: a merge comment is then `unreadable` (and said so), a `merge off` still counts.
  const pushes = await d.gh.branchActivity(branch).catch(() => []);
  let request = await requestOf({ comments, pushes, isPerson, sameTree, tip });
  // zforge answered that comment with "not finished": it was never a request. (Such a marker can only take away.)
  if (request.counts) {
    const early = notFinishedMarker(request.id);
    if (comments.some((c) => c.login === WORKFLOW_BOT && c.body.includes(early))) request = { counts: false, why: 'none' };
  }
  return { request, tip, comments };
}

class LostLease extends Error {}
const ATTEMPTS = 3;

/** Resolves to what it did, for the log. */
export async function lineStep(d: LineDeps, o: { run: RunEnd | null; defaultBranch: string; protectedPaths: readonly string[] }): Promise<string[]> {
  const log: string[] = [];
  for (let i = 1; ; i++) {
    try {
      await attempt(d, o, (m) => log.push(m));
      return log;
    } catch (e) {
      if (!(e instanceof LostLease)) throw e;
      if (i === ATTEMPTS) throw new Error(`refs/zforge/line could not be written: it changed during ${ATTEMPTS} attempts`);
      log.push('refs/zforge/line changed meanwhile: the step is done again');
    }
  }
}

type View = (Request & { pull: BranchPull }) | 'gone' | null;

async function attempt(d: LineDeps, o: { run: RunEnd | null; defaultBranch: string; protectedPaths: readonly string[] }, log: (m: string) => void): Promise<void> {
  const loaded = await d.store.load();
  const s: LineState = structuredClone(loaded.state);
  let at = loaded.at;
  let written = JSON.stringify(loaded.state);
  const save = async (state: LineState): Promise<void> => {
    const text = JSON.stringify(state);
    if (text === written) return;
    if (!(await d.store.save(state, at))) throw new LostLease();
    const now = await d.store.load();
    if (JSON.stringify(now.state) !== text) throw new LostLease();
    at = now.at;
    written = text;
  };

  const has = (change: string): boolean => Object.hasOwn(s.entries, change);
  const why = (e: unknown): string => (e as Error).message.split('\n')[0]!;
  const views = new Map<string, Promise<View>>();
  /** 'gone': no open pull request. null: it could not be read, so nothing is decided about the change. */
  const view = (change: string): Promise<View> => {
    if (!views.has(change)) {
      views.set(change, (async (): Promise<View> => {
        const pull = await d.gh.branchPull(branchOf(change));
        if (pull === null || !pull.open) return 'gone';
        return { ...(await readRequest(d, change, pull.number)), pull };
      })().catch((e: unknown) => {
        log(`${change}: could not be read (${why(e)}); nothing is merged`);
        return null;
      }));
    }
    return views.get(change)!;
  };
  /** Posts `text` on the change's pull request unless the bot's comment with its first line is there. */
  const tell = async (change: string, text: string): Promise<void> => {
    try {
      const pull = await d.gh.branchPull(branchOf(change));
      if (pull === null) return;
      const first = text.split('\n')[0]!;
      if ((await d.gh.issueComments(pull.number)).some((c) => c.login === WORKFLOW_BOT && c.body.includes(first))) return;
      await d.gh.comment(pull.number, text);
    } catch (e) {
      log(`${change}: a comment could not be posted (${why(e)})`);
    }
  };
  /** A request that does not count: the entry goes (not when GitHub could not tell), and a person hears why. */
  const out = async (change: string, v: Request): Promise<void> => {
    const r = v.request;
    if (r.counts) return;
    if (r.why !== 'unreadable' && has(change)) {
      delete s.entries[change];
      log(`${change}: taken out (${r.why})`);
    }
    if (r.why !== 'none') await tell(change, outComment({ why: r.why, ...(r.id === undefined ? {} : { id: r.id }), tip: v.tip, changeId: change }));
  };

  const run = o.run;
  const turnRun = run !== null && s.turn !== null && s.turn.change === run.change && run.token !== '' && s.turn.token === run.token;
  const turnBefore = s.turn;

  // 1. Take in this run.
  if (run !== null) {
    const v = await view(run.change);
    if (v === 'gone') delete s.entries[run.change];
    else if (v !== null) {
      if (!v.request.counts) await out(run.change, v);
      else if (run.outcome === 'success' && run.stage === 'done') s.entries[run.change] = { request: v.request.id, state: 'queued' };
      else if (run.command && run.outcome === 'success') {
        delete s.entries[run.change];
        await tell(run.change, notFinishedComment({ id: v.request.id, stage: run.stage }));
      }
    }
  }

  // 2. The end of a turn. A restarted AI review goes on with the same turn.
  if (run !== null && turnRun && !run.restarted) {
    const token = run.token;
    s.turn = null;
    const done = run.outcome === 'success' && run.stage === 'done';
    // A run that did not take the default branch in would get the next turn for ever.
    const took = done && (await contains(d.git, run.tip, run.base));
    if (!took && has(run.change)) {
      s.entries[run.change]!.state = 'held';
      log(`${run.change}: gave up its turn`);
      await tell(run.change, gaveUpComment({ token, changeId: run.change, outcome: run.outcome, stage: run.stage, defaultBranch: o.defaultBranch }));
    }
  }

  // 5. What is lost goes before anything else is decided: closed pull requests and an old turn.
  for (const change of new Set([...Object.keys(s.entries), ...(s.turn === null ? [] : [s.turn.change])])) {
    try {
      const pull = await d.gh.branchPull(branchOf(change));
      if (pull !== null && pull.open) continue;
    } catch (e) {
      log(`${change}: its pull request could not be read (${why(e)})`);
      continue;
    }
    delete s.entries[change];
    if (s.turn?.change === change) s.turn = null;
    log(`${change}: no open pull request, taken out`);
  }
  if (turnLost(s, d.now())) {
    log(`${s.turn!.change}: its turn was lost and is free again`);
    s.turn = null;
  }

  // 3. Merge this run's change.
  if (run !== null && !run.restarted && run.outcome === 'success' && run.stage === 'done' && has(run.change) && s.entries[run.change]!.state === 'queued'
    && (s.turn === null || s.turn.change === run.change)) {
    const v = await view(run.change);
    if (v !== null && v !== 'gone' && v.request.counts) await merge(run, v, v.request);
  }

  async function merge(r: RunEnd, v: Request & { pull: BranchPull }, request: RequestState & { counts: true }): Promise<void> {
    const change = r.change;
    const hold = async (text: string): Promise<void> => {
      s.entries[change]!.state = 'held';
      log(`${change}: not merged, held`);
      await tell(change, text);
    };
    try {
      const base = await fetchTip(d.git, o.defaultBranch);
      if (v.pull.base !== o.defaultBranch) throw new Error(`its pull request does not go into ${o.defaultBranch}`);
      if (!(await contains(d.git, r.tip, base)) || v.tip !== r.tip || v.pull.head !== r.tip) {
        log(`${change}: ${o.defaultBranch} or the branch moved; it stays in the line`);
        return;
      }
      await ensure(d.git, request.codeAt);
      const scope = await turnScope(d.git, { codeAt: request.codeAt, base, tip: r.tip, changeId: change, protectedPaths: o.protectedPaths });
      if (!scope.ok) return await hold(scopeComment({ tip: r.tip, changeId: change, files: scope.extra, defaultBranch: o.defaultBranch }));
      const methods = await d.gh.mergeMethods();
      // Each is safe: no change holds another open one.
      const method = (['merge', 'squash', 'rebase'] as const).find((m) => methods[m]);
      if (method === undefined) throw new Error('the repository allows no merge method');
      // Saved with the turn as it was, so a step that is done again still knows its turn.
      await save(turnRun ? { ...s, turn: turnBefore } : s);
      await tell(change, mergingComment({ tip: r.tip, changeId: change, defaultBranch: o.defaultBranch, base, ...(await mergedIn(request.codeAt, base, r.tip, change)), solved: scope.solved }));
      let merged: string | null = null;
      try {
        const answer = await d.gh.mergePull(v.pull.number, { sha: r.tip, method });
        if (!answer.merged) {
          const head = (await d.gh.branchPull(branchOf(change)))?.head;
          if ((await fetchTip(d.git, o.defaultBranch)) !== base || head !== r.tip) {
            log(`${change}: ${o.defaultBranch} or the branch moved; it stays in the line`);
            return;
          }
          return await hold(refusedMergeComment({ tip: r.tip, changeId: change, reason: answer.reason }));
        }
        merged = answer.sha;
      } catch (e) {
        if ((await d.gh.branchPull(branchOf(change)))?.merged !== true) throw e;
      }
      delete s.entries[change];
      if (s.turn?.change === change) s.turn = null;
      log(`${change}: merged`);
      if (merged !== null) await checkMerge(change, merged, method, base, r.tip);
    } catch (e) {
      if (e instanceof LostLease) throw e;
      log(`${change}: could not be checked or merged (${why(e)})`);
      // A turn that ends here would be given again and again.
      if (turnRun) await hold(failedMergeComment({ tip: r.tip, changeId: change }));
    }
  }

  /** What the comment before the merge says: the commits that came in since the request, and the deployed commit. */
  async function mergedIn(codeAt: string, base: string, tip: string, change: string): Promise<{ commits: string[]; deployed: string | null }> {
    const fork = (await d.git(['merge-base', codeAt, base])).stdout.trim();
    const list = SHA.test(fork) ? await d.git(['rev-list', '--first-parent', `${fork}..${base}`]) : null;
    let deployed: string | null = null;
    try {
      const record = JSON.parse((await d.git(['cat-file', 'blob', `${tip}:zforge-evidence/${change}/deploy.json`])).stdout) as { success?: unknown; commit?: unknown } | null;
      if (record?.success === true && typeof record.commit === 'string' && SHA.test(record.commit)) deployed = record.commit;
    } catch {
      /* no deploy record */
    }
    return { commits: (list?.stdout ?? '').split('\n').filter((c) => SHA.test(c)), deployed };
  }

  /** GitHub's merge takes no lease on the default branch: somebody else's merge in the same moment is noticed here. */
  async function checkMerge(change: string, merge: string, method: MergeMethod, base: string, tip: string): Promise<void> {
    try {
      await fetchTip(d.git, o.defaultBranch);
      await ensure(d.git, merge);
      // A rebase has many commits: then the files tell.
      const same = method === 'rebase' ? (await revParse(d.git, `${merge}^{tree}`)) === (await revParse(d.git, `${tip}^{tree}`)) : (await revParse(d.git, `${merge}^1`)) === base;
      if (!same) await tell(change, movedComment({ merge, defaultBranch: o.defaultBranch, base }));
    } catch (e) {
      log(`${change}: the merge could not be read back (${why(e)})`);
    }
  }

  // 4. The next turn.
  const skipped = new Set<string>();
  while (s.turn === null) {
    const change = nextInLine({ turn: null, entries: Object.fromEntries(Object.entries(s.entries).filter(([c]) => !skipped.has(c))) });
    if (change === null) break;
    skipped.add(change);
    const v = await view(change);
    if (v === null) continue;
    if (v === 'gone') delete s.entries[change];
    else if (!v.request.counts) await out(change, v);
    else {
      s.entries[change]!.request = v.request.id;
      s.turn = { change, request: v.request.id, since: d.now().toISOString(), token: d.token() };
    }
  }
  const given = s.turn !== null && s.turn.token !== turnBefore?.token ? s.turn : null;
  // Written before the run is started: that run reads its turn from here.
  await save(s);
  if (given !== null) {
    if (await d.dispatch(given.change, given.token).catch(() => false)) log(`${given.change}: it is its turn`);
    else {
      log(`${given.change}: its turn could not be started; it stays in the line`);
      s.turn = null;
      await save(s);
    }
  }

  // The answer to the command: the place in the line.
  if (run?.command === true && has(run.change) && s.entries[run.change]!.state === 'queued') {
    const queued = Object.entries(s.entries).filter(([c, e]) => e.state === 'queued' && c !== s.turn?.change).sort(([, a], [, b]) => a.request - b.request).map(([c]) => c);
    const order = [...(s.turn === null ? [] : [s.turn.change]), ...queued];
    await tell(run.change, placeComment({ id: s.entries[run.change]!.request, place: order.indexOf(run.change) + 1, of: order.length, defaultBranch: o.defaultBranch }));
  }
}
