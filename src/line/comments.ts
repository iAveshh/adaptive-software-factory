/**
 * The merge line's comments on a pull request. zforge's own text: numbers, commit ids and fixed sentences; file names
 * and GitHub's message only in a fence. The first line is the marker each is posted once by.
 */
import { inert } from '../checks/results.js';
import { fenced } from '../git/branch-update.js';
import { STAGES } from '../gates/gates.js';

const marker = (what: string, key: string | number): string => `<!-- zforge:line-${what} ${key} -->`;
const short = (sha: string): string => sha.slice(0, 12);
/** A comment with this marker by the workflow's bot: the merge comment of that id was written too early to count. */
export const notFinishedMarker = (id: number): string => marker('not-finished', id);

const AGAIN = 'comment `/zforge merge` again';

export function placeComment(o: { id: number; place: number; of: number; defaultBranch: string }): string {
  return `${marker('place', o.id)}\nZforge: this change is in the merge line, place ${o.place} of ${o.of}. At its turn zforge merges ${o.defaultBranch} in, tests and reviews the result again, and merges the pull request. \`/zforge merge off\` takes it out.`;
}

/** A stage a run may name: the stage machine's, and the run loop's own stop over conflicts. */
const named = (stage: string): string => (stage === 'await-conflict-help' || (STAGES as readonly string[]).includes(stage) ? stage : 'unknown');

export function notFinishedComment(o: { id: number; stage: string }): string {
  const stage = named(o.stage);
  return `${notFinishedMarker(o.id)}\nZforge: not finished yet (stage ${stage}). Nothing was put in the merge line. Next: ${nextStep(stage)}. When zforge says the change is ready (and deployed, where it deploys), ${AGAIN}.`;
}

/** What a person does for a change that waits at `stage`: a push or an old run starts nothing by itself. */
function nextStep(stage: string): string {
  switch (stage) {
    case 'await-spec-approval': return 'a person approves the spec with the label zforge:spec-approved';
    case 'await-plan-approval': return 'a person approves the plan with the label zforge:plan-approved';
    case 'await-decision': return 'answer the open questions of the AI review (`/decide`)';
    case 'await-review': return 'a named reviewer approves this pull request, then comment `/zforge`';
    case 'await-deploy-approval': return 'a person with write access adds the label zforge:deploy-approved';
    case 'await-conflict-help': return 'solve the conflicts and push, then comment `/zforge`';
    case 'await-ai-review-help':
    case 'unknown': return "do what zforge's last comment asks";
    default: return 'comment `/zforge`, which goes on from there';
  }
}

/** Told once, when the change is finished, to a merge comment that came too early. */
export function earlyComment(o: { id: number }): string {
  return `${marker('early', o.id)}\nZforge: the \`/zforge merge\` comment was written before this change was finished, so it does not count. It is finished now: ${AGAIN}.`;
}

/** Why a request no longer counts, told once per comment (per branch tip when no comment can be named). */
export function outComment(o: { why: 'off' | 'edited' | 'fix-after' | 'fix-open' | 'pushed-after' | 'unreadable'; id?: number; tip: string; changeId: string }): string {
  const [what, text] = {
    off: ['off', 'this change was taken out of the merge line.'],
    edited: ['edited', `the \`/zforge merge\` comment was edited after it was written, so it does not count. ${AGAIN[0]!.toUpperCase()}${AGAIN.slice(1)} as a new comment.`],
    'fix-after': ['fix', `this change was taken out of the merge line: a \`/zforge fix\` or \`/zforge revise\` came after the request. When it is finished again, ${AGAIN}.`],
    'pushed-after': ['pushed', `this change was taken out of the merge line: somebody pushed to zforge/${o.changeId} after the \`/zforge merge\` comment, which does not cover that code. Look at it. If zforge has not said since the push that the change is ready, comment \`/zforge\` first (a push alone may start no run). Then ${AGAIN}.`],
    'fix-open': ['fix-open', `this change was taken out of the merge line: a \`/zforge fix\` still has points without an answer. Comment \`/zforge\` to try them again, or write a new \`/zforge fix\`. When it is finished again, ${AGAIN}.`],
    unreadable: ['unreadable', `nothing was merged: GitHub did not show what is needed to tell that the \`/zforge merge\` comment covers this code (who pushed, and when). ${AGAIN[0]!.toUpperCase()}${AGAIN.slice(1)}.`],
  }[o.why];
  return `${marker(what!, o.id ?? o.tip)}\nZforge: ${text}`;
}

/** The turn's run did not get the change finished with the default branch in it. */
export function gaveUpComment(o: { token: string; changeId: string; outcome: string; stage: string; defaultBranch: string; unverified?: boolean }): string {
  const stage = named(o.stage);
  const held = `${marker('held', o.token)}\nZforge: zforge/${o.changeId} gave up its turn in the merge line:`;
  // Another finished run would not change this one: only a new request covers the code without a verification.
  if (o.unverified === true) return `${held} its run did not verify the code it finished with. The other changes go on. That code may never have been tested by zforge. Look at what changed since the \`/zforge merge\` comment; when the code is right, ${AGAIN}: the new comment covers the code as it is then.`;
  const why = o.outcome !== 'success' ? `its run ${o.outcome === 'cancelled' ? 'was cancelled' : 'failed'}` : stage === 'done' ? `its run did not take ${o.defaultBranch} in` : `its run stopped at stage ${stage}`;
  const next = o.outcome === 'success' && stage === 'await-review'
    ? ' The code as it is now has no approval of a named reviewer (the merge of the default branch or a push changes the code). To go on, a named reviewer approves this pull request, then comment `/zforge`.'
    : '';
  return `${held} ${why}.${next} The other changes go on. When it is finished again it goes back to its place by itself. After a push by a person, or a \`/zforge fix\` or \`/zforge revise\`, it does not: ${AGAIN} then.`;
}

