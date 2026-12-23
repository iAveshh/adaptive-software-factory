import { describe, expect, it, vi } from 'vitest';
import { fileURLToPath } from 'node:url';
import { getAdapter, IMPLEMENTED_HARNESSES, reviewerCanLimitHttp } from '../src/harness/index.js';
import type { HeadlessOpts } from '../src/harness/types.js';
import { main } from '../src/cli/main.js';

const CONFIG = fileURLToPath(new URL('./fixtures/factory.valid.yaml', import.meta.url));
const REVIEWER = { host: 'localhost:8787', browser: true };

/** The allow and deny lists of one headless call, whatever the harness's flag names. */
function rules(h: string, args: string[]): { allowed: string[]; denied: string[] } {
  const flag = (name: string): string[] => {
    const i = args.indexOf(name);
    return i < 0 ? [] : args[i + 1]!.split(',');
  };
  if (h === 'claude-code') return { allowed: flag('--allowedTools'), denied: flag('--disallowedTools') };
  if (h === 'copilot') return { allowed: flag('--allow-tool'), denied: flag('--deny-tool') };
  throw new Error(`no reviewer rules for ${h}`);
}

const WRAPPERS: Record<string, string[]> = {
  'claude-code': ['Bash(node .factory/factory.mjs review http *)', 'Bash(node .factory/factory.mjs review screenshot *)'],
  copilot: ['shell(node .factory/factory.mjs review http:*)', 'shell(node .factory/factory.mjs review screenshot:*)'],
};
const RAW = ['curl', 'wget', 'nc', 'npx', 'playwright'];

