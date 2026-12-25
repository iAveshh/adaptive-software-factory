/**
 * The merge line's comments on a pull request. zforge's own text: numbers, commit ids and fixed sentences; file names
 * and GitHub's message only in a fence. The first line is the marker each is posted once by.
 */
import { inert } from '../checks/results.js';
import { fenced } from '../git/branch-update.js';
import { STAGES } from '../gates/gates.js';
import { box } from '../github/layout.js';

const marker = (what: string, key: string | number): string => `<!-- zforge:line-${what} ${key} -->`;
const short = (sha: string): string => sha.slice(0, 12);
/** A comment with this marker by the workflow's bot: the merge comment of that id was written too early to count. */
export const notFinishedMarker = (id: number): string => marker('not-finished', id);

const AGAIN = 'comment `/zforge merge` again';

/** The marker, what happened, what the reader does (when something is needed), then the facts. */
const say = (mark: string, head: string, todo: string | null, ...more: string[]): string =>
  [`${mark}\n${head}`, ...(todo === null ? [] : [box('IMPORTANT', `**Your turn: ${todo}`)]), ...more].join('\n\n');

export function placeComment(o: { id: number; place: number; of: number; defaultBranch: string }): string {
  return say(marker('place', o.id), `**This change is in the merge line: place ${o.place} of ${o.of}.** Nothing is needed from you.`, null,
    `At its turn zforge merges ${o.defaultBranch} in, tests and reviews the result again, and merges the pull request. To take it out, comment \`/zforge merge off\`.`);
}

/** A stage a run may name: the stage machine's, and the run loop's own stop over conflicts. */
const named = (stage: string): string => (stage === 'await-conflict-help' || (STAGES as readonly string[]).includes(stage) ? stage : 'unknown');

export function notFinishedComment(o: { id: number; stage: string }): string {
  return say(notFinishedMarker(o.id), `**Nothing was put in the merge line: this change is not finished yet** (zforge's current step: \`${named(o.stage)}\`).`, null,
    `Comment \`/zforge merge\` again when zforge says the change is ready.`);
}

/** Told once, when the change is finished, to a merge comment that came too early. */
export function earlyComment(o: { id: number }): string {
  return say(marker('early', o.id), '**Your `/zforge merge` does not count: you wrote it before this change was finished.**', `${AGAIN}.** It is finished now.`);
}

/** Why a request no longer counts, told once per comment (per branch tip when no comment can be named). */
export function outComment(o: { why: 'off' | 'edited' | 'fix-after' | 'pushed-after' | 'unreadable'; id?: number; tip: string; changeId: string }): string {
  const [what, head, todo, more] = ({
    off: ['off', '**This change was taken out of the merge line.**', null, null],
    edited: ['edited', '**Your `/zforge merge` does not count: the comment was edited after it was written.**', 'write `/zforge merge` again as a new comment.**', null],
    'fix-after': ['fix', '**This change was taken out of the merge line:** a `/zforge fix` or `/zforge revise` came after the request.', null, `When it is finished again, ${AGAIN}.`],
    'pushed-after': ['pushed', `**This change was taken out of the merge line:** somebody pushed to \`zforge/${o.changeId}\` after the \`/zforge merge\` comment, which does not cover that code.`, `look at the new code, then ${AGAIN}.**`, null],
    unreadable: ['unreadable', '**Nothing was merged:** GitHub did not show who pushed and when, so zforge cannot tell that the `/zforge merge` comment covers this code.', `${AGAIN}.**`, null],
  } as const)[o.why];
  return say(marker(what, o.id ?? o.tip), head, todo, ...(more === null ? [] : [more]));
}

