import { EXACT_SEMVER, type AgentEntry, type FactoryConfig } from '../config/schema.js';
import { stackCommandPrefixes } from '../ci/prefixes.js';
import { AGENT_CLI_SUBCOMMANDS, FACTORY_CLI, oneSecret } from './claude-code.js';
import { parseJsonLines } from './jsonl.js';
import type { HarnessAdapter, InstallFile } from './types.js';

/**
 * OpenCode adapter. Sources: docs/harness-research/opencode.md (official docs, retrieved 2026-12-11; they describe V2) and
 * a probe of OpenCode 2.5.1 with a local mock model (acceptance/phase1c-results.md, step 0).
 * OpenCode takes its limits from a config file, not flags, so `opencodeConfig` renders a deny-everything-first
 * `opencode.json`. It is installed in the repo as a protected file and, in CI, also written to /etc/opencode.
 * 2.5.1 loads every key it renders (`permissions`, `policies`, `update`, `snapshots`, `share`, `providers`) without a
 * warning. It is not strict: an unknown key, or an unknown action in a rule, is silently ignored, and a malformed effect
 * or enum value is dropped with a WARN only in `--print-logs`, so a typo in the leading deny-all would remove the posture
 * without failing the run. The unit tests pin the exact rules for that reason.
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

/** OpenCode 2.5.1 also loads `AGENTS.md`, `CLAUDE.md` and skills from `.agents/skills`, so those are denied as well. */
const EDIT_DENIED = [
  '.git/**', '.factory/**', '.claude/**', '.opencode/**', 'opencode.json', 'opencode.jsonc',
  '.github/workflows/**', 'factory.yaml', 'CODEOWNERS', '.github/CODEOWNERS',
  '.npmrc', '.gitattributes', '.gitmodules', 'AGENTS.md', 'CLAUDE.md', '.agents/**',
  '~/.gitconfig', '~/.config/git/**', '~/.config/gh/**', '~/.npmrc', '~/.config/npm/**',
  '~/.bashrc', '~/.profile', '~/.bash_profile', '~/.zshrc',
];

const READ_DENIED = ['~/.ssh/**', '~/.config/gh/**', '/proc/**'];
const TOOLS_DENIED = ['webfetch', 'websearch', 'question'];

type Rule = { action: string; resource: string; effect: 'allow' | 'deny' };

/**
 * Commands of the core skills that carry free text (a commit message, PR text, a checkpoint summary), which may hold a `>`.
 * Each is also an allow in BASE_SHELL.
 */
const QUOTED_TEXT_COMMANDS = ['git commit', 'gh pr create', 'gh pr comment', 'gh pr edit', `${FACTORY_CLI} checkpoint record`];

/**
 * Shell redirection. OpenCode 2.5.1 matches each command of a shell line by its raw text, quotes and redirections
 * included, against patterns where only `*` and `?` are special. So an allow such as `git status *` also allowed
 * `git status > factory.yaml`, which wrote past every edit deny (probe report, row 0.2). Every file-writing redirection
 * holds a `>` (`>`, `>>`, `2>`, `&>`, `>|`, `<>`, `>(`), so `*>*` refuses them all. No glob can tell a quoted `>` from
 * a real one in general, so a `>` inside quoted text is re-allowed only in one shape that bash cannot read as a
 * redirection: an allowed text command whose LAST argument is a quoted string running to the end of the line, preceded
 * by a space, with exactly two of that quote character in the command, and none of `'`, `"`, `#`, `(`, `{` or a backtick
 * before it (they could hide the opening quote). Inside that string a `>` is text; a command substitution in it is checked as its own command.
 * Anything else holding a `>` is refused: the agent rewords, or writes the text to a file and passes `--body-file`/`-F`.
 */
function redirectRules(): Rule[] {
  const rules: Rule[] = [{ action: 'shell', resource: '*>*', effect: 'deny' }];
  const deny = (resource: string): Rule => ({ action: 'shell', resource, effect: 'deny' });
  for (const p of QUOTED_TEXT_COMMANDS) {
    for (const [q, other] of [['"', "'"], ["'", '"']] as const) {
      rules.push({ action: 'shell', resource: `${p} * ${q}*${q}`, effect: 'allow' });
      rules.push(
        deny(`${p} *>*${q}*${q}`), // a > before the quoted string (or before any later pair of quotes)
        deny(`${p} *${q}*>*${q}*${q}`), // a third quote character: the string is not one quoted string
        deny(`${p} *${q}*${q}*>*${q}`),
        deny(`${p} * ${q}*>*\\${q}`), // the closing quote escaped (the matcher reads \ as /, so this also covers /")
      );
      for (const c of [other, '#', '(', '`', '{']) rules.push(deny(`${p} *${c}* ${q}*>*${q}`));
    }
  }
  return rules;
}