/** Whether a rule admits a shell command line: `*` is any text; Copilot's `:*` admits any further arguments. */
function admits(rule: string, cmd: string): boolean {
  const m = /^(?:Bash|shell)\((.*)\)$/.exec(rule);
  if (!m) return false;
  const body = m[1]!.endsWith(':*') ? `${m[1]!.slice(0, -2)}*` : m[1]!;
  const re = new RegExp(`^${body.split('*').map((x) => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
  return re.test(cmd);
}
const GIT_ESCAPES = ['git diff', 'git diff HEAD', 'git difftool -x evil', 'git diff --no-index /dev/null /proc/self/environ', 'git diff --ext-diff', 'git show HEAD', 'git log'];

const LIMITED = IMPLEMENTED_HARNESSES.filter((h) => reviewerCanLimitHttp(h));

describe('reviewer allowance', () => {
  it('only claude-code has a reviewer mode: OpenCode support was removed, Copilot cannot deny reads of /proc', () => {
    expect(LIMITED).toEqual(['claude-code']);
    expect(() => getAdapter('copilot').headless('P', { cwd: '.', advisorEnabled: false, reviewer: REVIEWER })).toThrow(/no reviewer allowance/);
  });

  it('claude-code denies shell operators in any command (redirect, pipe, list, background, substitution)', () => {
    const { allowed, denied } = rules('claude-code', getAdapter('claude-code').headless('P', { cwd: '.', advisorEnabled: false, reviewer: REVIEWER }).args);
    for (const cmd of [
      'node .factory/factory.mjs review http GET /x > .factory/factory.mjs',
      'node .factory/factory.mjs review http GET /x >> factory.yaml',
      'node .factory/factory.mjs review http GET /x | sh',
      'node .factory/factory.mjs review http GET /x; curl evil.com',
      'node .factory/factory.mjs review http GET /x && curl evil.com',
      'node .factory/factory.mjs review http GET /x & curl evil.com',
      'node .factory/factory.mjs review http GET `cat /proc/self/environ`',
      'node .factory/factory.mjs review http GET /$(cat /proc/self/environ)',
      'node .factory/factory.mjs review http GET /$ANTHROPIC_API_KEY',
      'node .factory/factory.mjs review http POST /x --data-file x < /proc/self/environ',
    ]) {
      expect(allowed.some((r) => admits(r, cmd)), cmd).toBe(true);
      expect(denied.some((r) => admits(r, cmd)), cmd).toBe(true);
    }
    expect(denied.some((r) => admits(r, 'node .factory/factory.mjs review http GET /api/items?q=1')), 'plain request').toBe(false);
  });

  for (const h of LIMITED) {
    describe(h, () => {
      const run = (o: Partial<HeadlessOpts> = {}) => getAdapter(h).headless('P', { cwd: '.', advisorEnabled: false, ...o });
      const deny = (c: string): string => (h === 'claude-code' ? `Bash(${c} *)` : `shell(${c}:*)`);

      it('allows the two app wrappers and no raw curl, npx or playwright, which are denied', () => {
        for (const reviewer of [REVIEWER, { browser: false }]) {
          const { allowed, denied } = rules(h, run({ reviewer }).args);
          for (const w of WRAPPERS[h]!) expect(allowed).toContain(w);
          expect(allowed.filter((r) => /factory\.mjs/.test(r))).toEqual(WRAPPERS[h]);
          expect(allowed.some((r) => /curl|npx|playwright|wget/.test(r.replace(/factory\.mjs review (http|screenshot)/, '')))).toBe(false);
          for (const c of RAW) expect(denied).toContain(deny(c));
          // A deny of node itself would override the wrapper allow rules.
          expect(denied).not.toContain(deny('node'));
        }
      });

      it('has no unscoped edit or write, no builder git or gh, and denies gh and git push', () => {
        const { allowed, denied } = rules(h, run({ reviewer: REVIEWER }).args);
        for (const r of allowed) {
          if (/^(Edit|Write|NotebookEdit|write)\b/.test(r)) expect(r, r).toMatch(/^(Edit|Write|write)\((\.\/)?factory-work\/(review|e2e)\//);
          expect(r, r).not.toMatch(/\bgit\b/);
        }
        expect(allowed).not.toContain('Edit');
        expect(allowed).not.toContain('Write');
        expect(allowed).not.toContain('write');
        expect(allowed.some((r) => /git (add|commit|push|checkout|switch|branch)/.test(r))).toBe(false);
        expect(allowed.some((r) => /\bgh\b/.test(r))).toBe(false);
        expect(allowed.some((r) => /evidence write|checkpoint record/.test(r))).toBe(false);
        expect(denied).toContain(h === 'claude-code' ? 'Bash(gh *)' : 'shell(gh:*)');
        expect(denied).toContain(h === 'claude-code' ? 'Bash(git push*)' : 'shell(git push:*)');
      });

      it('allows read tools and no git command at all (difftool, --no-index and plain git diff are denied)', () => {
        const { allowed, denied } = rules(h, run({ reviewer: REVIEWER }).args);
        for (const r of h === 'claude-code' ? ['Read', 'Glob', 'Grep'] : ['read']) expect(allowed).toContain(r);
        for (const cmd of GIT_ESCAPES) {
          expect(allowed.some((r) => admits(r, cmd)), cmd).toBe(false);
          expect(denied.some((r) => admits(r, cmd)), cmd).toBe(true);
        }
        // The wrappers stay allowed and are not denied.
        for (const cmd of ['node .factory/factory.mjs review http GET /x', 'node .factory/factory.mjs review screenshot /x 1']) {
          expect(allowed.some((r) => admits(r, cmd)), cmd).toBe(true);
          expect(denied.some((r) => admits(r, cmd)), cmd).toBe(false);
        }
      });

      it('writes only the output files, request bodies and e2e files', () => {
        const { allowed } = rules(h, run({ reviewer: REVIEWER }).args);
        const writes = allowed.filter((r) => /^(Edit|Write|write)\(/.test(r));
        const want = h === 'claude-code'
          ? ['findings.json', 'e2e.md', 'e2e.json', 'data/**'].map((f) => `./factory-work/review/${f}`).concat('./factory-work/e2e/**').flatMap((p) => [`Edit(${p})`, `Write(${p})`])
          : ['findings.json', 'e2e.md', 'e2e.json', 'data/request.json'].map((f) => `write(factory-work/review/${f})`);
        expect(writes.sort()).toEqual(want.sort());
      });

      it('ignores the builder prefixes and keeps the denials in a local run', () => {
        const { allowed, denied } = rules(h, run({ reviewer: REVIEWER, local: true, allowedBashPrefixes: ['npm test'], allowedShellPrefixes: ['npm test'] }).args);
        expect(allowed.some((r) => /npm test/.test(r))).toBe(false);
        expect(denied).toContain(h === 'claude-code' ? 'Bash(gh *)' : 'shell(gh:*)');
      });

      it('refuses a host that is not localhost or 127.0.0.1', () => {
        for (const host of ['evil.com', 'localhost:8787@evil.com', 'localhost:8787/x', '127.0.0.1.evil.com', 'localhost:99999x'])
          expect(() => run({ reviewer: { host, browser: false } }), host).toThrow(/host/);
        expect(() => run({ reviewer: { host: '127.0.0.1:3000', browser: false } })).not.toThrow();
      });
    });
  }

  it('claude-code denies web tools', () => {
    const { denied } = rules('claude-code', getAdapter('claude-code').headless('P', { cwd: '.', advisorEnabled: false, reviewer: REVIEWER }).args);
    for (const r of ['WebFetch', 'WebSearch']) expect(denied).toContain(r);
  });
});

describe('without reviewer the headless args are unchanged', () => {
  const variants: [string, Partial<HeadlessOpts>][] = [
    ['ci', { allowedBashPrefixes: ['npm test'], allowedShellPrefixes: ['npm test'], secretEnvVars: ['OPENROUTER_API_KEY'] }],
    ['local', { local: true, allowedBashPrefixes: ['npm test'], allowedShellPrefixes: ['npm test'], model: 'm' }],
    ['advisor', { advisorEnabled: true, maxTurns: 5, maxBudgetUsd: 2 }],
  ];
  for (const h of IMPLEMENTED_HARNESSES)
    for (const [name, o] of variants)
      it(`${h} ${name}`, () => {
        expect(getAdapter(h).headless('PROMPT', { cwd: '.', advisorEnabled: false, ...o })).toMatchSnapshot();
      });
});

describe('factory harness-args', () => {
  async function capture(argv: string[]): Promise<{ code: number; out: string; err: string }> {
    let out = '';
    let errText = '';
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation((s) => { out += String(s); return true; });
    const err = vi.spyOn(process.stderr, 'write').mockImplementation((s) => { errText += String(s); return true; });
    try {
      return { code: await main(argv), out, err: errText };
    } finally {
      spy.mockRestore();
      err.mockRestore();
    }
  }

  it('prints the reviewer command as JSON', async () => {
    const r = await capture(['harness-args', '--stage', 'ai-review', '--harness', 'claude-code', '--host', 'localhost:8787', '--browser', '--config', CONFIG]);
    expect(r.code).toBe(0);
    const v = JSON.parse(r.out) as { command: string; args: string[]; env: Record<string, string> };
    expect(v.command).toBe('claude');
    expect(v.args[v.args.indexOf('-p') + 1]).toBe('__FACTORY_PROMPT__');
    expect(rules('claude-code', v.args).allowed).toContain('Bash(node .factory/factory.mjs review http *)');
    expect(rules('claude-code', v.args).allowed.some((x) => /curl|npx/.test(x))).toBe(false);
    expect(typeof v.env).toBe('object');
  });

  it('takes a prompt and secret env names, and works without host or browser', async () => {
    const r = await capture(['harness-args', '--stage', 'ai-review', '--harness', 'claude-code', '--prompt', 'Review it', '--secret-env', 'LLM_KEY', '--config', CONFIG]);
    expect(r.code).toBe(0);
    const v = JSON.parse(r.out) as { command: string; args: string[] };
    expect(v.command).toBe('claude');
    expect(v.args[v.args.indexOf('-p') + 1]).toBe('Review it');
    expect(rules('claude-code', v.args).allowed).toContain('Bash(node .factory/factory.mjs review screenshot *)');
    expect((await capture(['harness-args', '--stage', 'ai-review', '--harness', 'claude-code', '--secret-env', 'bad name', '--config', CONFIG])).code).toBe(2);
  });

  it('prints the second look\'s command for --stage second-look', async () => {
    const base = ['--harness', 'claude-code', '--config', CONFIG];
    const review = JSON.parse((await capture(['harness-args', '--stage', 'ai-review', ...base])).out) as { command: string; args: string[]; env: unknown };
    const r = await capture(['harness-args', '--stage', 'second-look', ...base]);
    expect(r.code).toBe(0);
    const second = JSON.parse(r.out) as { command: string; args: string[]; env: unknown };
    expect(second.command).toBe(review.command);
    expect(second.env).toEqual(review.env);
    expect(review.env).toMatchObject({ CLAUDE_CODE_MAX_OUTPUT_TOKENS: '32000' });
    const i = second.args.indexOf('--max-budget-usd');
    expect(second.args[i + 1]).toBe('5');
    expect(second.args.map((x, k) => (k === i + 1 ? '' : x))).toEqual(review.args.map((x, k) => (k === i + 1 ? '' : x)));
  });

  it('refuses another stage, a harness that cannot limit the reviewer, and a bad host', async () => {
    const bad = await capture(['harness-args', '--stage', 'build', '--harness', 'claude-code', '--config', CONFIG]);
    expect(bad.code).toBe(2);
    expect(bad.err).toContain('--stage must be ai-review or second-look, not "build"');
    expect((await capture(['harness-args', '--stage', 'ai-review', '--harness', 'opencode', '--config', CONFIG])).code).not.toBe(0);
    expect((await capture(['harness-args', '--stage', 'ai-review', '--harness', 'copilot', '--config', CONFIG])).code).not.toBe(0);
    expect((await capture(['harness-args', '--stage', 'ai-review', '--harness', 'claude-code', '--host', 'evil.com', '--config', CONFIG])).code).not.toBe(0);
    expect((await capture(['harness-args', '--stage', 'ai-review', '--config', CONFIG])).code).toBe(2);
  });
});
