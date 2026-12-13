import { describe, expect, it } from 'vitest';
import { loadCoreBundle } from '../src/harness/bundle.js';
import { getAdapter, IMPLEMENTED_HARNESSES } from '../src/harness/index.js';
import { opencodeAdapter, opencodeConfig, renderOpencodeConfig } from '../src/harness/opencode.js';
import { stackCommandPrefixes } from '../src/ci/prefixes.js';
import { factoryConfigSchema, type AgentEntry } from '../src/config/schema.js';

const coreMini = new URL('./fixtures/core-mini', import.meta.url).pathname;
const SECRET_PATTERNS = [/sk-ant-[A-Za-z0-9_-]+/, /ghp_[A-Za-z0-9]{10,}/, /github_pat_[A-Za-z0-9_]{10,}/, /gh[ousr]_[A-Za-z0-9]{10,}/, /AKIA[0-9A-Z]{12,}/, /xox[abprs]-[A-Za-z0-9-]{10,}/, /Bearer\s+\S{10,}/i];
const FORBIDDEN_FLAGS = [/^--bare$/, /^--trust-folder$/, /^--trust(-all-tools)?$/, /^--dangerously-/, /^--allow-all/, /^--yolo$/, /^--force$/];

const anthropic: AgentEntry = { harness: 'opencode', auth: 'anthropic-key', model: 'anthropic/claude-haiku-5-5', version: '2.0.0' };
const openrouter: AgentEntry = { harness: 'opencode', auth: 'openrouter-key', model: 'openrouter/anthropic/claude-sonnet-5.5', version: '2.0.0' };
const compat: AgentEntry = { harness: 'opencode', auth: 'openai-compatible', model: 'qwen3-coder', version: '2.0.0', baseUrl: 'https://llm.example/v1', secret: 'LLM_API_KEY' };
const prefixes = ['npm test'];
const adapter = getAdapter('opencode');

type Rule = { action: string; resource: string; effect: string };
const rules = (c: Record<string, unknown>) => c['permissions'] as Rule[];

const BASE_SHELL = [
  'git status *', 'git diff *', 'git log *', 'git show *', 'git add *', 'git commit *', 'git checkout *', 'git switch *',
  'git branch *', 'git push origin HEAD', 'gh pr create *', 'gh pr view *', 'gh pr checks *', 'gh pr comment *', 'gh pr edit *',
  'node .factory/factory.mjs evidence write *', 'node .factory/factory.mjs evidence verify *',
  'node .factory/factory.mjs checkpoint record *', 'node .factory/factory.mjs checkpoint check *',
];
const SHELL_DENIES = [
  'git push --force *', 'git push -f *', 'git reset *', 'git config *', 'gh pr merge *', 'gh api *', 'gh secret *', 'gh pr review *',
  'git worktree *', 'git fetch *', 'git pull *', 'git merge *', 'git rebase *', 'git stash *', 'git restore *', 'git clean *',
  'git show *--output*', 'git diff *--output*', 'git log *--output*',
  'git branch -D *', 'git branch -d *', 'git branch -m *', 'git branch --delete *', 'git commit --amend *', 'git checkout -- *',
  'git push --delete *', 'git switch -c *', 'git checkout -b *', 'git switch --create *',
];
const EDIT_DENIES = [
  '.git/**', '.factory/**', '.claude/**', '.opencode/**', 'opencode.json', 'opencode.jsonc', '.github/workflows/**', 'factory.yaml',
  'CODEOWNERS', '.github/CODEOWNERS', '.npmrc', '.gitattributes', '.gitmodules',
  '~/.gitconfig', '~/.config/git/**', '~/.config/gh/**', '~/.npmrc', '~/.config/npm/**', '~/.bashrc', '~/.profile', '~/.bash_profile', '~/.zshrc',
];

describe('opencode registration', () => {
  it('constants', () => {
    expect(adapter).toBe(opencodeAdapter);
    expect(IMPLEMENTED_HARNESSES).toContain('opencode');
    expect(adapter.id).toBe('opencode');
    expect(adapter.advisor).toBe('fallback');
    expect(adapter.costReporting).toBe(false);
    expect(adapter.minVersion).toBeNull();
  });
});

