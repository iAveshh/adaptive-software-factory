import { extractCost } from '../evidence/cost.js';
import type { HarnessAdapter, InstallFile } from './types.js';

/** Fixed path convention for the factory CLI inside a client repo (built in a later task). */
export const FACTORY_CLI = 'node .factory/factory.mjs';

const BASE_ALLOWED = [
  'Read', 'Edit', 'Write', 'Glob', 'Grep',
  'Bash(git *)', 'Bash(gh *)', `Bash(${FACTORY_CLI} *)`,
];

export const claudeCodeAdapter: HarnessAdapter = {
  id: 'claude-code',
  advisor: 'native',
  minVersion: '2.1.300',
  ciSecretName: 'ANTHROPIC_API_KEY',

  headless(prompt, opts) {
    const allowed = [...BASE_ALLOWED, ...(opts.allowedBashPrefixes ?? []).map((p) => `Bash(${p} *)`)];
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
        Stop: [{ hooks: [{ type: 'command', command: `${FACTORY_CLI} checkpoint check --before done` }] }],
        PreToolUse: [
          { matcher: 'Bash', hooks: [{ type: 'command', command: `${FACTORY_CLI} checkpoint check --before deploy` }] },
        ],
      },
    };
    if (config.advisor.enabled && config.advisor.model) settings['advisorModel'] = config.advisor.model;
    const files: InstallFile[] = [
      ...core.skills.map((s) => ({ path: `.claude/skills/${s.name}/SKILL.md`, content: s.content })),
      ...core.agents.map((a) => ({ path: `.claude/agents/${a.name}.md`, content: a.content })),
      { path: '.claude/settings.json', content: JSON.stringify(settings, null, 2) + '\n' },
      { path: 'CLAUDE.md', content: '@AGENTS.md\n' },
      { path: 'AGENTS.md', content: core.agentsMd },
    ];
    return files;
  },
};
