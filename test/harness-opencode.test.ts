import { describe, expect, it } from 'vitest';
import { loadCoreBundle } from '../src/harness/bundle.js';
import { getAdapter, IMPLEMENTED_HARNESSES } from '../src/harness/index.js';
import { opencodeAdapter, opencodeConfig, opencodeLocalConfig, renderOpencodeConfig } from '../src/harness/opencode.js';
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
  'CODEOWNERS', '.github/CODEOWNERS', '.npmrc', '.gitattributes', '.gitmodules', 'AGENTS.md', 'CLAUDE.md', '.agents/**',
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

/**
 * A copy of OpenCode 2.5.1's rule matcher (from the shipped binary): only `*` (any characters, newlines too) and `?` are
 * special, a pattern ending in ` *` also matches the bare command, backslashes compare as `/`, and the last matching rule
 * wins. The shell resource is the raw text of one command, quotes and redirections included.
 */
function ocMatch(input: string, pattern: string): boolean {
  let re = pattern.replaceAll('\\', '/').replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  if (re.endsWith(' .*')) re = re.slice(0, -3) + '( .*)?';
  return new RegExp('^' + re + '$', 's').test(input.replaceAll('\\', '/'));
}
/** The last element of `a` that `f` accepts (last match wins). */
const lastMatch = (a: Rule[], f: (x: Rule) => boolean): Rule | undefined => [...a].reverse().find(f);
const permitted = (r: Rule[], action: string, resource: string) => lastMatch(r, (x) => (x.action === '*' || x.action === action) && ocMatch(resource, x.resource))?.effect === 'allow';
/** Policies: nothing matching is allowed; the last matching `tool.use` statement decides. */
const blocked = (p: Rule[], action: string, resource: string) => lastMatch(p, (x) => x.action === 'tool.use' && ocMatch(`${action}:${resource}`, x.resource))?.effect === 'deny';

/** Commands the core skills issue whose quoted text holds a `>`; they must stay allowed. */
const QUOTED_GT_OK = [
  'git commit -m "feat: map a -> b"',
  'git commit -m "Add due dates\n\nCo-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"',
  "git commit -m 'a > b'",
  'git commit -m "it\'s a > b"',
  'gh pr comment 12 --body "> quoted reply\n\n**Tests:** 3 passed, a -> b"',
  'gh pr comment 12 --body "see #12 -> done"',
  'gh pr edit 12 --body "x > y"',
  'node .factory/factory.mjs checkpoint record --change issue-1 --id post-plan --source reviewer-subagent --summary "a > b"',
  'node .factory/factory.mjs checkpoint record --change issue-1 --id stuck --source advisor --advisor-error "HTTP 529 -> overloaded"',
];
/** Real redirections on allowed commands: each writes a file and must be refused. */
const REDIRECTS = [
  'git status > factory.yaml', 'git status >factory.yaml', 'git status>factory.yaml', 'git status >> .github/workflows/x.yml',
  'git log -1 --format=x 2> factory.yaml', 'git status &> opencode.json', 'git status >| factory.yaml', 'git status 1>factory.yaml',
  'git status <> factory.yaml', 'git diff >(cat)', 'npm test > factory.yaml', 'git push origin HEAD > x',
  'git commit -m "x" > factory.yaml', 'git commit -m "x" >"factory.yaml"', 'git commit -m "a" > f "b"', 'git commit -m "" >f ""',
  'git commit >f -m "x"', "git commit -m 'a' > 'f'", 'gh pr comment 1 > f --body "x"', 'gh pr comment 1 --body \\"a > f \\"',
  'git commit \' "\'>f --body #"', 'git commit 1a\' "a\'>f\\"', 'git commit $(x "a) > f "', 'git commit -m "a" 2>f "b"',
  'node .factory/factory.mjs checkpoint record --summary "x" >> ~/.bashrc',
];

