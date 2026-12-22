import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { onTerminal, type FullRunner } from '../src/cli/runner.js';
import { parseConfig } from '../src/config/load.js';
import type { FactoryConfig } from '../src/config/schema.js';
import { look, make, ReviewersRefused, type OnTerminal } from '../src/member/github-setup.js';
import type { Project } from '../src/member/project.js';
import { tempFolder } from '../src/member/temp.js';

const P: Project = { root: '/nowhere', repo: 'o/r', defaultBranch: 'main', sha: 'a'.repeat(40) };

const config = (o: { approval?: 'environment' | 'label'; reviewers?: string[]; secrets?: string[]; agents?: boolean; gates?: string; extra?: string } = {}): FactoryConfig =>
  parseConfig(`client: acme
${o.agents === false ? 'agents: []\nlocalHarnesses: [claude-code]' : 'agents:\n  - harness: claude-code\n    auth: anthropic-key'}
stack:
  language: ts
  testCommand: npm test
codeHost:
  kind: github
  defaultBranch: main
deploy:
  adapter: command
  command: node deploy.mjs
  environment: production
  approval: ${o.approval ?? 'environment'}
  secrets: [${(o.secrets ?? []).join(', ')}]
reviewers: [${(o.reviewers ?? ['alice', 'bob']).join(', ')}]
aiReview:
  enabled: false
${o.gates ?? ''}${o.extra ?? ''}`, 'factory.yaml');

interface State {
  labels: Set<string>;
  secrets: Set<string>;
  orgSecrets: Set<string>;
  envSecrets: Map<string, Set<string>>;
  /** Environment name and whether it has reviewers. */
  environments: Map<string, boolean>;
  actions: boolean;
  rules: { name: string; rules: { type: string; parameters?: Record<string, unknown> }[] }[];
  classic?: Record<string, unknown>;
  writers: string[];
  admin: boolean;
  organisation: boolean;
}
interface Call { method: string; path: string; body?: unknown }
type Answer = { status: number; message: string; errors?: unknown[] };

