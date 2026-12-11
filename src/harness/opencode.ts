import { EXACT_SEMVER, type AgentEntry } from '../config/schema.js';
import { stackCommandPrefixes } from '../ci/prefixes.js';
import { AGENT_CLI_SUBCOMMANDS, FACTORY_CLI, oneSecret } from './claude-code.js';
import { parseJsonLines } from './jsonl.js';
import type { HarnessAdapter, InstallFile } from './types.js';

/**
 * OpenCode adapter. Source: docs/harness-research/opencode.md (official docs, retrieved 2026-12-11; the docs describe V2).
 * OpenCode takes its limits from a config file, not flags, so `opencodeConfig` renders a deny-everything-first
 * `opencode.json`. It is installed in the repo as a protected file and, in CI, also written to /etc/opencode.
 * UNVERIFIED(oc-v2-schema): the rule and key names (`permissions`, `shell`, `subagent`, `policies`, `update`, `snapshots`) are V2's as documented.
 */

/** Allow rules for the shell action. A pattern ending in ` *` also matches the bare command (documented). */
const BASE_SHELL = [
  'git status *', 'git diff *', 'git log *', 'git show *', 'git add *', 'git commit *', 'git checkout *', 'git switch *',
  'git branch *', 'git push origin HEAD',
  'gh pr create *', 'gh pr view *', 'gh pr checks *', 'gh pr comment *', 'gh pr edit *',
  ...AGENT_CLI_SUBCOMMANDS.map((s) => `${FACTORY_CLI} ${s} *`),
];

/** Tools allowed without a path scope; the edit and shell denies below narrow them. */
const ALLOWED_ACTIONS = ['read', 'glob', 'grep', 'skill', 'subagent', 'edit'];

/** Shell denies: the union of the Claude Code and Copilot deny lists. Last match wins, so these come last. */
const SHELL_DENIED = [
  'git push --force *', 'git push -f *', 'git reset *', 'git config *',
  'gh pr merge *', 'gh api *', 'gh secret *', 'gh pr review *',
  'git worktree *', 'git fetch *', 'git pull *', 'git merge *',
  'git rebase *', 'git stash *', 'git restore *', 'git clean *',
  // `*` matches zero or more characters including `/` (documented), so a mid-pattern wildcard is allowed.
  'git show *--output*', 'git diff *--output*', 'git log *--output*',
  'git branch -D *', 'git branch -d *', 'git branch -m *', 'git branch --delete *',
  'git commit --amend *', 'git checkout -- *', 'git push --delete *',
  'git switch -c *', 'git checkout -b *', 'git switch --create *',
];

const EDIT_DENIED = [
  '.git/**', '.factory/**', '.claude/**', '.opencode/**', 'opencode.json', 'opencode.jsonc',
  '.github/workflows/**', 'factory.yaml', 'CODEOWNERS', '.github/CODEOWNERS',
  '.npmrc', '.gitattributes', '.gitmodules',
  '~/.gitconfig', '~/.config/git/**', '~/.config/gh/**', '~/.npmrc', '~/.config/npm/**',
  '~/.bashrc', '~/.profile', '~/.bash_profile', '~/.zshrc',
];

const READ_DENIED = ['~/.ssh/**', '~/.config/gh/**', '/proc/**'];
const TOOLS_DENIED = ['webfetch', 'websearch', 'question'];

type Rule = { action: string; resource: string; effect: 'allow' | 'deny' };

function validatePrefix(p: string): string {
  if (p.trim() === '' || /[,()*]/.test(p)) throw new Error(`invalid allowedShellPrefixes entry: ${JSON.stringify(p)}`);
  return p;
}

function required(entry: AgentEntry, key: 'model' | 'baseUrl' | 'secret'): string {
  const v = entry[key];
  if (!v) throw new Error(`${key} is required for ${entry.auth}`);
  return v;
}

/**
 * The permissions, in a fixed order: deny-all, allows, the extra shell prefixes, then every deny, so that the
 * last-match-wins rule makes the denies final.
 * UNVERIFIED(oc-base-rule): the docs give every agent a built-in `{*,*,allow}` base and also say no match means `ask`;
 * our rules come after the base and rely on last-match-wins, so the leading deny-all must take effect.
 */
