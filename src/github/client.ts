import type { Approval } from '../gates/gates.js';

export type CommandRunner = (cmd: string, args: string[]) => Promise<{ stdout: string; exitCode: number }>;

export interface LabelEvent {
  label: string;
  actor: string;
  action: 'labeled' | 'unlabeled';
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
  ) {}

  private async gh(args: string[]): Promise<string> {
    const { stdout, exitCode } = await this.run('gh', args);
    if (exitCode !== 0) {
      throw new Error(`command failed (exit ${exitCode}): gh ${args.join(' ')}\n${stdout}`);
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
    }>;
    const events: LabelEvent[] = [];
    for (const e of raw) {
      if ((e.event === 'labeled' || e.event === 'unlabeled') && e.label?.name) {
        events.push({ label: e.label.name, actor: e.actor?.login ?? '', action: e.event });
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
  const last = new Map<string, LabelEvent>();
  for (const e of events) if (e.label in GATE_LABELS) last.set(e.label, e);
  const approvals: Approval[] = [];
  for (const [label, e] of last) {
    if (e.action === 'labeled') approvals.push({ gate: GATE_LABELS[label]!, actor: e.actor });
  }
  return approvals;
}