describe('opencodeConfig', () => {
  const cfg = opencodeConfig(anthropic, prefixes);
  const r = rules(cfg);
  it('model, update, snapshots', () => {
    expect(cfg['model']).toBe('anthropic/claude-haiku-5-5');
    expect(cfg['update']).toBe('disable');
    expect(cfg['snapshots']).toBe(false);
  });
  it('deny-all first, then allows, then denies', () => {
    expect(r[0]).toEqual({ action: '*', resource: '*', effect: 'deny' });
    const firstDeny = r.findIndex((x, i) => i > 0 && x.effect === 'deny');
    const lastAllow = r.map((x) => x.effect).lastIndexOf('allow');
    expect(lastAllow).toBeLessThan(firstDeny);
    for (const x of r.slice(1, firstDeny)) {
      expect(x.effect).toBe('allow');
      if (['read', 'glob', 'grep', 'skill', 'subagent', 'edit'].includes(x.action)) expect(x.resource).toBe('*');
      else {
        expect(x.action).toBe('shell');
        expect([...BASE_SHELL, 'npm test *']).toContain(x.resource);
      }
    }
    expect(r.filter((x) => x.effect === 'allow' && x.action === 'shell').map((x) => x.resource)).toEqual([...BASE_SHELL, 'npm test *']);
  });
  it('shell, edit and read denies are present after the allows', () => {
    const has = (a: string, res: string) => r.some((x) => x.action === a && x.resource === res && x.effect === 'deny');
    for (const s of SHELL_DENIES) expect(has('shell', s), s).toBe(true);
    for (const e of EDIT_DENIES) expect(has('edit', e), e).toBe(true);
    for (const p of ['~/.ssh/**', '~/.config/gh/**', '/proc/**']) expect(has('read', p), p).toBe(true);
    for (const a of ['webfetch', 'websearch', 'question']) expect(has(a, '*'), a).toBe(true);
  });
  it('no allow follows the first deny', () => {
    const firstDeny = r.findIndex((x, i) => i > 0 && x.effect === 'deny');
    expect(r.slice(firstDeny).every((x) => x.effect === 'deny')).toBe(true);
  });
  it('policies repeat every shell, edit, read, webfetch and websearch deny', () => {
    const expected = r
      .filter((x) => x.effect === 'deny' && ['shell', 'edit', 'read', 'webfetch', 'websearch'].includes(x.action))
      .map((x) => ({ action: 'tool.use', resource: `${x.action}:${x.resource}`, effect: 'deny' }));
    const rel = EDIT_DENIES.filter((e) => !e.startsWith('~')).length;
    expect(expected.length).toBe(SHELL_DENIES.length + EDIT_DENIES.length + rel + 3 + 2);
    expect(cfg['policies']).toEqual(expected);
    const pol = (cfg['policies'] as Rule[]).map((x) => x.resource);
    for (const p of ['read:~/.ssh/**', 'read:~/.config/gh/**', 'read:/proc/**', 'webfetch:*', 'websearch:*']) expect(pol).toContain(p);
  });
  it('every project-relative edit deny has a **/ twin in permissions and policies', () => {
    const has = (a: string, res: string) => r.some((x) => x.action === a && x.resource === res && x.effect === 'deny');
    const pol = (cfg['policies'] as Rule[]).map((x) => x.resource);
    for (const e of EDIT_DENIES.filter((x) => !x.startsWith('~'))) {
      expect(has('edit', `**/${e}`), e).toBe(true);
      expect(pol).toContain(`edit:**/${e}`);
    }
    expect(has('edit', '**/~/.gitconfig')).toBe(false);
  });
  it('extra prefixes are validated', () => {
    for (const bad of ['', 'a,b', 'a(b', 'a)b', 'a*']) expect(() => opencodeConfig(anthropic, [bad])).toThrow(/invalid allowedShellPrefixes entry/);
  });
  it('render is JSON plus newline', () => {
    expect(renderOpencodeConfig(anthropic, prefixes)).toBe(JSON.stringify(cfg, null, 2) + '\n');
  });
});