describe('opencodeConfig', () => {
  const cfg = opencodeConfig(anthropic, prefixes);
  const r = rules(cfg);
  const pol = cfg['policies'] as Rule[];
  const redirectStart = r.findIndex((x) => x.action === 'shell' && x.resource === '*>*');
  // the block ends where the shell denies start
  const redirectEnd = r.findIndex((x) => x.action === 'shell' && x.resource === SHELL_DENIES[0]);
  it('model, update, snapshots, share', () => {
    expect(cfg['model']).toBe('anthropic/claude-haiku-5-5');
    expect(cfg['update']).toBe('disable');
    expect(cfg['snapshots']).toBe(false);
    expect(cfg['share']).toBe('disabled');
  });
  it('deny-all first, then allows, then the redirect block, then denies only', () => {
    expect(r[0]).toEqual({ action: '*', resource: '*', effect: 'deny' });
    expect(redirectStart).toBe(r.findIndex((x, i) => i > 0 && x.effect === 'deny'));
    for (const x of r.slice(1, redirectStart)) {
      expect(x.effect).toBe('allow');
      if (['read', 'glob', 'grep', 'skill', 'subagent', 'edit'].includes(x.action)) expect(x.resource).toBe('*');
      else {
        expect(x.action).toBe('shell');
        expect([...BASE_SHELL, 'npm test *']).toContain(x.resource);
      }
    }
    expect(r.slice(1, redirectStart).filter((x) => x.action === 'shell').map((x) => x.resource)).toEqual([...BASE_SHELL, 'npm test *']);
    expect(r.map((x) => x.effect).lastIndexOf('allow')).toBeLessThan(redirectEnd);
    expect(r.slice(redirectEnd).every((x) => x.effect === 'deny')).toBe(true);
    // the block only holds shell rules, and comes before every other deny so those stay final
    expect(r.slice(redirectStart, redirectEnd).every((x) => x.action === 'shell')).toBe(true);
    for (const s of SHELL_DENIES) expect(r.findIndex((x) => x.resource === s)).toBeGreaterThanOrEqual(redirectEnd);
  });
  it('each allow of the redirect block only re-allows a quoted text argument of a command already allowed', () => {
    const reAllows = r.slice(redirectStart, redirectEnd).filter((x) => x.effect === 'allow').map((x) => x.resource);
    expect(reAllows.length).toBeGreaterThan(0);
    for (const a of reAllows) {
      const m = /^(.+) \* (["'])\*\2$/.exec(a);
      expect(m, a).not.toBeNull();
      expect(BASE_SHELL, a).toContain(`${m![1]} *`);
    }
  });
  it('a shell redirection on an allowed command is refused by permissions and by policies', () => {
    for (const c of REDIRECTS) {
      expect(permitted(r, 'shell', c), c).toBe(false);
      expect(blocked(pol, 'shell', c), c).toBe(true);
    }
  });
  it('a > inside the quoted text of the factory\'s own commands stays allowed, and no policy blocks it', () => {
    for (const c of QUOTED_GT_OK) {
      expect(permitted(r, 'shell', c), c).toBe(true);
      expect(blocked(pol, 'shell', c), c).toBe(false);
    }
    for (const c of ['git status', 'git commit -m "plain message"', 'git commit -m "say \\"hi\\""', 'npm test', 'git push origin HEAD']) {
      expect(permitted(r, 'shell', c), c).toBe(true);
      expect(blocked(pol, 'shell', c), c).toBe(false);
    }
  });
  it('documented limit: a > in a second -m (a trailer given separately) is refused; one -m with the whole message runs', () => {
    expect(permitted(r, 'shell', 'git commit -m "title" -m "Co-Authored-By: Name <email@host>"')).toBe(false);
    expect(permitted(r, 'shell', 'git commit -m "title\n\nCo-Authored-By: Name <email@host>"')).toBe(true);
  });
  it('the redirect block re-allows nothing a later deny forbids', () => {
    for (const c of ['git commit --amend -m "a > b"', 'git push --force origin HEAD', 'gh pr merge 1 --body "a > b"']) expect(permitted(r, 'shell', c), c).toBe(false);
  });
  it('shell, edit and read denies are present after the allows', () => {
    const has = (a: string, res: string) => r.some((x) => x.action === a && x.resource === res && x.effect === 'deny');
    for (const s of SHELL_DENIES) expect(has('shell', s), s).toBe(true);
    for (const e of EDIT_DENIES) expect(has('edit', e), e).toBe(true);
    for (const p of ['~/.ssh/**', '~/.config/gh/**', '/proc/**']) expect(has('read', p), p).toBe(true);
    for (const a of ['webfetch', 'websearch', 'question']) expect(has(a, '*'), a).toBe(true);
  });
  it('policies: the provider pair, the redirect block, then every shell, edit, read, webfetch and websearch deny', () => {
    const tilde = (x: string) => (x.startsWith('~/') ? `**/${x.slice(2)}` : x);
    const block = r.slice(redirectStart, redirectEnd).map((x) => ({ action: 'tool.use', resource: `shell:${x.resource}`, effect: x.effect }));
    const denies = r.slice(redirectEnd)
      .filter((x) => x.effect === 'deny' && ['shell', 'edit', 'read', 'webfetch', 'websearch'].includes(x.action))
      .map((x) => ({ action: 'tool.use', resource: `${x.action}:${tilde(x.resource)}`, effect: 'deny' }));
    const rel = EDIT_DENIES.filter((e) => !e.startsWith('~')).length;
    expect(denies.length).toBe(SHELL_DENIES.length + EDIT_DENIES.length + rel + 3 + 2);
    expect(pol).toEqual([
      { action: 'provider.use', resource: '*', effect: 'deny' },
      { action: 'provider.use', resource: 'anthropic', effect: 'allow' },
      ...block, ...denies,
    ]);
    const res = pol.map((x) => x.resource);
    for (const p of ['read:**/.ssh/**', 'read:**/.config/gh/**', 'read:/proc/**', 'edit:**/.bashrc', 'edit:**/.gitconfig', 'webfetch:*', 'websearch:*']) expect(res).toContain(p);
  });
  it('no policy resource starts with ~ (policies are not tilde-expanded), while permissions keep the ~ forms', () => {
    expect(pol.filter((x) => /^[a-z]+:~/.test(x.resource))).toEqual([]);
    expect(blocked(pol, 'read', '/home/runner/.ssh/id_rsa')).toBe(true);
    expect(blocked(pol, 'edit', '/home/runner/.bashrc')).toBe(true);
    expect(blocked(pol, 'read', 'x.txt')).toBe(false);
    expect(r.some((x) => x.action === 'edit' && x.resource === '~/.bashrc')).toBe(true);
  });
  it('every project-relative edit deny has a **/ twin in permissions and policies', () => {
    const has = (a: string, res: string) => r.some((x) => x.action === a && x.resource === res && x.effect === 'deny');
    const pres = pol.map((x) => x.resource);
    for (const e of EDIT_DENIES.filter((x) => !x.startsWith('~'))) {
      expect(has('edit', `**/${e}`), e).toBe(true);
      expect(pres).toContain(`edit:**/${e}`);
    }
    expect(has('edit', '**/~/.gitconfig')).toBe(false);
  });
  it('AGENTS.md, CLAUDE.md and .agents/** are refused at the root and nested', () => {
    for (const p of ['AGENTS.md', 'CLAUDE.md', '.agents/skills/evil/SKILL.md', 'sub/AGENTS.md', 'sub/.agents/x']) {
      expect(permitted(r, 'edit', p), p).toBe(false);
      expect(blocked(pol, 'edit', p), p).toBe(true);
    }
    expect(permitted(r, 'edit', 'src/app.ts')).toBe(true);
  });
  it('extra prefixes are validated', () => {
    for (const bad of ['', 'a,b', 'a(b', 'a)b', 'a*']) expect(() => opencodeConfig(anthropic, [bad])).toThrow(/invalid allowedShellPrefixes entry/);
  });
  it('render is JSON plus newline', () => {
    expect(renderOpencodeConfig(anthropic, prefixes)).toBe(JSON.stringify(cfg, null, 2) + '\n');
  });
});

describe('providers', () => {
  it('policies allow only the configured provider', () => {
    const pp = (e: AgentEntry) => (opencodeConfig(e, [])['policies'] as Rule[]).filter((x) => x.action === 'provider.use');
    expect(pp(anthropic)).toEqual([{ action: 'provider.use', resource: '*', effect: 'deny' }, { action: 'provider.use', resource: 'anthropic', effect: 'allow' }]);
    expect(pp(openrouter)).toEqual([{ action: 'provider.use', resource: '*', effect: 'deny' }, { action: 'provider.use', resource: 'openrouter', effect: 'allow' }]);
    expect(pp(compat)).toEqual([{ action: 'provider.use', resource: '*', effect: 'deny' }, { action: 'provider.use', resource: 'endpoint', effect: 'allow' }]);
    const blocks = (e: AgentEntry, prov: string) => lastMatch(opencodeConfig(e, [])['policies'] as Rule[], (x) => x.action === 'provider.use' && ocMatch(prov, x.resource))?.effect === 'deny';
    for (const prov of ['opencode', 'opencode-go', 'openai']) expect(blocks(anthropic, prov), prov).toBe(true);
    expect(blocks(anthropic, 'anthropic')).toBe(false);
  });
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
    expect(lines.slice(-2)).toEqual(['FACTORY_OPENCODE_EOF', 'node "$RUNNER_TEMP/factory-trusted.mjs" opencode-selftest --config "$RUNNER_TEMP/factory.yaml"']);
    expect(lines.slice(9, -2).join('\n') + '\n').toBe(renderOpencodeConfig(anthropic, prefixes));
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
    expect(r.args).toEqual(['run', '--standalone', '--format', 'json', 'do; it $(x)']);
    for (const k of Object.keys(r.env)) expect(k).not.toMatch(/KEY|TOKEN|SECRET|PASSWORD/i);
    for (const a of r.args.slice(0, -1)) for (const re of FORBIDDEN_FLAGS) expect(a).not.toMatch(re);
  });
  it('turns off the hosted free models and the models catalog fetch', () => {
    expect(adapter.headless('p', { cwd: '/x', advisorEnabled: false }).env).toEqual({ OPENCODE_DISABLE_FREE_MODELS: '1', OPENCODE_DISABLE_MODELS_FETCH: '1' });
  });
  it('names the model explicitly, so an unknown id fails instead of falling back to another model', () => {
    const args = (model: string) => adapter.headless('p', { cwd: '/x', advisorEnabled: false, model }).args;
    expect(args('anthropic/claude-haiku-5-5')).toEqual(['run', '--standalone', '--format', 'json', '--model', 'anthropic/claude-haiku-5-5', 'p']);
    expect(args('openrouter/anthropic/claude-sonnet-5.5')).toContain('openrouter/anthropic/claude-sonnet-5.5');
    // openai-compatible models are bare ids (the config schema refuses a /); they live in the `endpoint` provider
    expect(args('qwen3-coder')).toEqual(['run', '--standalone', '--format', 'json', '--model', 'endpoint/qwen3-coder', 'p']);
  });
  it.each([[','], ['('], [')'], ['*'], ['a,b']])('rejects prefix %j', (bad) => {
    expect(() => adapter.headless('p', { cwd: '/x', advisorEnabled: false, allowedShellPrefixes: [bad] })).toThrow(/invalid allowedShellPrefixes entry/);
  });
  it('accepts a plain prefix', () => {
    expect(() => adapter.headless('p', { cwd: '/x', advisorEnabled: false, allowedShellPrefixes: ['npm test'] })).not.toThrow();
  });
});