export function scopeComment(o: { id: number; tip: string; changeId: string; files: string[]; marked?: string[]; guarded?: string[]; defaultBranch: string }): string {
  return [
    marker('scope', `${o.tip} ${o.id}`),
    o.marked === undefined
      ? `Zforge: zforge/${o.changeId} was not merged. Since the \`/zforge merge\` comment, files changed that did not conflict with ${o.defaultBranch}:`
      : `Zforge: zforge/${o.changeId} was not merged. Conflict markers are left in, or files changed that did not conflict with ${o.defaultBranch}:`,
    fenced(o.files),
    // A new request takes the code as it is: not offered for code with markers, and it would not help a protected file.
    o.guarded !== undefined || o.marked !== undefined
      ? `${[...(o.marked === undefined ? [] : ['Remove the markers']), ...(o.guarded === undefined ? [] : [`Protected files (${o.guarded.length} of the list) must be as on ${o.defaultBranch}`])].join('. ')}${o.marked !== undefined && o.guarded === undefined ? ' and push' : '. Change that and push'}, comment \`/zforge\` so zforge verifies it, then ${AGAIN}.`
      : `Look at them. When they are right, comment on this pull request: \`/zforge merge\` accepts exactly this code, and lands at once if ${o.defaultBranch} has not moved.`,
  ].join('\n');
}

export function mergingComment(o: { id: number; tip: string; changeId: string; defaultBranch: string; base: string; commits: string[]; solved: string[]; deployed: string | null }): string {
  const shown = o.commits.slice(0, 20).map(short);
  const more = o.commits.length - shown.length;
  return [
    marker('merging', `${o.tip} ${o.id}`),
    `Zforge: merging zforge/${o.changeId} into ${o.defaultBranch} (commit ${short(o.tip)}, tested with ${o.defaultBranch} at ${short(o.base)}).`,
    o.commits.length === 0 ? `${o.defaultBranch} had not moved since the request.` : `Merged in since the request: ${shown.join(', ')}${more > 0 ? ` and ${more} more` : ''}.`,
    ...(o.solved.length === 0 ? [] : ['Files with solved conflicts:', fenced(o.solved)]),
    ...(o.deployed === null || o.deployed === o.tip ? [] : [`The last deploy was of commit ${short(o.deployed)}: it did not have what came after.`]),
  ].join('\n');
}

export function refusedMergeComment(o: { id: number; tip: string; changeId: string; reasons: string[] }): string {
  return [
    marker('refused', `${o.tip} ${o.id}`),
    `Zforge: zforge/${o.changeId} was not merged. What GitHub answered, by merge method:`,
    fenced(o.reasons.map((r) => inert(r, [], 320))),
    `The other changes go on. When that is sorted out, ${AGAIN}.`,
  ].join('\n');
}

export function failedMergeComment(o: { id: number; tip: string; changeId: string }): string {
  return `${marker('error', `${o.tip} ${o.id}`)}\nZforge: zforge/${o.changeId} could not be checked or merged (see the workflow logs). The other changes go on: ${AGAIN} to retry.`;
}

/** `token`: from the line's state, which an agent can write: only one that zforge makes is shown. */
export function lostTurnComment(o: { token: string; changeId: string }): string {
  return `${marker('lost', /^[0-9a-f]{32}$/.test(o.token) ? o.token : 'turn')}\nZforge: the turn of zforge/${o.changeId} in the merge line was lost (its run did not report back). It keeps its place, and zforge gives it a turn again.`;
}

export function reviewComment(o: { id: number; tip: string; changeId: string; objection: { why: 'changes'; logins: string[] } | { why: 'approval' } }): string {
  const text = o.objection.why === 'changes'
    ? `${o.objection.logins.map((l) => `\`${l}\``).join(', ')} requested changes, and that is still open. Resolve it with them (they approve or dismiss their review), then ${AGAIN}.`
    : `this change needs the approval of a named reviewer, and there is none for its code (it may have been dismissed). When a reviewer has approved it, ${AGAIN}.`;
  return `${marker('review', `${o.tip} ${o.id}`)}\nZforge: zforge/${o.changeId} was not merged: ${text}`;
}

export function movedComment(o: { merge: string; defaultBranch: string; base: string }): string {
  return `${marker('moved', o.merge)}\nZforge: something else was merged into ${o.defaultBranch} in the same moment as this pull request. The merge (commit ${short(o.merge)}) was not tested with it: check ${o.defaultBranch} (tested with it at ${short(o.base)}).`;
}
