import type { Approval } from '../gates/gates.js';
import { scrubSecrets } from '../evidence/scrub.js';

export type CommandRunner = (cmd: string, args: string[]) => Promise<{ stdout: string; exitCode: number }>;

export interface LabelEvent {
  label: string;
  actor: string;
  action: 'labeled' | 'unlabeled';
  /** ISO timestamp from the API; used to order events when present. */
  createdAt?: string;
  /** API event id; tie-breaker when createdAt is equal. */
  id?: number;
}

export interface GithubClient {
  labelEvents(pr: number): Promise<LabelEvent[]>;
  changedPaths(pr: number): Promise<string[]>;
  labels(pr: number): Promise<string[]>;
  comment(pr: number, body: string): Promise<void>;
}

/*
 * gh calls used (tests assert these exact args):
 *   labelEvents:  gh api repos/<repo>/issues/<n>/events --paginate --slurp   (slurp => array of pages)
 *   changedPaths: gh pr diff <n> --repo <repo> --name-only
 *   labels:       gh pr view <n> --repo <repo> --json labels
 *   comment:      gh pr comment <n> --repo <repo> --body <body>
 */
export class GhCliClient implements GithubClient {
  constructor(
    private readonly run: CommandRunner,
    private readonly repo: string,
  ) {
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || repo.split('/').some((p) => p === '.' || p === '..')) throw new Error(`invalid repo "${repo}", expected owner/name`);
  }

  private async gh(args: string[]): Promise<string> {
    const { stdout, exitCode } = await this.run('gh', args);
    if (exitCode !== 0) {
      // Redact the comment body so it is not echoed into error messages.
      const shown = args.map((a, i) => (args[i - 1] === '--body' ? '<redacted>' : a));
      throw new Error(`command failed (exit ${exitCode}): gh ${shown.join(' ')}\n${scrubSecrets(stdout).slice(0, 500)}`);
    }
    return stdout;
  }

  async labelEvents(pr: number): Promise<LabelEvent[]> {
    const out = await this.gh(['api', `repos/${this.repo}/issues/${pr}/events`, '--paginate', '--slurp']);
    const pages = JSON.parse(out) as unknown[];
    const raw = pages.flat() as Array<{
      event?: string;
      label?: { name?: string };
      actor?: { login?: string } | null;
      created_at?: string;
      id?: number;
    }>;
    const events: LabelEvent[] = [];
    for (const e of raw) {
      if ((e.event === 'labeled' || e.event === 'unlabeled') && e.label?.name) {
        // A missing actor (deleted/ghost account) becomes '' and never counts as an approval.
        const ev: LabelEvent = { label: e.label.name, actor: e.actor?.login ?? '', action: e.event };
        if (e.created_at) ev.createdAt = e.created_at;
        if (typeof e.id === 'number') ev.id = e.id;
        events.push(ev);
      }
    }
    return events;
  }

  async changedPaths(pr: number): Promise<string[]> {
    const out = await this.gh(['pr', 'diff', String(pr), '--repo', this.repo, '--name-only']);
    return out.split('\n').map((l) => l.trim()).filter(Boolean);
  }

  async labels(pr: number): Promise<string[]> {
    const out = await this.gh(['pr', 'view', String(pr), '--repo', this.repo, '--json', 'labels']);
    return (JSON.parse(out) as { labels: { name: string }[] }).labels.map((l) => l.name);
  }

  async comment(pr: number, body: string): Promise<void> {
    await this.gh(['pr', 'comment', String(pr), '--repo', this.repo, '--body', body]);
  }
}

const GATE_LABELS: Record<string, 'spec' | 'plan'> = {
  'factory:spec-approved': 'spec',
  'factory:plan-approved': 'plan',
};

// A label counts only if its last event is 'labeled'. The actor is preserved so
// nextStage() can discard approvals made by bot accounts (human-only approvals).
export function approvalsFromEvents(events: LabelEvent[]): Approval[] {
  // Total order: events with no createdAt sort before dated ones and keep input order
  // among themselves; dated events sort by (createdAt, id ?? 0, input index).
  const ordered = events
    .map((e, i) => ({ e, i }))
    .sort((a, b) => {
      const ca = a.e.createdAt;
      const cb = b.e.createdAt;
      if (!ca && !cb) return a.i - b.i;
      if (!ca) return -1;
      if (!cb) return 1;
      // Compare as instants (+00:00 and Z are the same time); string compare only if neither parses.
      const ta = Date.parse(ca);
      const tb = Date.parse(cb);
      if (Number.isNaN(ta) && Number.isNaN(tb)) {
        if (ca !== cb) return ca < cb ? -1 : 1;
      } else if (ta !== tb) {
        return Number.isNaN(ta) ? -1 : Number.isNaN(tb) ? 1 : ta - tb;
      }
      const ia = a.e.id ?? 0;
      const ib = b.e.id ?? 0;
      if (ia !== ib) return ia - ib;
      return a.i - b.i;
    })
    .map((x) => x.e);
  const last = new Map<string, LabelEvent>();
  for (const e of ordered) if (e.label in GATE_LABELS) last.set(e.label, e);
  const approvals: Approval[] = [];
  for (const [label, e] of last) {
    // Fail closed: an approval with no known actor is never returned.
    if (e.action === 'labeled' && e.actor) {
      const a: Approval = { gate: GATE_LABELS[label]!, actor: e.actor };
      if (e.createdAt) a.at = e.createdAt;
      approvals.push(a);
    }
  }
  return approvals;
}