/** A gh that keeps state. `fail` answers a `METHOD path` first; a function may change the state and answer nothing. */
function hub(start: Partial<State> = {}, fail: [RegExp, Answer | (() => Answer | undefined)][] = []) {
  const s: State = {
    labels: new Set(), secrets: new Set(), orgSecrets: new Set(), envSecrets: new Map(), environments: new Map(),
    actions: false, rules: [], writers: ['alice', 'bob'], admin: true, organisation: false, ...start,
  };
  const calls: Call[] = [];
  const ok = (body: unknown) => ({ stdout: JSON.stringify(body), stderr: '', exitCode: 0 });
  const no = (a: Answer) => ({ stdout: JSON.stringify({ message: a.message, status: String(a.status), ...(a.errors === undefined ? {} : { errors: a.errors }) }), stderr: `gh: ${a.message} (HTTP ${a.status})`, exitCode: 1 });
  const missing = no({ status: 404, message: 'Not Found' });
  const names = (set: Set<string>) => ok([{ total_count: set.size, secrets: [...set].map((name) => ({ name })) }]);

  const run: FullRunner = async (cmd, args) => {
    if (cmd !== 'gh' || args[0] !== 'api') throw new Error(`unexpected ${cmd} ${args.join(' ')}`);
    const rest = args.slice(1);
    const method = rest[0] === '-X' ? rest.splice(0, 2)[1]! : 'GET';
    const url = rest.shift()!;
    const input = rest.indexOf('--input');
    const body = input < 0 ? undefined : JSON.parse(readFileSync(rest[input + 1]!, 'utf8')) as Record<string, unknown>;
    calls.push({ method, path: url, ...(body === undefined ? {} : { body }) });
    const path = url.replace(/^repos\/o\/r\/?/, '').replace(/\?.*$/, '');
    for (const [re, a] of fail) {
      if (!re.test(`${method} ${path}`)) continue;
      const answer = typeof a === 'function' ? a() : a;
      if (answer !== undefined) return no(answer);
    }
    let m: RegExpExecArray | null;
    if (url.startsWith('users/')) return ok({ id: url === 'users/alice' ? 11 : 12, type: 'User' });
    if (method === 'PUT' && path === 'actions/permissions/workflow') {
      s.actions = (body as { can_approve_pull_request_reviews: boolean }).can_approve_pull_request_reviews;
      return ok({});
    }
    if (method === 'PUT' && (m = /^environments\/([^/]+)$/.exec(path)) !== null) {
      s.environments.set(decodeURIComponent(m[1]!), ((body as { reviewers?: unknown[] }).reviewers?.length ?? 0) > 0);
      return ok({ name: m[1] });
    }
    if (method === 'POST' && path === 'labels') {
      s.labels.add((body as { name: string }).name);
      return ok(body);
    }
    if (method === 'POST' && path === 'rulesets') {
      s.rules.push(body as State['rules'][number]);
      return ok({ id: 1 });
    }
    if (method !== 'GET') return no({ status: 500, message: `unexpected ${method} ${path}` });
    if (path === '') return ok({ default_branch: 'main', owner: { type: s.organisation ? 'Organization' : 'User' }, permissions: { admin: s.admin } });
    if (path === 'actions/secrets') return s.admin ? names(s.secrets) : missing;
    if (path === 'actions/organization-secrets') return s.admin ? names(s.orgSecrets) : missing;
    if ((m = /^environments\/([^/]+)\/secrets$/.exec(path)) !== null) return s.admin ? names(s.envSecrets.get(m[1]!) ?? new Set()) : missing;
    if ((m = /^labels\/(.+)$/.exec(path)) !== null) return s.labels.has(decodeURIComponent(m[1]!)) ? ok({ name: m[1] }) : missing;
    if ((m = /^environments\/([^/]+)$/.exec(path)) !== null) {
      const reviewed = s.environments.get(decodeURIComponent(m[1]!));
      return reviewed === undefined ? missing : ok({ protection_rules: reviewed ? [{ type: 'required_reviewers', reviewers: [{ type: 'User' }] }] : [] });
    }
    if (path === 'actions/permissions/workflow') return s.admin ? ok({ default_workflow_permissions: 'read', can_approve_pull_request_reviews: s.actions }) : no({ status: 403, message: 'Must have admin rights' });
    if (path === 'branches/main/protection') return !s.admin ? missing : s.classic === undefined ? no({ status: 404, message: 'Branch not protected' }) : ok(s.classic);
    if (path === 'rules/branches/main') return ok([s.rules.flatMap((r) => r.rules)]);
    if (path === 'rulesets') return ok([s.rules.map((r) => ({ name: r.name }))]);
    if (path === 'collaborators') return ok([[...s.writers.map((login) => ({ login, type: 'User', permissions: { push: true } })), { login: 'reader', type: 'User', permissions: { push: false } }, { login: 'ci[bot]', type: 'Bot', permissions: { push: true } }]]);
    return missing;
  };
  const asked: { file: string; args: string[]; env: Record<string, string | undefined> }[] = [];
  const terminal: OnTerminal = async (file, args, env) => {
    asked.push({ file, args, env });
    const at = args.indexOf('--env');
    if (at < 0) s.secrets.add(args[2]!);
    else s.envSecrets.set(args[at + 1]!, new Set([...(s.envSecrets.get(args[at + 1]!) ?? []), args[2]!]));
    return 0;
  };
  const writes = (): Call[] => calls.filter((c) => c.method !== 'GET');
  return { s, run, terminal, calls, writes, asked };
}

const LABELS = ['factory', 'factory:spec-approved', 'factory:plan-approved'];
const whats = (l: { what: string }[]): string[] => l.map((c) => c.what);

