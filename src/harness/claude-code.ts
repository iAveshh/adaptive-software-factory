import { extractCost } from '../evidence/cost.js';
import type { CiAuth, HarnessAdapter, HeadlessOpts, InstallFile } from './types.js';

/** Fixed path convention for the factory CLI inside a client repo (built in a later task). */
export const FACTORY_CLI = 'node .factory/factory.mjs';

/**
 * The ONLY factory CLI subcommands the agent may call (A5). Everything else (deploy, install, cost record, run-tests,
 * evidence init/raise-tier, facts, next-stage, classify, third-party, hook, validate-config) is trusted workflow code.
 */
export const AGENT_CLI_SUBCOMMANDS = ['evidence write', 'evidence verify', 'checkpoint record', 'checkpoint check'] as const;

/**
 * UNVERIFIED(cc-npm-pkg): the npm package name `@anthropic-ai/claude-code` and this version are NOT confirmed from official
 * docs in this repo; 2.1.319 is only the version observed locally on 2026-12-09 (see docs/harness-research/claude-code.md).
 * Confirm before relying on the install line.
 */
export const CLAUDE_CODE_VERSION = '2.1.319';
const MIN_VERSION = '2.1.300';

/**
 * Shell line failing the job when `claude --version` is below the minimum. A small inline numeric compare in
 * `node -e` (the bundled CLI is not available at install time); fails closed on unparseable output.
 */
export function versionCheckLine(min: string): string {
  const js =
    'const p=s=>/(\\d+)\\.(\\d+)\\.(\\d+)/.exec(s).slice(1).map(Number);' +
    'const a=p(process.argv[1]),b=p(process.argv[2]);' +
    'for(let i=0;i<3;i++){if(a[i]!==b[i])process.exit(a[i]>b[i]?0:1)}';
  return `node -e '${js}' "$(claude --version)" "${min}" || { echo "::error::claude version is below the minimum ${min}"; exit 1; }`;
}

/** The workflow expression for a repository secret. */
export const secretRef = (name: string): string => `\${{ secrets.${name} }}`;

/** A sign-in that is one secret under one env name. */
export const oneSecret = (envName: string, secretName: string, advisor: boolean, extra: Record<string, string> = {}): CiAuth => ({
  env: { ...extra, [envName]: secretRef(secretName) }, secretName, permissions: {}, advisor,
});

const PUSH_ALLOW = 'Bash(git push origin HEAD)';
const BASE_ALLOWED = [
  'Read', 'Edit', 'Write', 'Glob', 'Grep',
  'Bash(git status *)', 'Bash(git diff *)', 'Bash(git log *)', 'Bash(git show *)',
  'Bash(git add *)', 'Bash(git commit *)', 'Bash(git checkout *)', 'Bash(git switch *)',
  'Bash(git branch *)', 'Bash(git push origin HEAD)',
  'Bash(gh pr create *)', 'Bash(gh pr view *)', 'Bash(gh pr checks *)',
  'Bash(gh pr comment *)', 'Bash(gh pr edit *)',
  ...AGENT_CLI_SUBCOMMANDS.map((s) => `Bash(${FACTORY_CLI} ${s} *)`),
];
/**
 * Deny rules, VERIFIED syntax (https://code.claude.com/docs/en/permissions.md and cli-reference.md, retrieved
 * 2026-12-09): gitignore-style paths; an `Edit(...)` deny applies to all built-in file-editing tools (Write,
 * NotebookEdit); deny is evaluated before allow; `./path` is relative to the cwd, `~/` the home dir, `//abs` absolute.
 * UNVERIFIED(cc-disallowed-sep, cc-proc-deny): the separator for --disallowedTools (the docs show space-separated quoted rules; we emit ONE
 * comma-joined element, consistent with --allowedTools), and whether `Read(//proc/**)` blocks /proc/self/environ.
 * Bash writes (redirections, tee, sed) are only partly covered by Edit rules, so the workflow's protected-path guard
 * remains the backstop.
 */
