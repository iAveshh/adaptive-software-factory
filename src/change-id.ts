/**
 * What a factory change id says about where its ticket lives. `issue-<n>`: a GitHub issue of this repository. With
 * `jira.projectKey` set, `<KEY>-<n>`: a Jira ticket of that project (the id is the Jira key itself). Anything else: a
 * change with no ticket the factory can read.
 */
export type ChangeSource = { kind: 'issue'; number: number } | { kind: 'jira'; key: string } | { kind: 'other' };

const ISSUE_ID = /^issue-([1-9][0-9]*)$/;

export function changeSource(id: string, jiraKey?: string): ChangeSource {
  const i = ISSUE_ID.exec(id);
  if (i !== null) return { kind: 'issue', number: Number(i[1]) };
  if (jiraKey !== undefined && id.startsWith(`${jiraKey}-`) && /^[1-9][0-9]{0,9}$/.test(id.slice(jiraKey.length + 1))) return { kind: 'jira', key: id };
  return { kind: 'other' };
}

/** The GitHub issue number of an `issue-<n>` change, otherwise null. */
export function issueNumberOf(id: string): number | null {
  const s = changeSource(id);
  return s.kind === 'issue' ? s.number : null;
}

/** True when the id is a Jira key of the configured project. */
export const isJiraChange = (id: string, jiraKey: string | undefined): boolean => changeSource(id, jiraKey).kind === 'jira';