describe('factory setup on GitHub: a new repository', () => {
  it('lists what is missing, only with GET, makes it, and the second look finds nothing', async () => {
    const h = hub();
    const first = await look(P, config(), h.run, { rule: true });
    expect(h.writes()).toEqual([]);
    expect(first).toMatchObject({ admin: true, differs: [], unknown: [] });
    expect(first.changes.map((c) => c.kind)).toEqual(['environment', 'label', 'label', 'label', 'actions', 'rule', 'secret']);
    expect(whats(first.changes)).toEqual([
      'environment production, which asks alice, bob to approve each deploy',
      ...LABELS.map((l) => `label ${l}`),
      'let GitHub Actions create and approve pull requests',
      'rule "factory: protect main": a pull request with 1 approval, stale approvals are dismissed, no force push or deletion (2 people can write). A deploy adds a commit, so approve again before you merge',
      'secret ANTHROPIC_API_KEY (gh asks you for its value)',
    ]);

    const done = await make(first.changes, h.run, h.terminal);
    expect(done.failed).toBeUndefined();
    expect(done.made).toHaveLength(7);
    expect(done.noSecret).toEqual([]);
    expect(done.notes).toEqual(['secret ANTHROPIC_API_KEY is set. GitHub shows only names: if the value was empty or wrong, set it again with: gh secret set ANTHROPIC_API_KEY --repo o/r']);
    expect(h.writes()).toEqual([
      { method: 'PUT', path: 'repos/o/r/environments/production', body: { reviewers: [{ type: 'User', id: 11 }, { type: 'User', id: 12 }] } },
      ...LABELS.map((name) => ({ method: 'POST', path: 'repos/o/r/labels', body: expect.objectContaining({ name, color: expect.stringMatching(/^[0-9a-f]{6}$/) }) })),
      { method: 'PUT', path: 'repos/o/r/actions/permissions/workflow', body: { can_approve_pull_request_reviews: true } },
      {
        method: 'POST', path: 'repos/o/r/rulesets', body: {
          name: 'factory: protect main', target: 'branch', enforcement: 'active',
          conditions: { ref_name: { include: ['~DEFAULT_BRANCH'], exclude: [] } },
          rules: [
            { type: 'deletion' }, { type: 'non_fast_forward' },
            { type: 'pull_request', parameters: { required_approving_review_count: 1, dismiss_stale_reviews_on_push: true, require_code_owner_review: false, require_last_push_approval: false, required_review_thread_resolution: false } },
          ],
        },
      },
    ]);
    expect(h.asked).toEqual([{ file: 'gh', args: ['secret', 'set', 'ANTHROPIC_API_KEY', '--repo', 'o/r'], env: { GH_PROMPT_DISABLED: undefined } }]);
    expect(Object.keys(h.asked[0]!.env)).toEqual(['GH_PROMPT_DISABLED']);

    const before = h.writes().length;
    expect(await look(P, config(), h.run, { rule: true })).toEqual({ changes: [], differs: [], unknown: [], admin: true });
    expect(h.writes()).toHaveLength(before);
  });

  it('does not look at the branch rule when not asked to', async () => {
    const h = hub();
    expect((await look(P, config(), h.run, { rule: false })).changes.map((c) => c.kind)).not.toContain('rule');
    expect(h.calls.map((c) => c.path).filter((p) => p.includes('rules') || p.includes('collaborators'))).toEqual([]);
  });

  it('with no agent in CI: no secret and no Actions switch', async () => {
    const h = hub();
    const l = await look(P, config({ agents: false }), h.run, { rule: false });
    expect(l.changes.map((c) => c.kind)).toEqual(['environment', 'label', 'label', 'label', 'label']);
    expect(whats(l.changes)).toContain('label factory:local');
  });

  it('a secret for the deploy goes to the environment, which is made first also with the label approval', async () => {
    const h = hub({ actions: true, labels: new Set([...LABELS, 'factory:deploy-approved']), secrets: new Set(['ANTHROPIC_API_KEY']) });
    const l = await look(P, config({ approval: 'label', secrets: ['DEPLOY_TOKEN'] }), h.run, { rule: false });
    expect(whats(l.changes)).toEqual(['environment production, for its secrets', 'secret DEPLOY_TOKEN (gh asks you for its value)']);
    await make([...l.changes].reverse(), h.run, h.terminal);
    expect(h.writes()).toEqual([{ method: 'PUT', path: 'repos/o/r/environments/production', body: {} }]);
    expect(h.asked[0]!.args).toEqual(['secret', 'set', 'DEPLOY_TOKEN', '--repo', 'o/r', '--env', 'production']);
  });

  it('with the label approval and no secret, no environment is made', async () => {
    const h = hub();
    expect(whats((await look(P, config({ approval: 'label' }), h.run, { rule: false })).changes)).toContain('label factory:deploy-approved');
    expect((await look(P, config({ approval: 'label' }), h.run, { rule: false })).changes.map((c) => c.kind)).not.toContain('environment');
  });

  it('does not ask for a secret that the organisation already shares', async () => {
    const h = hub({ organisation: true, orgSecrets: new Set(['ANTHROPIC_API_KEY']) });
    expect((await look(P, config(), h.run, { rule: false })).changes.map((c) => c.kind)).not.toContain('secret');
  });

  it('what cannot be read is unknown, not a change', async () => {
    const h = hub({ admin: false });
    const l = await look(P, config(), h.run, { rule: true });
    expect(l.admin).toBe(false);
    expect(l.changes.map((c) => c.kind)).not.toContain('secret');
    expect(l.changes.map((c) => c.kind)).not.toContain('actions');
    expect(l.changes.map((c) => c.kind)).not.toContain('rule');
    expect(l.unknown).toEqual([
      'secret ANTHROPIC_API_KEY  ->  gh secret set ANTHROPIC_API_KEY --repo o/r',
      '"Allow GitHub Actions to create and approve pull requests"  ->  turn it on at https://github.com/o/r/settings/actions',
      'a rule that requires a pull request on main  ->  https://github.com/o/r/settings/rules',
    ]);
  });
});