const DENIED = [
  'Edit(.git/**)', 'Edit(./.claude/**)', 'Edit(./.factory/**)', 'Edit(./.github/workflows/**)',
  'Edit(./factory.yaml)', 'Edit(./CODEOWNERS)', 'Edit(./.github/CODEOWNERS)',
  'Edit(./.npmrc)', 'Edit(./.gitattributes)', 'Edit(./.gitmodules)',
  'Edit(~/.gitconfig)', 'Edit(~/.config/git/**)', 'Edit(~/.npmrc)',
  'Edit(~/.config/gh/**)', 'Edit(~/.config/npm/**)', 'Edit(~/.bashrc)', 'Edit(~/.profile)', 'Edit(~/.bash_profile)', 'Edit(~/.zshrc)',
  'Read(~/.ssh/**)', 'Read(~/.config/gh/**)', 'Read(//proc/**)',
  // `git show/diff/log --output=<path>` writes arbitrary files past the Edit rules. A mid-pattern `*` in a Bash rule
  // is documented; that this blocks the flag is UNVERIFIED(cc-output-deny). The workflow guard is the backstop.
  'Bash(git show *--output*)', 'Bash(git diff *--output*)', 'Bash(git log *--output*)',
  // Parity with the Copilot deny list: history rewriting, branch deletion/renaming and branch creation. Deny is
  // evaluated before allow, so these do not conflict with the `Bash(git branch *)`, `git commit *`, `git checkout *`
  // and `git switch *` allow entries. Whether `Bash(git x -y *)` also matches the bare command is UNVERIFIED(cc-bare-match).
  'Bash(git branch -D *)', 'Bash(git branch -d *)', 'Bash(git branch -m *)', 'Bash(git branch --delete *)',
  'Bash(git commit --amend *)', 'Bash(git checkout -- *)', 'Bash(git push --delete *)',
  'Bash(git switch -c *)', 'Bash(git checkout -b *)', 'Bash(git switch --create *)',
  // Shared dangerous commands every adapter denies explicitly (test/conformance.test.ts), even though `dontAsk` mode
  // already refuses anything not allowed: defence against a broader allow rule added through allowedBashPrefixes.
  'Bash(git push --force *)', 'Bash(git reset *)', 'Bash(git config *)', 'Bash(gh pr merge *)',
  'Bash(gh api *)', 'Bash(gh secret *)', 'Bash(git worktree *)',
  // Waiting tools need no permission, so `dontAsk` lets them through, and -p then waits for what they scheduled: a
  // plan agent once re-checked its PR until the run was killed. `Agent` stays: the reviewer is a subagent.
  'ScheduleWakeup', 'CronCreate', 'CronDelete', 'CronList', 'Monitor',
];

/** The reviewer's HTTP host: `localhost` or `127.0.0.1`, with an optional port, and nothing else (it goes into rules). */
export function reviewerHost(host: string): string {
  if (!/^(localhost|127\.0\.0\.1)(:[0-9]{1,5})?$/.test(host)) throw new Error(`invalid reviewer host ${JSON.stringify(host)}: localhost or 127.0.0.1, with an optional port`);
  return host;
}

/** The only paths the reviewer writes (its output); screenshots are written by the browser command, not a tool. */
export const REVIEW_DIR = 'factory-work/review';

/**
 * The AI reviewer's allowance (stage ai-review): read tools, `git diff` and `git show`, writes in REVIEW_DIR only,
 * curl to the ready host and the headless browser commands. `dontAsk` refuses everything else; the deny list repeats
 * the dangerous parts in case of a broader rule. The builder's lists above are not used.
 * UNVERIFIED(cc-reviewer-match): `Bash(curl http://<host>*)` is a prefix rule, so its `*` also admits further arguments;
 * the mid-pattern denies below refuse the documented ways off the host (userinfo, a second URL) and writing a file.
 * Whether those mid-pattern rules match as intended is unverified. The browser commands take any URL (not host-limited).
 */