function permissions(shellPrefixes: string[]): Rule[] {
  const rules: Rule[] = [{ action: '*', resource: '*', effect: 'deny' }];
  for (const a of ALLOWED_ACTIONS) rules.push({ action: a, resource: '*', effect: 'allow' });
  for (const s of BASE_SHELL) rules.push({ action: 'shell', resource: s, effect: 'allow' });
  for (const p of shellPrefixes) rules.push({ action: 'shell', resource: `${validatePrefix(p)} *`, effect: 'allow' });
  for (const s of SHELL_DENIED) rules.push({ action: 'shell', resource: s, effect: 'deny' });
  // UNVERIFIED(oc-edit-path-form): the docs say only that the edit resource is "the normalised path"; if that is absolute,
  // the relative patterns never match, so every project-relative deny also exists with a `**/` prefix. `~/` ones stay as is.
  for (const e of EDIT_DENIED) {
    rules.push({ action: 'edit', resource: e, effect: 'deny' });
    if (!e.startsWith('~')) rules.push({ action: 'edit', resource: `**/${e}`, effect: 'deny' });
  }
  for (const r of READ_DENIED) rules.push({ action: 'read', resource: r, effect: 'deny' });
  for (const t of TOOLS_DENIED) rules.push({ action: t, resource: '*', effect: 'deny' });
  return rules;
}

/**
 * Policies ("binary, never prompt, only tighten") repeat every shell, edit, read, webfetch and websearch deny: they are the
 * only layer documented as one a repository cannot re-enable (agent files in the repo can carry their own permissions).
 * UNVERIFIED(oc-policy-syntax): the `tool.use` action with `shell:<pattern>` and `edit:<path>` resources is documented
 * only by one example (`shell:git push *`); the edit form and path normalisation are inferred.
 */
function policies(rules: Rule[]): Rule[] {
  return rules
    .filter((r) => r.effect === 'deny' && ['shell', 'edit', 'read', 'webfetch', 'websearch'].includes(r.action))
    .map((r) => ({ action: 'tool.use', resource: `${r.action}:${r.resource}`, effect: 'deny' }));
}

export function opencodeConfig(entry: AgentEntry, shellPrefixes: string[]): Record<string, unknown> {
  const model = required(entry, 'model');
  const perms = permissions(shellPrefixes);
  // UNVERIFIED(oc-update-scope): `update: "disable"` is documented as read from the global config only ("Project-level
  // values are ignored"), so the user-level file `ciSetup` writes is the documented place and this key (copied to the
  // project and /etc configs) is belt and braces: where it is ignored an update check may still run.
  const cfg: Record<string, unknown> = { update: 'disable', snapshots: false };
  if (entry.auth === 'openai-compatible') {
    const secret = required(entry, 'secret');
    // UNVERIFIED(oc-compat-provider): the custom provider shape follows the docs' OpenAI-compatible and Ollama examples;
    // the provider id `endpoint` and `settings.apiKey` together with `env` are our combination of them.
    cfg['model'] = `endpoint/${model}`;
    cfg['providers'] = {
      endpoint: {
        package: '@opencode/ai/providers/openai-compatible',
        settings: { baseURL: required(entry, 'baseUrl'), apiKey: `{env:${secret}}` },
        env: [secret],
        models: { [model]: { name: model } },
      },
    };
  } else {
    cfg['model'] = model;
  }
  cfg['permissions'] = perms;
  cfg['policies'] = policies(perms);
  // Key order for readability: model first.
  const { model: m, ...rest } = cfg;
  return { model: m, ...rest };
}

export function renderOpencodeConfig(entry: AgentEntry, shellPrefixes: string[]): string {
  return JSON.stringify(opencodeConfig(entry, shellPrefixes), null, 2) + '\n';
}