describe('factory setup on GitHub: what is there stays', () => {
  it('an environment without reviewers is named with its link, and never written', async () => {
    const h = hub({ environments: new Map([['production', false]]) });
    const l = await look(P, config(), h.run, { rule: false });
    expect(l.differs).toEqual([{ what: 'environment production has no required reviewers, so every deploy is refused', link: 'https://github.com/o/r/settings/environments' }]);
    expect(l.changes.map((c) => c.kind)).not.toContain('environment');
  });

  it('a missing environment with no reviewer in factory.yaml is not made', async () => {
    const h = hub();
    const l = await look(P, config({ reviewers: [], gates: 'gates:\n  high: [spec, plan, deploy]\n' }), h.run, { rule: false });
    expect(l.changes.map((c) => c.kind)).not.toContain('environment');
    expect(whats(l.differs)).toEqual(['environment production needs required reviewers, and factory.yaml names none in reviewers']);
  });

  it('reads the environment again right before it writes: one that is there now is left alone', async () => {
    const h = hub();
    const l = await look(P, config(), h.run, { rule: false });
    h.s.environments.set('production', false);
    const done = await make(l.changes, h.run, h.terminal);
    expect(h.writes().map((c) => c.method + c.path)).not.toContain('PUTrepos/o/r/environments/production');
    expect(done.failed).toBeUndefined();
    expect(whats(done.made)).not.toContain(l.changes[0]!.what);
    expect(done.notes).toContain('environment production is there now, so nothing in it was changed: https://github.com/o/r/settings/environments');
  });

  it('a label that someone else made in between is left alone', async () => {
    const h = hub({}, [[/^POST labels/, { status: 422, message: 'Validation Failed', errors: [{ resource: 'Label', code: 'already_exists', field: 'name' }] }]]);
    const l = await look(P, config(), h.run, { rule: false });
    const done = await make(l.changes, h.run, h.terminal);
    expect(done.failed).toBeUndefined();
    expect(done.notes).toContain('label factory is there now');
  });

  it.each([
    ['a rule', { rules: [{ name: 'mine', rules: [{ type: 'pull_request', parameters: { required_approving_review_count: 0 } }] }] }],
    ['classic protection', { classic: { required_pull_request_reviews: { required_approving_review_count: 0 } } }],
  ])('%s that requires a pull request: no new rule, and stale approvals are named', async (_name, start) => {
    const h = hub(start);
    const l = await look(P, config(), h.run, { rule: true });
    expect(l.changes.map((c) => c.kind)).not.toContain('rule');
    expect(l.differs).toEqual([{ what: 'approvals stay valid after new commits on main', link: 'https://github.com/o/r/settings/rules' }]);
  });

  it('a rule of the same name that does not protect the branch is left as it is', async () => {
    const h = hub({ rules: [{ name: 'factory: protect main', rules: [] }] });
    const l = await look(P, config(), h.run, { rule: true });
    expect(l.changes.map((c) => c.kind)).not.toContain('rule');
    expect(l.differs).toEqual([{ what: 'a rule "factory: protect main" is there, but no pull request is required on main (the rule may be off)', link: 'https://github.com/o/r/settings/rules' }]);
  });

  it('a rule that appears in between is not doubled', async () => {
    const h = hub();
    const l = await look(P, config(), h.run, { rule: true });
    h.s.rules.push({ name: 'other', rules: [{ type: 'pull_request' }] });
    const done = await make(l.changes, h.run, h.terminal);
    expect(h.writes().map((c) => c.path)).not.toContain('repos/o/r/rulesets');
    expect(done.notes).toContain('a pull request is required on main now, so no rule was added');
  });
});