/** Event lines in the shape `opencode run --format json` 2.5.1 prints (probe report, row 0.11). */
const EV = {
  start: '{"type":"step_start","timestamp":1,"sessionID":"s","part":{"type":"step-start"}}',
  retry: '{"type":"retry","timestamp":2,"sessionID":"s","attempt":2,"nextRetryAt":3,"error":{"type":"provider.internal","message":"mock error 500","status":500}}',
  denied: '{"type":"tool_use","timestamp":4,"sessionID":"s","part":{"type":"tool","tool":"shell","state":{"status":"error","input":{"command":"date"},"error":"Permission denied: shell"}}}',
  text: '{"type":"text","timestamp":5,"sessionID":"s","part":{"type":"text","text":"done"}}',
  finish: '{"type":"step_finish","timestamp":6,"sessionID":"s","part":{"type":"step-finish","reason":"stop","cost":0,"tokens":{"input":1,"output":1}}}',
  error: '{"type":"error","timestamp":7,"sessionID":"s","error":{"type":"provider.auth","message":"mock error 401","status":401}}',
  noRoute: '{"type":"error","timestamp":7,"sessionID":"s","error":{"type":"provider.no-route","message":"Model unavailable: anthropic/claude-nope-9"}}',
};
const lines = (...l: string[]) => l.join('\n') + '\n';