/**
 * The inline config of a local run: every `git push` form and every gh command denied (a bare command too: a trailing
 * ` *` also matches it). gh would act with the member's own login, which can add approval labels.
 */
export const LOCAL_DENY = {
  permissions: [{ action: 'shell', resource: 'git push *', effect: 'deny' }, { action: 'shell', resource: 'gh *', effect: 'deny' }],
  policies: [{ action: 'tool.use', resource: 'shell:git push *', effect: 'deny' }, { action: 'tool.use', resource: 'shell:gh *', effect: 'deny' }],
};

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
 * The permissions, in a fixed order: deny-all, allows, the extra shell prefixes, the redirect block, then every deny, so
 * that the last-match-wins rule makes the denies final. Verified on 2.5.1 with a local mock model: the built-in
 * `{*,*,allow}` base comes before the config rules, so the leading deny-all takes effect, and an unlisted command is
 * refused at once (no `ask` prompt, no hang). Compound commands, pipes, `$( )` and newlines are split into commands that
 * must each be allowed.
 * These permissions bind only while no later config file or agent file re-allows: OpenCode merges the `permissions` of
 * every config file (global before project, with /etc first) and appends an agent file's own permissions after them, so a
 * repository's `opencode.json` or `.opencode/agents/*.md` could undo them. The workflow's protected-path guard (it refuses
 * to run when those files differ from the default branch and rewinds an agent's change to them) is the control for that;
 * the policies below are the only layer a repository cannot loosen.
 */
function permissions(shellPrefixes: string[]): Rule[] {
  const rules: Rule[] = [{ action: '*', resource: '*', effect: 'deny' }];
  for (const a of ALLOWED_ACTIONS) rules.push({ action: a, resource: '*', effect: 'allow' });
  for (const s of BASE_SHELL) rules.push({ action: 'shell', resource: s, effect: 'allow' });
  for (const p of shellPrefixes) rules.push({ action: 'shell', resource: `${validatePrefix(p)} *`, effect: 'allow' });
  rules.push(...redirectRules());
  for (const s of SHELL_DENIED) rules.push({ action: 'shell', resource: s, effect: 'deny' });
  // The edit resource is the worktree-relative path even when the tool is given an absolute one (2.5.1): the relative
  // patterns guard the root, and `**/X` (which does not match a top-level X) guards nested copies. `~/` ones stay as is:
  // permissions expand `~`.
  for (const e of EDIT_DENIED) {
    rules.push({ action: 'edit', resource: e, effect: 'deny' });
    if (!e.startsWith('~')) rules.push({ action: 'edit', resource: `**/${e}`, effect: 'deny' });
  }
  for (const r of READ_DENIED) rules.push({ action: 'read', resource: r, effect: 'deny' });
  for (const t of TOOLS_DENIED) rules.push({ action: t, resource: '*', effect: 'deny' });
  return rules;
}

/**
 * Policies ("binary, never prompt, only tighten"): the only layer a repository cannot loosen (2.5.1: the policies of all
 * files are evaluated together, last match wins, the project's first and the global ones after them, observed; /etc's
 * last, from the shipped code. So a repository's own policy allow comes before ours and loses). First
 * the provider pair, so no request goes to any provider but the configured one (a wrong model id otherwise fell back to
 * OpenCode's hosted models). Then the redirect block with its re-allows, in the same order, before every shell, edit,
 * read, webfetch and websearch deny, so those stay final. Policies carry no deny-all: an unlisted command is refused by
 * the permissions only.
 * Policy resources are not tilde-expanded (2.5.1: `read:~/.ssh/**` never matched), so `~/X` becomes `**\/X`, which
 * matches the absolute path under any home directory (and also a nested `X` in the repository).
 */
function policies(rules: Rule[], provider: string): Rule[] {
  const tool = (r: Rule): Rule => ({ action: 'tool.use', resource: `${r.action}:${r.resource.replace(/^~\//, '**/')}`, effect: r.effect });
  const blockEnd = rules.map((r) => r.effect).lastIndexOf('allow') + 1;
  const blockStart = rules.findIndex((r) => r.action === 'shell' && r.resource === '*>*');
  return [
    { action: 'provider.use', resource: '*', effect: 'deny' },
    { action: 'provider.use', resource: provider, effect: 'allow' },
    ...rules.slice(blockStart, blockEnd).map(tool),
    ...rules.slice(blockEnd).filter((r) => r.effect === 'deny' && ['shell', 'edit', 'read', 'webfetch', 'websearch'].includes(r.action)).map(tool),
  ];
}

/** The OpenCode model ref: anthropic/openrouter ids carry their provider; an openai-compatible id is bare (schema). */
function modelRef(model: string): string {
  return model.includes('/') ? model : `endpoint/${model}`;
}

export function opencodeConfig(entry: AgentEntry, shellPrefixes: string[]): Record<string, unknown> {
  const model = required(entry, 'model');
  const perms = permissions(shellPrefixes);
  // UNVERIFIED(oc-update-scope): `update: "disable"` is documented as read from the global config only ("Project-level
  // values are ignored"), so the user-level file `ciSetup` writes is the documented place and this key (copied to the
  // project and /etc configs) is belt and braces. 2.5.1 accepts it everywhere without a warning and no update traffic was
  // seen, but that it is honoured is unproven. `share: "disabled"` turns off session sharing (a 2.5.1 schema value).
  const cfg: Record<string, unknown> = { update: 'disable', snapshots: false, share: 'disabled' };
  if (entry.auth === 'openai-compatible') {
    const secret = required(entry, 'secret');
    // The custom provider shape (verified on 2.5.1: requests reach `baseURL` with `Authorization: Bearer <secret>`). A
    // model id not declared here fails the run (`--model`, see headless); the provider policy keeps every request here.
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
  cfg['policies'] = policies(perms, (cfg['model'] as string).split('/')[0]!);
  // Key order for readability: model first.
  const { model: m, ...rest } = cfg;
  return { model: m, ...rest };
}

export function renderOpencodeConfig(entry: AgentEntry, shellPrefixes: string[]): string {
  return JSON.stringify(opencodeConfig(entry, shellPrefixes), null, 2) + '\n';
}

/**
 * The project config when OpenCode is only a local harness (no CI agent of it): the same permissions and tool policies,
 * but no model and no provider pair, since the member signs in with their own provider and model.
 */
export function opencodeLocalConfig(shellPrefixes: string[]): Record<string, unknown> {
  const perms = permissions(shellPrefixes).filter((r) => !(r.action === 'shell' && r.effect === 'allow' && (r.resource === 'git push origin HEAD' || r.resource.startsWith('gh '))));
  perms.push({ action: 'shell', resource: 'git push *', effect: 'deny' }, { action: 'shell', resource: 'gh *', effect: 'deny' });
  const toolPolicies = policies(perms, '').filter((r) => r.action !== 'provider.use');
  return { update: 'disable', snapshots: false, share: 'disabled', permissions: perms, policies: toolPolicies };
}

/** The repository's opencode.json as the install writes it: the CI config when OpenCode is the CI agent, else the local one. */
export function installedOpencodeJson(config: FactoryConfig): string {
  return config.agents[0]?.harness === 'opencode'
    ? renderOpencodeConfig(firstAgent(config), stackCommandPrefixes(config))
    : JSON.stringify(opencodeLocalConfig(stackCommandPrefixes(config)), null, 2) + '\n';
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
  // A `retry` line reports one failed request that OpenCode retries; see parseRun.
  transientEventTypes: ['retry'],

  /**
   * `npm install -g @opencode/cli@<version>` (2.5.1: package name and pin confirmed; it needs its postinstall script).
   * `opencode service set disabled true` writes `~/.config/opencode/service.json`, which the later user-level config
   * write does not touch, and stops any CLI command from starting or attaching to a shared background server; `run
   * --standalone` (headless) does the same on its own, so this is belt and braces.
   * Config files are merged, not replaced (2.5.1): the `permissions` of every file are concatenated, global before
   * project, so a later file's rule wins; the policies of every file apply, with the earlier documents' (global, /etc) last.
   * UNVERIFIED(oc-managed-dir): the docs call `/etc/opencode` the highest-precedence config, but the shipped code puts the
   * /etc document FIRST in that list, so its `permissions` are probably the LOWEST precedence (a repository file could
   * re-allow what they deny) while its `policies` bind; not run (needs sudo). Either way the /etc copy adds no guarantee
   * beyond the policies: the protected-path guard, which refuses to run when the repository's OpenCode files differ from
   * the default branch and rewinds an agent's change to them, is the control.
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
      // D7: OpenCode drops a mistyped rule without failing, so the trusted CLI (taken from the default branch by the
      // config step) checks that `opencode debug config` loads every rule above and logs no WARN; else no agent runs.
      'node "$RUNNER_TEMP/factory-trusted.mjs" opencode-selftest --config "$RUNNER_TEMP/factory.yaml"',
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
   * `run --standalone --format json` (2.5.1): `--standalone` keeps the server private to this run, so it can neither
   * attach to a shared background service (which would run with that service's environment) nor leave one behind.
   * `--model` names the model even though the config holds it too: with the model only in the config, an unknown id
   * silently fell back to another model (OpenCode's hosted free models, or another model of the allowed provider);
   * named on the command line it fails the run (exit 1, `provider.no-route`). The env turns off OpenCode's free hosted
   * models and the models catalog download. The permissions live in the config file, not flags. No credential is placed
   * in args or env here: the workflow supplies it from `ciAuth`.
   */
  headless(prompt, opts) {
    for (const p of opts.allowedShellPrefixes ?? []) validatePrefix(p);
    const model = opts.model === undefined ? [] : ['--model', modelRef(opts.model)];
    const env: Record<string, string> = { OPENCODE_DISABLE_FREE_MODELS: '1', OPENCODE_DISABLE_MODELS_FETCH: '1' };
    // UNVERIFIED(oc-config-content): OpenCode takes permissions from config files only, and the installed file allows
    // `git push origin HEAD`. A local run adds an inline config through OPENCODE_CONFIG_CONTENT (a variable the research
    // does not document) that denies every push form, as a permission and as a policy. Whether it is read, and that its
    // deny wins over the file's allow, is unproven; the local `run` command must also keep push out of the installed file.
    if (opts.local) env['OPENCODE_CONFIG_CONTENT'] = JSON.stringify(LOCAL_DENY);
    return {
      command: 'opencode',
      args: ['run', '--standalone', '--format', 'json', ...model, prompt],
      env,
    };
  },

  /**
   * The JSON lines of `run --format json` (2.5.1): `step_start`, `tool_use`, `text`, `step_finish` (with `part.cost` in
   * USD and `part.tokens`), `background_wait`, `retry` and `error`. A failed run ends with `{"type":"error","error":{...}}`
   * and exit 1. A `retry` line carries an `error` object for one failed request that is retried, so it is not a failure
   * unless it is the last line (the retries never recovered). Anything else shaped like an error still fails the run, as
   * does output with no JSON object. A refused tool call is a `tool_use` whose nested `part.state.status` is `error`; it
   * does not fail the run. Cost is not read (`costReporting: false`).
   */
  parseRun(stdout) {
    const { objects } = parseJsonLines(stdout);
    const retry = (o: Record<string, unknown>): boolean => o['type'] === 'retry';
    const { hasError } = parseJsonLines(objects.filter((o) => !retry(o)).map((o) => JSON.stringify(o)).join('\n'));
    const last = objects[objects.length - 1];
    return { costUsd: null, raw: stdout, isError: objects.length === 0 || hasError || (last !== undefined && retry(last)) };
  },

  installFiles(core, config) {
    const files: InstallFile[] = [
      ...core.skills.map((s) => ({ path: `.opencode/skills/${s.name}/SKILL.md`, content: s.content })),
      ...core.agents.map((a) => ({ path: `.opencode/agents/${a.name}.md`, content: asSubagent(a.name, a.content) })),
      { path: 'AGENTS.md', content: core.agentsMd },
      { path: 'opencode.json', content: installedOpencodeJson(config) },
    ];
    return files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  },
};