describe('factory setup on GitHub: the branch rule', () => {
  const rule = async (start: Partial<State>, o: { owner?: string; gates?: string } = {}) => {
    const h = hub(start);
    const l = await look(P, config({ ...(o.gates === undefined ? {} : { gates: o.gates }) }), h.run, { rule: true, ...(o.owner === undefined ? {} : { owner: o.owner }) });
    const change = l.changes.find((c) => c.kind === 'rule')!;
    await make([change], h.run, h.terminal);
    const rules = (h.writes()[0]!.body as State['rules'][number]).rules;
    return { what: change.what, parameters: rules.find((r) => r.type === 'pull_request')!.parameters! };
  };

  it('asks no approval when one person can write, and says why', async () => {
    const r = await rule({ writers: ['alice'] }, { owner: '@o/team' });
    expect(r.parameters).toMatchObject({ required_approving_review_count: 0, require_code_owner_review: false, dismiss_stale_reviews_on_push: true });
    expect(r.what).toBe('rule "factory: protect main": a pull request, stale approvals are dismissed, no force push or deletion. No approval is required: only one person can write, and nobody can approve their own pull request');
  });

  it('asks a code owner only when the owner is a team', async () => {
    expect((await rule({}, { owner: '@o/team' })).parameters).toMatchObject({ required_approving_review_count: 1, require_code_owner_review: true });
    expect((await rule({}, { owner: '@alice' })).parameters).toMatchObject({ require_code_owner_review: false });
  });

  it('says nothing about a deploy when no gate deploys', async () => {
    expect((await rule({}, { gates: 'gates:\n  low: [spec]\n  medium: [spec]\n  high: [spec]\n' })).what).not.toContain('deploy adds');
  });

  const plan = { status: 403, message: 'Upgrade to GitHub Pro or make this repository public to enable this feature.' };

  it('on a plan without rulesets: one line, no rule', async () => {
    const h = hub({}, [[/rules\/branches|protection/, plan]]);
    const l = await look(P, config(), h.run, { rule: true });
    expect(l.changes.map((c) => c.kind)).not.toContain('rule');
    expect(l.differs).toEqual([{ what: "no rule protects main: the repository's GitHub plan does not offer one for private repositories", link: 'https://github.com/o/r/settings/rules' }]);
    expect(l.unknown).toEqual([]);
  });

  it('and when only the POST says so, it is no failure', async () => {
    const h = hub({}, [[/^POST rulesets/, plan]]);
    const done = await make((await look(P, config(), h.run, { rule: true })).changes, h.run, h.terminal);
    expect(done.failed).toBeUndefined();
    expect(done.notes).toContain("no rule was added on main: the repository's GitHub plan does not offer one for private repositories");
    expect(h.asked).toHaveLength(1);
  });
});