describe('providers', () => {
  it('anthropic and openrouter have no providers key', () => {
    expect('providers' in opencodeConfig(anthropic, [])).toBe(false);
    expect('providers' in opencodeConfig(openrouter, [])).toBe(false);
    expect(opencodeConfig(openrouter, [])['model']).toBe('openrouter/anthropic/claude-sonnet-5.5');
  });
  it('openai-compatible defines the endpoint provider', () => {
    const c = opencodeConfig(compat, []);
    expect(c['model']).toBe('endpoint/qwen3-coder');
    expect(c['providers']).toEqual({
      endpoint: {
        package: '@opencode/ai/providers/openai-compatible',
        settings: { baseURL: 'https://llm.example/v1', apiKey: '{env:LLM_API_KEY}' },
        env: ['LLM_API_KEY'],
        models: { 'qwen3-coder': { name: 'qwen3-coder' } },
      },
    });
  });
  it('rendered text holds no secret-looking value', () => {
    for (const e of [anthropic, openrouter, compat]) for (const re of SECRET_PATTERNS) expect(renderOpencodeConfig(e, prefixes)).not.toMatch(re);
  });
  it('compat requires baseUrl and secret', () => {
    expect(() => opencodeConfig({ ...compat, baseUrl: undefined }, [])).toThrow(/baseUrl is required/);
    expect(() => opencodeConfig({ ...compat, secret: undefined }, [])).toThrow(/secret is required/);
  });
});

describe('opencode ciAuth', () => {
  const S = (n: string) => `\${{ secrets.${n} }}`;
  it('maps each sign-in', () => {
    expect(adapter.ciAuth(anthropic)).toStrictEqual({ env: { ANTHROPIC_API_KEY: S('ANTHROPIC_API_KEY') }, secretName: 'ANTHROPIC_API_KEY', permissions: {}, advisor: false });
    expect(adapter.ciAuth(openrouter)).toStrictEqual({ env: { OPENROUTER_API_KEY: S('OPENROUTER_API_KEY') }, secretName: 'OPENROUTER_API_KEY', permissions: {}, advisor: false });
    expect(adapter.ciAuth(compat)).toStrictEqual({ env: { LLM_API_KEY: S('LLM_API_KEY') }, secretName: 'LLM_API_KEY', permissions: {}, advisor: false });
  });
  it.each(['claude-licence', 'copilot-licence', 'copilot-org'] as const)('refuses %s', (auth) => {
    expect(() => adapter.ciAuth({ ...anthropic, auth })).toThrow(/not supported for harness opencode/);
  });
});

describe('opencode ciSetup', () => {
  const config = factoryConfigSchema.parse({
    client: 'c', stack: { language: 'ts', testCommand: 'npm test' }, codeHost: { kind: 'github', defaultBranch: 'main' },
    deploy: { adapter: 'command', command: 'echo', environment: 'staging' }, agents: [anthropic],
  });
  const lines = (adapter.ciSetup as (c: typeof config, x: { shellPrefixes: string[] }) => string[])(config, { shellPrefixes: prefixes });
  it('installs, checks, disables the service and writes the managed config', () => {
    expect(lines.slice(0, 9)).toEqual([
      'npm install -g @opencode/cli@2.0.0', 'opencode --version', 'opencode service set disabled true',
      'mkdir -p "$HOME/.config/opencode"', "cat > \"$HOME/.config/opencode/opencode.json\" <<'FACTORY_OPENCODE_USER_EOF'",
      '{"update":"disable"}', 'FACTORY_OPENCODE_USER_EOF',
      'sudo mkdir -p /etc/opencode', "sudo tee /etc/opencode/opencode.json >/dev/null <<'FACTORY_OPENCODE_EOF'",
    ]);
    expect(lines[lines.length - 1]).toBe('FACTORY_OPENCODE_EOF');
    expect(lines.slice(9, -1).join('\n') + '\n').toBe(renderOpencodeConfig(anthropic, prefixes));
    expect(lines.some((l) => l.includes('${{'))).toBe(false);
  });
  it('refuses a missing version', () => {
    const bad = { ...config, agents: [{ ...anthropic, version: undefined }] } as unknown as typeof config;
    expect(() => (adapter.ciSetup as (c: typeof config, x: { shellPrefixes: string[] }) => string[])(bad, { shellPrefixes: [] })).toThrow(/version/);
  });
});

