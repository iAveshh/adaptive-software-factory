import { extractCost } from '../evidence/cost.js';
import type { HarnessAdapter, InstallFile } from './types.js';

/** Fixed path convention for the factory CLI inside a client repo (built in a later task). */
export const FACTORY_CLI = 'node .factory/factory.mjs';

const BASE_ALLOWED = [
  'Read', 'Edit', 'Write', 'Glob', 'Grep',
  'Bash(git status *)', 'Bash(git diff *)', 'Bash(git log *)', 'Bash(git show *)',
  'Bash(git add *)', 'Bash(git commit *)', 'Bash(git checkout *)', 'Bash(git switch *)',
  'Bash(git branch *)', 'Bash(git push origin HEAD)',
  'Bash(gh pr create *)', 'Bash(gh pr view *)', 'Bash(gh pr checks *)',
  'Bash(gh pr comment *)', 'Bash(gh pr edit *)',
  `Bash(${FACTORY_CLI} *)`,
];
// UNVERIFIED: --disallowedTools entries denying Edit/Write of .claude/settings.json,
// .claude/** and .factory/** are NOT emitted, because the research file does not
// document the path syntax for Edit/Write permission rules. See Open items.

function validatePrefix(p: string): string {
  if (p.trim() === '' || /[,()*]/.test(p)) throw new Error(`invalid allowedBashPrefixes entry: ${JSON.stringify(p)}`);
  return p;
}

export const claudeCodeAdapter: HarnessAdapter = {
  id: 'claude-code',
  advisor: 'native',
  minVersion: '2.1.300',
  ciSecretName: 'ANTHROPIC_API_KEY',

  headless(prompt, opts) {
    const allowed = [...BASE_ALLOWED, ...(opts.allowedBashPrefixes ?? []).map((p) => `Bash(${validatePrefix(p)} *)`)];
    const args = [
      '-p', prompt,
      '--output-format', 'json',
      '--permission-mode', 'dontAsk',
      '--allowedTools', allowed.join(','),
      '--max-turns', String(opts.maxTurns ?? 60),
      '--max-budget-usd', String(opts.maxBudgetUsd ?? 10),
    ];
    if (opts.model) args.push('--model', opts.model);
    const env: Record<string, string> = {};
    if (!opts.advisorEnabled) env['CLAUDE_CODE_DISABLE_ADVISOR_TOOL'] = '1';
    return { command: 'claude', args, env };
  },

  parseRun(stdout) {
    let json: unknown;
    try {
      json = JSON.parse(stdout);
    } catch {
      return { costUsd: null, raw: stdout, isError: true };
    }
    const isError = typeof json === 'object' && json !== null && (json as Record<string, unknown>)['is_error'] === true;
    return { costUsd: extractCost(json), raw: stdout, isError };
  },

  installFiles(core, config) {
    const settings: Record<string, unknown> = {
      hooks: {
        // Hook `timeout` units are undocumented in the research file (UNVERIFIED), so it is omitted.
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
