/**
 * The merge line: does a change's `/zforge merge` count now? Nothing is recorded on the branch; GitHub is asked each
 * time. The request never covers code a person pushed after it: who pushed comes from GitHub's repository activity
 * list, which a commit cannot forge. What cannot be told does not count.
 */
import { parseCommand, type CommandKind } from '../github/command.js';
import { isBotLogin, unedited, WORKFLOW_BOT, type BranchPush, type IssueComment } from '../github/client.js';

export type RequestState =
  /** `codeAt`: the branch tip when the comment was written. */
  | { counts: true; id: number; login: string; at: string; codeAt: string }
  | { counts: false; why: 'none' | 'off' | 'edited' | 'fix-after' | 'pushed-after' | 'unreadable'; id?: number };

const COMMANDS: readonly CommandKind[] = ['merge', 'merge-off', 'fix', 'revise'];

/**
 * `comments`: the pull request's conversation; `pushes`: the branch's activity, newest first; `tip`: the branch now.
 * `isPerson` must reject when it cannot tell (a `merge off` must not be lost to a failed lookup); `sameTree` compares
 * the files of two commits.
 */
export async function requestOf(o: {
  comments: IssueComment[]; pushes: BranchPush[]; isPerson: (l: string) => Promise<boolean>; sameTree: (a: string, b: string) => Promise<boolean>; tip: string;
}): Promise<RequestState> {
  const commands = o.comments
    .flatMap((c) => {
      const kind = c.bot === true || isBotLogin(c.login) ? undefined : parseCommand(c.body)?.kind;
      return kind !== undefined && COMMANDS.includes(kind) ? [{ c, kind }] : [];
    })
    .sort((a, b) => Date.parse(b.c.at) - Date.parse(a.c.at) || (b.c.id ?? 0) - (a.c.id ?? 0));
  let found: IssueComment | null = null;
  let fixed = false;
  try {
    for (const { c, kind } of commands) {
      if (!(await o.isPerson(c.login))) continue;
      if (kind === 'fix' || kind === 'revise') {
        fixed = true;
        continue;
      }
      if (kind === 'merge-off') return { counts: false, why: 'off', ...(c.id === undefined ? {} : { id: c.id }) };
      found = c;
      break;
    }
  } catch {
    return { counts: false, why: 'unreadable' };
  }
  if (found === null) return { counts: false, why: 'none' };
  const id = found.id;
  const asked = Date.parse(found.at);
  if (id === undefined || Number.isNaN(asked)) return { counts: false, why: 'unreadable' };
  if (!unedited(found)) return { counts: false, why: 'edited', id };
  if (fixed) return { counts: false, why: 'fix-after', id };
  const unreadable: RequestState = { counts: false, why: 'unreadable', id };

  const times = o.pushes.map((p) => Date.parse(p.at));
  // Both have whole seconds: a push in the comment's second may be before it or after it.
  if (times.some((t) => Number.isNaN(t) || t === asked)) return unreadable;
  const before = o.pushes.find((_, i) => times[i]! < asked);
  if (before === undefined || o.pushes[0]!.after !== o.tip) return unreadable;
  try {
    for (const [i, p] of o.pushes.entries()) {
      if (times[i]! < asked || p.actor === WORKFLOW_BOT) continue;
      if (!(await o.sameTree(p.before, p.after))) return { counts: false, why: 'pushed-after', id };
    }
  } catch {
    return unreadable;
  }
  return { counts: true, id, login: found.login, at: found.at, codeAt: before.after };
}
