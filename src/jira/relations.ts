/**
 * Parents, parts and blockers of a Jira change (item 5 for Jira): an adapter that gives the GitHub relations code
 * (src/github/relations.ts) the Jira ticket's child tickets, its parent's child tickets and its inward links of
 * `jira.blocksLinkType`, in the RelationsClient shape. Pull requests still come from GitHub. Only standard fields and
 * endpoints, so it works the same on every Jira Cloud plan.
 *
 * The facts lines reach the pull-request body through GITHUB_ENV (FACTORY_JIRA_RELATIONS, base64), because the body is
 * built where no Jira token is: decodeFacts keeps only lines of the shapes relationLines writes.
 */
import type { FactoryConfig } from '../config/schema.js';
import { JIRA_BLOCKS_DEFAULT } from '../config/schema.js';
import type { HeadPr } from '../github/client.js';
import type { RelationsClient, RelIssue } from '../github/relations.js';
import type { JiraChild, JiraClient, JiraIssue } from './client.js';
import { jiraNumber } from './ticket.js';

/** Blockers looked at, at most (as the children cap). */
export const BLOCKERS_MAX = 50;

const projectOf = (key: string): string => key.slice(0, key.lastIndexOf('-'));

function relChild(c: JiraChild, project: string): RelIssue {
  return { number: jiraNumber(c.key), title: c.summary, body: '', state: c.statusCategory === 'done' ? 'closed' : 'open', reason: null, sameRepo: projectOf(c.key) === project };
}

/**
 * The relation reads of Jira ticket `issue` (already read), whose parent `parentKey` was read and signed (null: no parent,
 * or one in another project or hidden, so no parts). `gh` gives the pull requests.
 */
export function jiraRelationsClient(jira: JiraClient, gh: { pullsByHead(branch: string): Promise<HeadPr[]> }, issue: JiraIssue, parentKey: string | null, cfg: FactoryConfig): Pick<RelationsClient, 'issueRelations' | 'pullsByHead'> {
  const project = issue.projectKey;
  const linkType = (cfg.jira?.blocksLinkType ?? JIRA_BLOCKS_DEFAULT).trim().toLowerCase();
  return {
    pullsByHead: (b) => gh.pullsByHead(b),
    async issueRelations() {
      const ownParts = (await jira.children(issue.key)).map((c) => relChild(c, project));
      const parentParts = parentKey === null ? null : (await jira.children(parentKey)).map((c) => relChild(c, project));
      const seen = new Set<string>();
      const blockers: RelIssue[] = [];
      for (const l of issue.inward) {
        if (l.type.trim().toLowerCase() !== linkType || l.key === issue.key || seen.has(l.key) || !/^[A-Z][A-Z0-9_]{0,9}-[1-9][0-9]{0,9}$/.test(l.key)) continue;
        seen.add(l.key);
        blockers.push({ number: jiraNumber(l.key), title: '', body: '', state: l.statusCategory === 'done' ? 'closed' : 'open', reason: null, sameRepo: projectOf(l.key) === project });
        if (blockers.length >= BLOCKERS_MAX) break;
      }
      return { ownParts, blockers, parentParts };
    },
  };
}

const FACT_RE = /^(Part of |Depends on: |Siblings: |Relations: not read )/;

/** The facts lines for GITHUB_ENV: base64 of the lines joined by newlines (at most 4 lines, 6,000 bytes). */
export function encodeFacts(lines: string[]): string {
  return Buffer.from(lines.slice(0, 4).join('\n'), 'utf8').subarray(0, 6000).toString('base64');
}

/** The facts lines back from FACTORY_JIRA_RELATIONS; only lines of the shapes relationLines writes, without control characters. */
export function decodeFacts(value: string | undefined): string[] | undefined {
  if (value === undefined || value === '' || !/^[A-Za-z0-9+/=]{1,8000}$/.test(value)) return undefined;
  return Buffer.from(value, 'base64').toString('utf8').split('\n')
    .filter((l) => FACT_RE.test(l) && !/[\u0000-\u001f\u007f]/.test(l) && l.length <= 2000)
    .slice(0, 4);
}