/** The core agent as an OpenCode subagent: keep `description`, add `mode: subagent`, drop `name`. */
function asSubagent(name: string, content: string): string {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(content);
  const body = m ? content.slice(m[0].length) : content;
  const kept = (m ? m[1]!.split(/\r?\n/) : []).filter((l) => !/^name:/.test(l));
  if (!kept.some((l) => /^description:/.test(l))) {
    const first = body.split('\n').map((l) => l.replace(/^#+\s*/, '').trim()).find((l) => l !== '');
    kept.unshift(`description: ${JSON.stringify(first ?? name)}`);
  }
  if (!kept.some((l) => /^mode:/.test(l))) kept.push('mode: subagent');
  return `---\n${kept.join('\n')}\n---\n${body}`;
}

function firstAgent(config: { agents?: AgentEntry[] }): AgentEntry {
  const a = config.agents?.[0];
  if (!a || a.harness !== 'opencode') throw new Error('the opencode adapter needs agents[0] with harness opencode');
  return a;
}

export const opencodeAdapter: HarnessAdapter = {
  id: 'opencode',
  advisor: 'fallback',
  minVersion: null,
  costReporting: false,

  /**
   * UNVERIFIED(oc-npm-pkg): `@opencode/cli` is the docs' package name; the `@<version>` pin syntax is plain npm.
   * UNVERIFIED(oc-service): `opencode service set disabled true` is documented to make private servers the default,
   * which we rely on to keep the run's server inside the session; that `run` then starts none that outlives it is unseen.
   * UNVERIFIED(oc-managed-dir): `/etc/opencode` (needing `sudo` on the runner) is documented as the highest-precedence
   * config, but whether the `permissions` array there is merged with or replaces the project's is not documented.
   * UNVERIFIED(oc-merge): if arrays are replaced, the /etc file's rules alone apply in CI (they are the same rules as
   * the repo file, so the posture holds); if they are merged, the project file's rules are appended after them.
   */
  ciSetup(config, ctx) {
    const entry = firstAgent(config);
    const v = entry.version;
    if (v === undefined || !EXACT_SEMVER.test(v)) throw new Error('version must be an exact semver version for the opencode harness');
    const body = renderOpencodeConfig(entry, ctx.shellPrefixes).replace(/\n$/, '').split('\n');
    return [
      `npm install -g @opencode/cli@${v}`,
      'opencode --version',
      'opencode service set disabled true',
      'mkdir -p "$HOME/.config/opencode"',
      "cat > \"$HOME/.config/opencode/opencode.json\" <<'FACTORY_OPENCODE_USER_EOF'",
      '{"update":"disable"}',
      'FACTORY_OPENCODE_USER_EOF',
      'sudo mkdir -p /etc/opencode',
      "sudo tee /etc/opencode/opencode.json >/dev/null <<'FACTORY_OPENCODE_EOF'",
      ...body,
      'FACTORY_OPENCODE_EOF',
    ];
  },

  /**
   * UNVERIFIED(oc-provider-env): `ANTHROPIC_API_KEY` and `OPENROUTER_API_KEY` are read without a `providers` block;
   * the docs name them only in examples.
   */
  ciAuth(entry) {
    switch (entry.auth) {
      case 'anthropic-key':
        return oneSecret('ANTHROPIC_API_KEY', 'ANTHROPIC_API_KEY', false);
      case 'openrouter-key':
        return oneSecret('OPENROUTER_API_KEY', 'OPENROUTER_API_KEY', false);
      case 'openai-compatible': {
        const s = required(entry, 'secret');
        return oneSecret(s, s, false);
      }
      default:
        // UNVERIFIED(oc-credential-vars): `opencode-key` and `copilot-licence` are refused because the docs name no
        // environment variable that carries an OpenCode account key or a Copilot licence into `opencode run`.
        throw new Error(`auth ${entry.auth} is not supported for harness opencode`);
    }
  },

  /**
   * UNVERIFIED(oc-run-flags): the docs show only `opencode run "<prompt>"`; `--format json` is not documented. The
   * permissions live in the config file, not flags; the model too. No credential is placed in args or env here: the
   * workflow supplies it from `ciAuth`.
   */
  headless(prompt, opts) {
    for (const p of opts.allowedShellPrefixes ?? []) validatePrefix(p);
    return { command: 'opencode', args: ['run', '--format', 'json', prompt], env: {} };
  },

  /**
   * UNVERIFIED(oc-output-schema): the output schema of `run --format json` is undocumented, so this is defensive: an
   * error when no line parses as a JSON object or any object looks like an error. No cost is documented.
   */
  parseRun(stdout) {
    const { objects, hasError } = parseJsonLines(stdout);
    return { costUsd: null, raw: stdout, isError: objects.length === 0 || hasError };
  },

  installFiles(core, config) {
    const files: InstallFile[] = [
      ...core.skills.map((s) => ({ path: `.opencode/skills/${s.name}/SKILL.md`, content: s.content })),
      ...core.agents.map((a) => ({ path: `.opencode/agents/${a.name}.md`, content: asSubagent(a.name, a.content) })),
      { path: 'AGENTS.md', content: core.agentsMd },
      { path: 'opencode.json', content: renderOpencodeConfig(firstAgent(config), stackCommandPrefixes(config)) },
    ];
    return files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  },
};