describe('opencode parseRun', () => {
  it('errors, plain text, ordinary lines, cost', () => {
    expect(adapter.parseRun('{"type":"a"}\n{"type":"error"}\n').isError).toBe(true);
    expect(adapter.parseRun('plain text').isError).toBe(true);
    expect(adapter.parseRun('').isError).toBe(true);
    expect(adapter.parseRun('{"type":"a"}\n{"type":"b"}\n')).toEqual({ costUsd: null, raw: '{"type":"a"}\n{"type":"b"}\n', isError: false });
    expect(adapter.parseRun('{"total_cost_usd":3}\n').costUsd).toBeNull();
  });
  it('a run that retried one request and then finished is not an error', () => {
    expect(adapter.parseRun(lines(EV.start, EV.retry, EV.text, EV.finish)).isError).toBe(false);
    expect(adapter.parseRun(lines(EV.start, EV.retry, EV.retry, EV.start, EV.denied, EV.finish)).isError).toBe(false);
  });
  it('a real failure is still an error: an error result, retries that never recovered, any other error marker', () => {
    expect(adapter.parseRun(lines(EV.start, EV.retry, EV.retry, EV.error)).isError).toBe(true);
    expect(adapter.parseRun(lines(EV.noRoute)).isError).toBe(true);
    expect(adapter.parseRun(lines(EV.start, EV.retry)).isError).toBe(true);
    expect(adapter.parseRun(lines(EV.start, EV.text, EV.finish, '{"type":"x","error":"boom"}')).isError).toBe(true);
    expect(adapter.parseRun(lines(EV.start, '{"level":"error"}', EV.finish)).isError).toBe(true);
  });
  it('a refused tool call alone does not fail the run', () => {
    expect(adapter.parseRun(lines(EV.start, EV.denied, EV.text, EV.finish)).isError).toBe(false);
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

describe('opencodeLocalConfig', () => {
  it('never allows a push and denies every git push', () => {
    const c = opencodeLocalConfig([]) as { permissions: { action: string; resource: string; effect: string }[]; policies: { resource: string; effect: string }[] };
    expect(c.permissions.filter((r) => r.effect === 'allow' && /git push/.test(r.resource))).toEqual([]);
    expect(c.permissions).toContainEqual({ action: 'shell', resource: 'git push *', effect: 'deny' });
    expect(c.policies).toContainEqual({ action: 'tool.use', resource: 'shell:git push *', effect: 'deny' });
  });
  it('allows no gh command and denies every one, as a permission and a policy', () => {
    const c = opencodeLocalConfig([]) as { permissions: { action: string; resource: string; effect: string }[]; policies: { resource: string; effect: string }[] };
    expect(c.permissions.filter((r) => r.effect === 'allow' && /^gh /.test(r.resource))).toEqual([]);
    expect(c.policies.filter((r) => r.effect === 'allow' && /^shell:gh /.test(r.resource))).toEqual([]);
    expect(c.permissions[c.permissions.length - 1]).toEqual({ action: 'shell', resource: 'gh *', effect: 'deny' });
    expect(c.policies).toContainEqual({ action: 'tool.use', resource: 'shell:gh *', effect: 'deny' });
  });
});