describe('factory setup on GitHub: failures', () => {
  const actionsOnly = async (status: number, organisation: boolean) => {
    const h = hub({ organisation }, [[/^PUT actions/, { status, message: 'Conflict with the organization policy' }]]);
    const l = await look(P, config(), h.run, { rule: false });
    return { h, l, done: await make(l.changes, h.run, h.terminal) };
  };

  it.each([409, 403])('names the organisation setting when the organisation forbids the switch (%i)', async (status) => {
    const { done } = await actionsOnly(status, true);
    expect(done.failed!.why).toBe('your organisation does not allow it: an organisation owner must turn on "Allow GitHub Actions to create and approve pull requests" at https://github.com/organizations/o/settings/actions');
  });

  it('gives what GitHub said for a repository of a person', async () => {
    expect((await actionsOnly(403, false)).done.failed!.why).toBe('GitHub said: Conflict with the organization policy (403)');
  });

  it('stops at the first failure and says what was made and what was not; the next run does the rest', async () => {
    let fail = true;
    const h = hub({}, [[/^POST labels/, () => (fail && h.s.labels.size === 1 ? { status: 500, message: 'Server Error\u001b[2J' } : undefined)]]);
    const l = await look(P, config(), h.run, { rule: true });
    const done = await make(l.changes, h.run, h.terminal);
    expect(whats(done.made)).toEqual(whats(l.changes.slice(0, 2)));
    expect(done.failed).toMatchObject({ change: l.changes[2], why: 'GitHub said: Server Error[2J (500)' });
    expect(whats(done.left)).toEqual(whats(l.changes.slice(3)));
    expect(h.asked).toEqual([]);

    fail = false;
    const again = await look(P, config(), h.run, { rule: true });
    expect(whats(again.changes)).toEqual(whats(l.changes.slice(2)));
  });

  it('a secret that is not set stops nothing, and the line to set it is given', async () => {
    const h = hub();
    const l = await look(P, config({ secrets: ['DEPLOY_TOKEN'] }), h.run, { rule: false });
    const done = await make(l.changes, h.run, async (_f, args) => (args[2] === 'ANTHROPIC_API_KEY' ? 2 : 0));
    expect(done.failed).toBeUndefined();
    expect(done.noSecret).toEqual(['ANTHROPIC_API_KEY']);
    expect(done.notes).toEqual([
      'secret ANTHROPIC_API_KEY was not set. Set it with: gh secret set ANTHROPIC_API_KEY --repo o/r',
      'secret DEPLOY_TOKEN is set. GitHub shows only names: if the value was empty or wrong, set it again with: gh secret set DEPLOY_TOKEN --env production --repo o/r',
    ]);
    expect(done.made.map((c) => c.name)).toContain('DEPLOY_TOKEN');
  });

  it('keeps the temporary folder and goes on when Ctrl-C comes while gh asks', async () => {
    const before = process.listeners('SIGINT');
    const temp = tempFolder();
    try {
      const mine = process.listeners('SIGINT').filter((l) => !before.includes(l));
      expect(mine).toHaveLength(1);
      let during: unknown[] = [];
      const h = hub();
      const l = await look(P, config(), h.run, { rule: false });
      await make(l.changes, h.run, async () => {
        during = process.listeners('SIGINT');
        return 0;
      });
      expect(during).not.toContain(mine[0]);
      // Still a listener, so Ctrl-C does not end the program.
      expect(during.length).toBeGreaterThan(before.length);
      expect(process.listeners('SIGINT')).toEqual([...before, ...mine]);
      expect(existsSync(temp.dir)).toBe(true);
    } finally {
      temp.remove();
    }
    expect(process.listeners('SIGINT')).toEqual(before);
  });

  it('runs a program on the terminal and takes a variable out of its environment', async () => {
    process.env['GH_PROMPT_DISABLED'] = '1';
    try {
      expect(await onTerminal(process.execPath, ['-e', 'process.exit(process.env.GH_PROMPT_DISABLED === undefined ? 3 : 4)'], { GH_PROMPT_DISABLED: undefined })).toBe(3);
      expect(await onTerminal('/not/there', [], {})).toBe(1);
    } finally {
      delete process.env['GH_PROMPT_DISABLED'];
    }
  });

  describe('when GitHub does not take the reviewers', () => {
    const refused = { status: 422, message: 'Failed to create the environment protection rule. Please check the billing plan.' };

    it('names a leftover environment with its link, and setup can show a new list with the label', async () => {
      const h = hub({}, [[/^PUT environments/, () => (h.s.environments.set('production', false), refused)]]);
      const l = await look(P, config(), h.run, { rule: false });
      const done = await make(l.changes, h.run, h.terminal);
      expect(done.made).toEqual([]);
      expect(done.failed!.error).toBeInstanceOf(ReviewersRefused);
      expect(done.failed!.why).toBe('GitHub does not take required reviewers for environment production: Failed to create the environment protection rule. Please check the billing plan. (422). It left the environment there without reviewers: https://github.com/o/r/settings/environments');
      const next = await look(P, config({ approval: 'label' }), h.run, { rule: false });
      expect(whats(next.changes)).toContain('label factory:deploy-approved');
      expect(next.changes.map((c) => c.kind)).not.toContain('environment');
    });

    it('says nothing about a leftover when there is none', async () => {
      const h = hub({}, [[/^PUT environments/, refused]]);
      const done = await make((await look(P, config(), h.run, { rule: false })).changes, h.run, h.terminal);
      expect(done.failed!.why).not.toContain('left the environment');
    });
  });
});
