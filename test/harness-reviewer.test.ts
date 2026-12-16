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

const CURL_ALLOW: Record<string, string> = {
  'claude-code': 'Bash(curl http://localhost:8787*)',
  copilot: 'shell(curl http://localhost:8787:*)',
};

const LIMITED = IMPLEMENTED_HARNESSES.filter((h) => reviewerCanLimitHttp(h));

describe('reviewer allowance', () => {
  it('opencode cannot limit the reviewer (OpenCode support is being removed)', () => {
    expect(LIMITED).toEqual(['claude-code', 'copilot']);
  });

  for (const h of LIMITED) {
    describe(h, () => {
      const run = (o: Partial<HeadlessOpts> = {}) => getAdapter(h).headless('P', { cwd: '.', advisorEnabled: false, ...o });

      it('allows curl to the ready host only, and no unscoped edit or write', () => {
        const { allowed, denied } = rules(h, run({ reviewer: REVIEWER }).args);
        expect(allowed).toContain(CURL_ALLOW[h]);
        expect(allowed.filter((r) => /curl/.test(r))).toEqual([CURL_ALLOW[h]]);
        // Only the review output folder may be written.
        for (const r of allowed) {
          if (/^(Edit|Write|NotebookEdit|write)\b/.test(r)) expect(r, r).toMatch(/^(Edit|Write|write)\((\.\/)?factory-work\/review\//);
        }
        expect(allowed).not.toContain('Edit');
        expect(allowed).not.toContain('Write');
        expect(allowed).not.toContain('write');
        expect(allowed.some((r) => /git (add|commit|push|checkout|switch|branch)/.test(r))).toBe(false);
        expect(allowed.some((r) => /\bgh\b/.test(r))).toBe(false);
        expect(denied).toContain(h === 'claude-code' ? 'Bash(gh *)' : 'shell(gh:*)');
        expect(denied).toContain(h === 'claude-code' ? 'Bash(git push*)' : 'shell(git push:*)');
      });

      it('allows read tools, git diff and git show, and the browser commands only with browser', () => {
        const { allowed } = rules(h, run({ reviewer: REVIEWER }).args);
        const want = h === 'claude-code'
          ? ['Read', 'Glob', 'Grep', 'Bash(git diff*)', 'Bash(git show*)', 'Bash(npx --no-install playwright screenshot*)', 'Bash(npx --no-install playwright pdf*)']
          : ['read', 'shell(git diff:*)', 'shell(git show:*)', 'shell(npx --no-install playwright screenshot:*)', 'shell(npx --no-install playwright pdf:*)'];
        for (const r of want) expect(allowed).toContain(r);
        const plain = rules(h, run({ reviewer: { browser: false } }).args);
        expect(plain.allowed.some((r) => /playwright|curl/.test(r))).toBe(false);
        // Without a host, curl is denied outright.
        expect(plain.denied).toContain(h === 'claude-code' ? 'Bash(curl *)' : 'shell(curl:*)');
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

  it('claude-code denies curl tricks that leave the host (userinfo, a second URL, writing a file)', () => {
    const { denied } = rules('claude-code', getAdapter('claude-code').headless('P', { cwd: '.', advisorEnabled: false, reviewer: REVIEWER }).args);
    for (const r of ['Bash(curl *@*)', 'Bash(curl *://*://*)', 'Bash(curl * -o*)', 'Bash(curl * --output*)', 'WebFetch', 'WebSearch', 'Bash(wget *)'])
      expect(denied).toContain(r);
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
  async function capture(argv: string[]): Promise<{ code: number; out: string }> {
    let out = '';
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation((s) => { out += String(s); return true; });
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      return { code: await main(argv), out };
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
    expect(rules('claude-code', v.args).allowed).toContain('Bash(curl http://localhost:8787*)');
    expect(rules('claude-code', v.args).allowed).toContain('Bash(npx --no-install playwright screenshot*)');
    expect(typeof v.env).toBe('object');
  });

  it('takes a prompt and works without host or browser', async () => {
    const r = await capture(['harness-args', '--stage', 'ai-review', '--harness', 'copilot', '--prompt', 'Review it', '--config', CONFIG]);
    expect(r.code).toBe(0);
    const v = JSON.parse(r.out) as { command: string; args: string[] };
    expect(v.command).toBe('copilot');
    expect(v.args[v.args.indexOf('-p') + 1]).toBe('Review it');
    expect(rules('copilot', v.args).allowed.some((x) => /curl|playwright/.test(x))).toBe(false);
  });

  it('refuses another stage, a harness that cannot limit the reviewer, and a bad host', async () => {
    expect((await capture(['harness-args', '--stage', 'build', '--harness', 'claude-code', '--config', CONFIG])).code).toBe(2);
    expect((await capture(['harness-args', '--stage', 'ai-review', '--harness', 'opencode', '--config', CONFIG])).code).not.toBe(0);
    expect((await capture(['harness-args', '--stage', 'ai-review', '--harness', 'claude-code', '--host', 'evil.com', '--config', CONFIG])).code).not.toBe(0);
    expect((await capture(['harness-args', '--stage', 'ai-review', '--config', CONFIG])).code).toBe(2);
  });
});