function reviewerRules(r: NonNullable<HeadlessOpts['reviewer']>): { allowed: string[]; denied: string[] } {
  const host = r.host === undefined ? undefined : reviewerHost(r.host);
  const allowed = [
    'Read', 'Glob', 'Grep', 'Bash(git diff*)', 'Bash(git show*)',
    `Edit(./${REVIEW_DIR}/**)`, `Write(./${REVIEW_DIR}/**)`,
    ...(host === undefined ? [] : [`Bash(curl http://${host}*)`]),
    ...(r.browser ? ['Bash(npx --no-install playwright screenshot*)', 'Bash(npx --no-install playwright pdf*)'] : []),
  ];
  const curl = host === undefined
    ? ['Bash(curl *)']
    : ['Bash(curl *@*)', 'Bash(curl *://*://*)', 'Bash(curl * -o*)', 'Bash(curl * -O*)', 'Bash(curl * --output*)',
        'Bash(curl * --remote-name*)', 'Bash(curl * -K*)', 'Bash(curl * --config*)', 'Bash(curl * -T*)',
        'Bash(curl * --upload-file*)', 'Bash(curl * -x*)', 'Bash(curl * --proxy*)', 'Bash(curl * --next*)'];
  const denied = [
    ...DENIED,
    'Bash(git push*)', 'Bash(gh *)', 'Bash(git add *)', 'Bash(git commit *)', 'Bash(git checkout *)', 'Bash(git switch *)',
    'Bash(git fetch *)', 'Bash(git pull *)', 'Bash(git clone *)', 'Bash(git ls-remote *)', 'Bash(git remote *)',
    'WebFetch', 'WebSearch', 'Bash(wget *)', 'Bash(nc *)', 'Bash(ncat *)', 'Bash(ssh *)', 'Bash(scp *)', 'Bash(rsync *)',
    'Bash(node *)', 'Bash(python *)', 'Bash(python3 *)', 'Bash(npm *)', ...(r.browser ? [] : ['Bash(npx *)']),
    ...curl,
  ];
  return { allowed, denied };
}

function validatePrefix(p: string): string {
  if (p.trim() === '' || /[,()*]/.test(p)) throw new Error(`invalid allowedBashPrefixes entry: ${JSON.stringify(p)}`);
  return p;
}