/** The turn's run did not get the change finished with the default branch in it. */
export function gaveUpComment(o: { token: string; changeId: string; outcome: string; stage: string; defaultBranch: string; unverified?: boolean }): string {
  const stage = named(o.stage);
  const mark = marker('held', o.token);
  const head = `**\`zforge/${o.changeId}\` gave up its turn in the merge line:**`;
  // Another finished run would not change this one: only a new request covers the code without a verification.
  if (o.unverified === true) {
    return say(mark, `${head} its run did not verify the code it finished with.`, `check the code, then ${AGAIN}.** The new comment covers the code as it is then.`,
      'That code may never have been tested by zforge: look at what changed since the `/zforge merge` comment. The other changes go on.');
  }
  const why = o.outcome !== 'success' ? `its run ${o.outcome === 'cancelled' ? 'was cancelled' : 'failed'}` : stage === 'done' ? `its run did not take ${o.defaultBranch} in` : `its run stopped at zforge's step \`${stage}\``;
  return say(mark, `${head} ${why}.`, null, 'The other changes go on. When it is finished again it goes back to its place by itself.');
}

export function scopeComment(o: { id: number; tip: string; changeId: string; files: string[]; marked?: string[]; defaultBranch: string }): string {
  return say(
    marker('scope', `${o.tip} ${o.id}`),
    o.marked === undefined
      ? `**\`zforge/${o.changeId}\` was not merged:** files changed after your \`/zforge merge\` comment that did not conflict with ${o.defaultBranch}.`
      : `**\`zforge/${o.changeId}\` was not merged:** conflict markers are left in, or files changed after your \`/zforge merge\` comment that did not conflict with ${o.defaultBranch}.`,
    `look at the files below. When they are right, ${AGAIN}.**`,
    fenced(o.files),
  );
}

export function mergingComment(o: { id: number; tip: string; changeId: string; defaultBranch: string; base: string; commits: string[]; solved: string[]; deployed: string | null }): string {
  const shown = o.commits.slice(0, 20).map(short);
  const more = o.commits.length - shown.length;
  return say(
    marker('merging', `${o.tip} ${o.id}`),
    `**zforge is merging \`zforge/${o.changeId}\` into ${o.defaultBranch}.** Nothing is needed from you.`,
    null,
    [
      `It merges commit ${short(o.tip)}, tested with ${o.defaultBranch} at ${short(o.base)}.`,
      o.commits.length === 0 ? `${o.defaultBranch} had not moved since the request.` : `Merged in since the request: ${shown.join(', ')}${more > 0 ? ` and ${more} more` : ''}.`,
      ...(o.solved.length === 0 ? [] : ['Files with solved conflicts:', fenced(o.solved)]),
      ...(o.deployed === null || o.deployed === o.tip ? [] : [`The last deploy was of commit ${short(o.deployed)}: it did not have what came after.`]),
    ].join('\n\n'),
  );
}

export function refusedMergeComment(o: { id: number; tip: string; changeId: string; reasons: string[] }): string {
  return say(
    marker('refused', `${o.tip} ${o.id}`),
    `**\`zforge/${o.changeId}\` was not merged: GitHub refused the merge.**`,
    `sort out what GitHub answered below, then ${AGAIN}.**`,
    'What GitHub answered, by merge method:',
    fenced(o.reasons.map((r) => inert(r, [], 320))),
    'The other changes go on.',
  );
}

export function failedMergeComment(o: { id: number; tip: string; changeId: string }): string {
  return say(marker('error', `${o.tip} ${o.id}`), `**\`zforge/${o.changeId}\` was not merged: it could not be checked or merged** (see the workflow logs).`, `${AGAIN} to retry.**`, 'The other changes go on.');
}

export function movedComment(o: { merge: string; defaultBranch: string; base: string }): string {
  return say(marker('moved', o.merge), `**This pull request was merged, but something else was merged into ${o.defaultBranch} in the same moment.**`, `check ${o.defaultBranch}.**`,
    `The merge (commit ${short(o.merge)}) was not tested with that other change. It was tested with ${o.defaultBranch} at ${short(o.base)}.`);
}
