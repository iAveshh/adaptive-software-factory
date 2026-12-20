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
export function jiraRelationsClient(jira: JiraClient, gh: { pullsByHead(branch: string): Promise<HeadPr[]> }, issue: JiraIssue, parentKey: string | null, cfg: FactoryConfig): Pick<RelationsClient, 'issueRelations' | 'pullsByHead'> & { childrenUnread: boolean } {
  const project = issue.projectKey;
  const linkType = (cfg.jira?.blocksLinkType ?? JIRA_BLOCKS_DEFAULT).trim().toLowerCase();
  const client = {
    childrenUnread: false,
    pullsByHead: (b: string) => gh.pullsByHead(b),
    async issueRelations() {
      // The blockers are in the ticket already read: a children read that fails (an outage) must not drop them, or a
      // blocked ticket would run. It leaves the parts unknown instead (childrenUnread: no parts stop, the facts say so).
      let ownParts: RelIssue[] = [];
      let parentParts: RelIssue[] | null = null;
      try {
        ownParts = (await jira.children(issue.key)).map((c) => relChild(c, project));
        parentParts = parentKey === null ? null : (await jira.children(parentKey)).map((c) => relChild(c, project));
      } catch {
        client.childrenUnread = true;
        ownParts = [];
        parentParts = null;
      }
      const seen = new Set<string>();
      const all: RelIssue[] = [];
      for (const l of issue.inward) {
        if (l.type.trim().toLowerCase() !== linkType || l.key === issue.key || seen.has(l.key) || !/^[A-Z][A-Z0-9_]{0,9}-[1-9][0-9]{0,9}$/.test(l.key)) continue;
        seen.add(l.key);
        all.push({ number: jiraNumber(l.key), title: '', body: '', state: l.statusCategory === 'done' ? 'closed' : 'open', reason: null, sameRepo: projectOf(l.key) === project });
      }
      // Open blockers first, so the cap never hides one behind done ones.
      const blockers = [...all.filter((b) => b.state === 'open'), ...all.filter((b) => b.state !== 'open')].slice(0, BLOCKERS_MAX);
      return { ownParts, blockers, parentParts };
    },
  };
  return client;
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
    .filter((l) => FACT_RE.test(l) && !/[\u0000-\u001f\u007f]/.test(l) && l.length <= 6000)
    .slice(0, 4);
}