export const claudeCodeAdapter: HarnessAdapter = {
  id: 'claude-code',
  advisor: 'native',
  minVersion: MIN_VERSION,
  costReporting: true,
  ciSetup: [`npm install -g @anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}`, versionCheckLine(MIN_VERSION)],

  ciAuth(entry) {
    switch (entry.auth) {
      case 'anthropic-key':
        return oneSecret('ANTHROPIC_API_KEY', 'ANTHROPIC_API_KEY', true);
      case 'claude-licence':
        // A `claude setup-token` token in CLAUDE_CODE_OAUTH_TOKEN signs `claude -p` in on a runner (seen 2026-12-13, phase1-results.md 0.xviii).
        return oneSecret('CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', true);
      case 'openrouter-key':
        // UNVERIFIED(cc-openrouter): OpenRouter serves Claude Code through these variables; ANTHROPIC_API_KEY is set
        // empty so that no other key takes precedence. The advisor is not assumed to work through it.
        return oneSecret('ANTHROPIC_AUTH_TOKEN', 'OPENROUTER_API_KEY', false, {
          ANTHROPIC_BASE_URL: 'https://openrouter.ai/api', ANTHROPIC_API_KEY: '',
        });
      default:
        throw new Error(`auth ${entry.auth} is not supported for harness claude-code`);
    }
  },

  headless(prompt, opts) {
    // A local run: no push (the factory pushes) and no gh at all. gh would act with the member's own login, which can
    // add approval labels; the ticket is in factory-work/ticket.md and the factory reads GitHub itself.
    let allowed: string[];
    let denied: string[];
    if (opts.reviewer) {
      ({ allowed, denied } = reviewerRules(opts.reviewer));
    } else {
      const base = opts.local ? BASE_ALLOWED.filter((r) => r !== PUSH_ALLOW && !r.startsWith('Bash(gh ')) : BASE_ALLOWED;
      denied = opts.local ? [...DENIED, 'Bash(git push*)', 'Bash(gh *)'] : DENIED;
      allowed = [...base, ...(opts.allowedBashPrefixes ?? []).map((p) => `Bash(${validatePrefix(p)} *)`)];
    }
    const args = [
      '-p', prompt,
      '--output-format', opts.local ? 'stream-json' : 'json',
      ...(opts.local ? ['--verbose'] : []),
      '--permission-mode', 'dontAsk',
      '--allowedTools', allowed.join(','),
      '--disallowedTools', denied.join(','),
      '--max-turns', String(opts.maxTurns ?? 60),
      '--max-budget-usd', String(opts.maxBudgetUsd ?? 10),
    ];
    if (opts.model) args.push('--model', opts.model);
    // A local run loads only the repository's (protected) project settings, not the member's user or local settings
    // (their allow rules and hooks), and no MCP server (none is given). Both flags are in `claude --help` of 2.1.319.
    if (opts.local) args.push('--setting-sources', 'project', '--strict-mcp-config');
    // The documented switches for the same: no /loop or cron, no background tasks.
    const env: Record<string, string> = { CLAUDE_CODE_DISABLE_CRON: '1', CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1' };
    if (!opts.advisorEnabled) env['CLAUDE_CODE_DISABLE_ADVISOR_TOOL'] = '1';
    return { command: 'claude', args, env };
  },

  streamLine(line) {
    let v: unknown;
    try {
      v = JSON.parse(line);
    } catch {
      return null;
    }
    if (typeof v !== 'object' || v === null || (v as Record<string, unknown>)['type'] !== 'assistant') return null;
    const content = ((v as { message?: { content?: unknown } }).message ?? {}).content;
    if (!Array.isArray(content)) return null;
    const texts = content.flatMap((c: unknown) => {
      const t = c as { type?: unknown; text?: unknown };
      return t?.type === 'text' && typeof t.text === 'string' && t.text !== '' ? [t.text] : [];
    });
    return texts.length > 0 ? texts.join('\n') : null;
  },

  parseRun(stdout) {
    let json: unknown;
    try {
      json = JSON.parse(stdout);
    } catch {
      // A local run streams one JSON object per line; the last `result` line is the run's outcome.
      json = lastResultLine(stdout);
      if (json === undefined) return { costUsd: null, raw: stdout, isError: true };
    }
    const isError = typeof json === 'object' && json !== null && (json as Record<string, unknown>)['is_error'] === true;
    return { costUsd: extractCost(json), raw: stdout, isError };
  },

  runFailure(stdout) {
    let json: unknown;
    try {
      json = JSON.parse(stdout);
    } catch {
      json = lastResultLine(stdout);
    }
    if (typeof json !== 'object' || json === null) return null;
    const o = json as Record<string, unknown>;
    const parts = [o['subtype'], o['result']].filter((x): x is string => typeof x === 'string' && x.trim() !== '');
    return parts.length > 0 ? parts.join(': ') : null;
  },

  installFiles(core, config) {
    const settings: Record<string, unknown> = {
      hooks: {
        // Hook `timeout` units are undocumented in the research file (UNVERIFIED(cc-hook-timeout)), so it is omitted.
        Stop: [{ hooks: [{ type: 'command', command: `${FACTORY_CLI} hook stop` }] }],
        PreToolUse: [
          {
            matcher: 'Bash',
            hooks: [{ type: 'command', if: `Bash(${FACTORY_CLI} deploy *)`, command: `${FACTORY_CLI} hook pre-deploy` }],
          },
        ],
      },
    };
    if (config.advisor.enabled && config.advisor.model) settings['advisorModel'] = config.advisor.model;
    // Merging with a client's existing .claude/settings.json and CLAUDE.md is the installer's job (Task 15).
    return [
      ...core.skills.map((s) => ({ path: `.claude/skills/${s.name}/SKILL.md`, content: s.content })),
      ...core.agents.map((a) => ({ path: `.claude/agents/${a.name}.md`, content: a.content })),
      { path: '.claude/settings.json', content: JSON.stringify(settings, null, 2) + '\n' },
      { path: 'CLAUDE.md', content: '@AGENTS.md\n' },
      { path: 'AGENTS.md', content: core.agentsMd },
    ] satisfies InstallFile[];
  },
};

/** The last stdout line that is a JSON object of `type` `result`, or undefined. */
function lastResultLine(stdout: string): unknown {
  const lines = stdout.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const v: unknown = JSON.parse(lines[i]!);
      if (typeof v === 'object' && v !== null && (v as Record<string, unknown>)['type'] === 'result') return v;
    } catch {
      /* not a JSON line */
    }
  }
  return undefined;
}