describe('opencode headless', () => {
  it('exact args, no credential env, no forbidden flag', () => {
    const r = adapter.headless('do; it $(x)', { cwd: '/x', advisorEnabled: false, secretEnvVars: ['ANTHROPIC_API_KEY'] });
    expect(r.command).toBe('opencode');
    expect(r.args).toEqual(['run', '--format', 'json', 'do; it $(x)']);
    for (const k of Object.keys(r.env)) expect(k).not.toMatch(/KEY|TOKEN|SECRET|PASSWORD/i);
    for (const a of r.args.slice(0, -1)) for (const re of FORBIDDEN_FLAGS) expect(a).not.toMatch(re);
  });
  it.each([[','], ['('], [')'], ['*'], ['a,b']])('rejects prefix %j', (bad) => {
    expect(() => adapter.headless('p', { cwd: '/x', advisorEnabled: false, allowedShellPrefixes: [bad] })).toThrow(/invalid allowedShellPrefixes entry/);
  });
  it('accepts a plain prefix', () => {
    expect(() => adapter.headless('p', { cwd: '/x', advisorEnabled: false, allowedShellPrefixes: ['npm test'] })).not.toThrow();
  });
});

describe('opencode parseRun', () => {
  it('errors, plain text, ordinary lines, cost', () => {
    expect(adapter.parseRun('{"type":"a"}\n{"type":"error"}\n').isError).toBe(true);
    expect(adapter.parseRun('plain text').isError).toBe(true);
    expect(adapter.parseRun('{"type":"a"}\n{"type":"b"}\n')).toEqual({ costUsd: null, raw: '{"type":"a"}\n{"type":"b"}\n', isError: false });
    expect(adapter.parseRun('{"total_cost_usd":3}\n').costUsd).toBeNull();
  });
});

describe('opencode installFiles', () => {
  const config = factoryConfigSchema.parse({
    client: 'c', stack: { language: 'ts', testCommand: 'npm test', buildCommand: 'npm run build' }, codeHost: { kind: 'github', defaultBranch: 'main' },
    deploy: { adapter: 'command', command: 'echo', environment: 'staging' }, agents: [anthropic],
  });
  const core = loadCoreBundle(coreMini);
  const files = adapter.installFiles(core, config);
  const get = (p: string) => files.find((f) => f.path === p)?.content;
  it('exactly the expected paths, sorted', () => {
    expect(files.map((f) => f.path)).toEqual(['.opencode/agents/reviewer.md', '.opencode/skills/alpha/SKILL.md', '.opencode/skills/beta/SKILL.md', 'AGENTS.md', 'opencode.json']);
  });
  it('skills and AGENTS.md are the core bytes', () => {
    for (const s of core.skills) expect(get(`.opencode/skills/${s.name}/SKILL.md`)).toBe(s.content);
    expect(get('AGENTS.md')).toBe(core.agentsMd);
  });
  it('opencode.json is the rendered config with the stack prefixes', () => {
    expect(get('opencode.json')).toBe(renderOpencodeConfig(anthropic, stackCommandPrefixes(config)));
    expect(get('opencode.json')).toContain('npm run build *');
  });
  it('agent: description kept, mode subagent added, name removed', () => {
    const c = { ...core, agents: [{ name: 'reviewer', content: '---\nname: reviewer\ndescription: Reviews\nmodel: m\n---\nbody\n' }] };
    const t = adapter.installFiles(c, config).find((f) => f.path === '.opencode/agents/reviewer.md')!.content;
    expect(t).toMatch(/^---\n/);
    expect(t).toContain('description: Reviews');
    expect(t).toContain('mode: subagent');
    expect(t).not.toMatch(/^name:/m);
    expect(t).toContain('body\n');
  });
  it('agent without frontmatter gets a description and mode', () => {
    const t = get('.opencode/agents/reviewer.md')!;
    expect(t).toMatch(/^---\n(description: .+\n)mode: subagent\n---\n/);
    expect(t).toContain('# Reviewer agent');
  });
});
