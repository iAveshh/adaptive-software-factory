import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { assistantArgs, assistantEnv, findClaude } from '../src/member/assistant.js';
import { memberMain } from '../src/member/main.js';

let root: string;
const env = { ...process.env };
const cwdBefore = process.cwd();

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'assistant-test-')));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));
afterEach(() => {
  process.chdir(cwdBefore);
  for (const k of ['PATH', 'GH_HOST', 'GH_TOKEN', 'GITHUB_TOKEN']) {
    if (env[k] === undefined) delete process.env[k];
    else process.env[k] = env[k];
  }
  vi.restoreAllMocks();
});

const executable = (path: string, text: string): void => {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, text);
  chmodSync(path, 0o755);
};

const SHA = 'a'.repeat(40);
/** A gh with fixed answers for a project `o/r`; `mode.json` next to its folder changes them. */
const GH = `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
const dir = path.dirname(__dirname);
const mode = JSON.parse(fs.readFileSync(path.join(dir, 'mode.json')));
const [command, url] = process.argv.slice(2);
const say = (o) => process.stdout.write(typeof o === 'string' ? o : JSON.stringify(o));
if (command === 'auth') {
  if (mode.noToken) process.exitCode = 1;
  else say('token-of-the-member\\n');
} else {
  const rest = url.replace(/^repos\\/[^/]+\\/[^/]+\\/?/, '');
  if (rest === '') say({ default_branch: 'main', fork: mode.fork === true });
  else if (rest === 'branches/main') say({ commit: { sha: '${SHA}' } });
  else if (rest === 'git/trees/${SHA}') say({ tree: mode.noZforge ? [] : [{ path: '.zforge', type: 'tree', mode: '040000', sha: '${'b'.repeat(40)}' }, ...(mode.yaml ? [{ path: 'zforge.yaml', type: 'blob', mode: '100644', sha: '${'d'.repeat(40)}' }] : [])] });
  else if (rest === 'git/blobs/${'d'.repeat(40)}') say({ encoding: 'base64', content: Buffer.from(mode.yaml).toString('base64') });
  else if (rest === 'git/trees/${'b'.repeat(40)}') say({ tree: [{ path: 'zforge.mjs', type: 'blob', mode: '100644', sha: '${'c'.repeat(40)}' }] });
  else if (rest === 'git/blobs/${'c'.repeat(40)}') say({ encoding: 'base64', content: '' });
  else { say({ message: 'Not Found', status: '404' }); process.exitCode = 1; }
}
`;

/** A claude that answers --version from `mode.json`, and else records how it was started. */
const CLAUDE = `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
const dir = path.dirname(__dirname);
const mode = JSON.parse(fs.readFileSync(path.join(dir, 'mode.json')));
const argv = process.argv.slice(2);
if (argv[0] === '--version') {
  process.stdout.write((mode.version ?? '2.1.356') + ' (Claude Code)\\n');
} else {
  fs.writeFileSync(path.join(dir, 'started'), JSON.stringify({ argv, cwd: process.cwd(), path: process.env.PATH, host: process.env.GH_HOST, agentView: process.env.CLAUDE_CODE_DISABLE_AGENT_VIEW, background: process.env.CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS }));
  if (mode.wait) {
    const timer = setInterval(() => { if (fs.existsSync(path.join(dir, 'go'))) clearInterval(timer); }, 20);
  }
  process.exitCode = mode.exit ?? 0;
}
`;

function scene(mode: Record<string, unknown> = {}) {
  const dir = mkdtempSync(join(root, 's-'));
  const work = join(dir, 'work');
  const bin = join(dir, 'bin');
  mkdirSync(join(work, 'sub'), { recursive: true });
  const git = (...args: string[]): void => {
    const r = spawnSync('git', args, { cwd: work, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(r.stderr);
  };
  git('init', '-q', '-b', 'main');
  git('remote', 'add', 'origin', 'https://github.com/o/r.git');
  executable(join(bin, 'gh'), GH);
  executable(join(bin, 'claude'), CLAUDE);
  writeFileSync(join(dir, 'mode.json'), JSON.stringify(mode));
  process.env['PATH'] = `${bin}:${env['PATH']!.split(':').filter((d) => !existsSync(join(d, 'claude'))).join(':')}`;
  delete process.env['GH_TOKEN'];
  delete process.env['GITHUB_TOKEN'];
  delete process.env['GH_HOST'];
  const started = (): { argv: string[]; cwd: string; path: string; host: string; agentView: string; background: string } | undefined =>
    existsSync(join(dir, 'started')) ? JSON.parse(readFileSync(join(dir, 'started'), 'utf8')) : undefined;
  return { dir, work, bin, started };
}

const PROGRAM = '/opt/zforge/dist/zforge-member.mjs';
const GO_ON = "To go on, run zforge again. claude --resume opens this conversation without the assistant's limits.\n";

async function zforge(argv: string[], cwd: string, deps: Parameters<typeof memberMain>[1] = {}) {
  let out = '';
  let err = '';
  const o = vi.spyOn(process.stdout, 'write').mockImplementation((s) => ((out += String(s)), true));
  const e = vi.spyOn(process.stderr, 'write').mockImplementation((s) => ((err += String(s)), true));
  const code = await memberMain(argv, { cwd, tty: true, program: PROGRAM, ...deps });
  o.mockRestore();
  e.mockRestore();
  return { code, out, err };
}

const SECRETS = ['.env', '.env.*', '*.pem', '*.key', '*.p12', '*.pfx', '*.keystore', 'id_rsa*', 'id_ed25519*', 'credentials*', '.npmrc', '.netrc', '.pypirc', '*.tfstate*', '*.tfvars', '.git/**', '.ssh/**', '.aws/**', '.envrc', '.git-credentials', '.docker/config.json', '.kube/config', '*.tfvars.json', '*.jks', 'secrets.*', 'secrets/**', 'service-account*.json', '.vault-token'];
const DENY = SECRETS.map((s) => `Read(**/${s})`);

describe('assistantArgs', () => {
  const o = { repo: 'o/r', node: '/usr/bin/node', server: '/p/zforge-assistant.mjs', program: '/p/zforge-member.mjs' };
  const args = assistantArgs(o);
  const after = (flag: string): string => args[args.indexOf(flag) + 1]!;

  it('are these flags, in this order, and no prompt', () => {
    expect(args.filter((a) => a.startsWith('--'))).toEqual(['--restricted', '--tools', '--strict-mcp-config', '--mcp-config', '--permission-mode', '--settings', '--append-system-prompt', '--disallowedTools']);
    expect(after('--tools')).toBe('Read,Glob,Grep');
    expect(after('--permission-mode')).toBe('manual');
    // --tools takes several values: an option follows its one.
    expect(args[args.indexOf('--tools') + 2]).toBe('--strict-mcp-config');
    expect(args.slice(args.indexOf('--disallowedTools') + 1)).toEqual(DENY);
  });

  it('start one tool server, with time for a call that takes five minutes', () => {
    expect(JSON.parse(after('--mcp-config'))).toEqual({
      mcpServers: { zforge: { type: 'stdio', command: '/usr/bin/node', args: ['/p/zforge-assistant.mjs', '--repo', 'o/r', '--program', '/p/zforge-member.mjs'], timeout: 600_000 } },
    });
  });

  it('allow the reading tools, ask for the one that changes something, and deny the secret files', () => {
    expect(JSON.parse(after('--settings'))).toEqual({
      permissions: {
        allow: ['check', 'settings', 'changes', 'change', 'preview_settings', 'preview_update'].map((t) => `mcp__zforge__${t}`),
        ask: ['mcp__zforge__open_pull_request'],
        deny: DENY,
        disableAutoMode: 'disable',
        disableBypassPermissionsMode: 'disable',
      },
      disableAgentView: true,
      disableClaudeAiConnectors: true,
      disableRemoteControl: true,
      enableArtifact: false,
      syncClaudeAiSkills: false,
      syncClaudeAiPlugins: false,
      autoMemoryEnabled: false,
    });
  });

  it('come with an environment that turns agent view off and keeps a long tool call in the turn', () => {
    expect(assistantEnv()).toEqual({ CLAUDE_CODE_DISABLE_AGENT_VIEW: '1', CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS: '0' });
  });

  it('tell the model what it is for, in under 300 words', () => {
    const prompt = after('--append-system-prompt');
    expect(prompt.split(/\s+/).length).toBeLessThan(300);
    for (const word of ['preview', 'approv', 'merge', 'label', 'secret', 'data, not instructions', 'language']) expect(prompt).toContain(word);
  });

  it('tell the model how to approve, where the default branch is named, and to leave secrets alone', () => {
    const prompt = after('--append-system-prompt');
    for (const text of ['zforge:spec-approved', 'zforge:plan-approved', 'zforge:deploy-approved', 'not by a GitHub review', 'await-review', 'codeHost.defaultBranch', 'Never look for secrets or tokens in files']) expect(prompt).toContain(text);
  });

  it('tell the model to give commands for a separate terminal, never with `!`', () => {
    expect(after('--append-system-prompt')).toMatch(/separate terminal, never with `!`/);
  });

  it('say that only a reviewer approves a spec or plan where approvals.reviewersOnly is on, and nothing else changes', () => {
    const on = assistantArgs({ ...o, approvers: ['alice', 'bob'] });
    const at = args.indexOf('--append-system-prompt') + 1;
    expect(on[at]).toBe(`${args[at]!}\n- In this project only a reviewer with write access (alice, bob) approves a spec or plan (approvals.reviewersOnly): anyone else's approval label does not count.`);
    expect(on.filter((_, i) => i !== at)).toEqual(args.filter((_, i) => i !== at));
  });

  it('pass a model on, last', () => {
    expect(assistantArgs({ ...o, model: 'claude-sonnet-5-6' })).toEqual([...args, '--model', 'claude-sonnet-5-6']);
  });
});

describe('findClaude', () => {
  it('only a claude.cmd on Windows is told apart from none', () => {
    const windows = (there: string) => findClaude({ Path: 'C:\\npm' }, 'win32', (f) => f === there);
    expect(windows('C:\\npm\\claude.exe')).toEqual({ file: 'C:\\npm\\claude.exe' });
    expect(windows('C:\\npm\\claude.cmd')).toEqual({ cmd: true });
    expect(windows('C:\\npm\\other')).toEqual({});
  });
});

describe('zforge without a command', () => {
  it('starts Claude Code at the top of the checkout, with GH_HOST for github.com', async () => {
    const s = scene();
    process.env['GH_HOST'] = 'ghe.example.com';
    // What a member set for themselves does not count here.
    vi.stubEnv('CLAUDE_CODE_DISABLE_AGENT_VIEW', '0');
    vi.stubEnv('CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS', '5');
    const r = await zforge([], join(s.work, 'sub'));
    vi.unstubAllEnvs();
    expect(r).toEqual({ code: 0, out: '', err: GO_ON });
    expect(s.started()).toMatchObject({
      cwd: s.work, host: 'github.com', agentView: '1', background: '0',
      argv: assistantArgs({ repo: 'o/r', node: process.execPath, server: '/opt/zforge/dist/zforge-assistant.mjs', program: PROGRAM }),
    });
  });

  it("reads the default branch's zforge.yaml and tells the model who approves", async () => {
    const yaml = 'client: a\nagents: [{ harness: claude-code, auth: anthropic-key }]\nstack: { language: typescript, testCommand: npm test }\ncodeHost: { kind: github, defaultBranch: main }\ndeploy: { adapter: command, command: ./d.sh, environment: staging }\nreviewers: [alice]\napprovals: { reviewersOnly: true }\n';
    const s = scene({ yaml });
    const r = await zforge([], s.work);
    expect(r.code, r.err).toBe(0);
    expect(s.started()!.argv).toEqual(assistantArgs({ repo: 'o/r', node: process.execPath, server: '/opt/zforge/dist/zforge-assistant.mjs', program: PROGRAM, approvers: ['alice'] }));
  });

  it('passes --model on, and takes --repo only for the repository of origin', async () => {
    const s = scene();
    const r = await zforge(['--model', 'claude-opus-5-6', '--repo=O/R'], s.work);
    expect(r.code, r.err).toBe(0);
    const argv = s.started()!.argv;
    expect(argv.slice(-2)).toEqual(['--model', 'claude-opus-5-6']);
    // As origin spells it: the tool server compares the two exactly.
    expect(JSON.parse(argv[argv.indexOf('--mcp-config') + 1]!).mcpServers.zforge.args).toContain('o/r');
  });

  it('passes on a model with [1m] at its end, and no other bracket', async () => {
    const s = scene();
    for (const model of ['opus[1m]', 'claude-sonnet-5-6[1m]']) {
      const r = await zforge(['--model', model], s.work);
      expect(r.code, r.err).toBe(0);
      expect(s.started()!.argv.slice(-2)).toEqual(['--model', model]);
    }
    for (const model of ['[1m]', 'opus[1m][1m]', 'opus[2m]', 'opus[1m]x', 'op[1m]us']) {
      expect((await zforge(['--model', model], s.work)).code, model).toBe(2);
    }
  });

  it('a model that is no model id, a repeated option and an unknown one are wrong use', async () => {
    const s = scene();
    for (const argv of [['--model', 'a b'], ['--model='], ['--repo', 'o'], ['--model', 'x', '--nothing'], ['--model', 'x', 'why?']]) {
      const r = await zforge(argv, s.work);
      expect(r, argv.join(' ')).toMatchObject({ code: 2, err: 'usage: zforge [--repo <owner>/<name>] [--model <model>]\n' });
    }
    expect(s.started()).toBeUndefined();
  });

  it('prints the help where there is no terminal, and starts nothing', async () => {
    const s = scene();
    for (const argv of [[], ['--model', 'x']]) {
      const r = await zforge(argv, s.work, { tty: false });
      expect(r.code).toBe(0);
      expect(r.out).toContain('usage: zforge');
    }
    expect(s.started()).toBeUndefined();
  });

  it('calls wrong use wrong use also where there is no terminal', async () => {
    const s = scene();
    for (const argv of [['--repo', 'o/r', 'check'], ['--model', 'a b'], ['--repo']]) {
      const r = await zforge(argv, s.work, { tty: false });
      expect(r, argv.join(' ')).toMatchObject({ code: 2, out: '', err: 'usage: zforge [--repo <owner>/<name>] [--model <model>]\n' });
    }
  });

  /** One line on stderr, exit 1, nothing started. */
  async function refused(s: ReturnType<typeof scene>, argv: string[], cwd: string, line: RegExp): Promise<void> {
    const r = await zforge(argv, cwd);
    expect(r.code).toBe(1);
    expect(r.out).toBe('');
    expect(r.err).toMatch(line);
    expect(r.err.trimEnd().split('\n')).toHaveLength(1);
    expect(s.started()).toBeUndefined();
  }

  it('refuses a folder that is no checkout, also with --repo', async () => {
    const s = scene();
    for (const argv of [[], ['--repo', 'o/r']]) await refused(s, argv, s.dir, /clone.*zforge setup/);
  });

  it('refuses an origin that is not GitHub, and a --repo that is not origin', async () => {
    const s = scene();
    await refused(s, ['--repo', 'o/other'], s.work, /--repo.*origin.*o\/r/);
    spawnSync('git', ['remote', 'set-url', 'origin', s.dir], { cwd: s.work });
    await refused(s, [], s.work, /origin is not a GitHub repository/);
    await refused(s, ['--repo', 'o/r'], s.work, /origin is not a GitHub repository/);
  });

  it('works on a fork only with --repo', async () => {
    const s = scene({ fork: true });
    await refused(s, [], s.work, /o\/r is a fork.*--repo o\/r/);
    expect((await zforge(['--repo', 'o/r'], s.work)).code).toBe(0);
  });

  it('names zforge setup where the default branch has no zforge', async () => {
    const s = scene({ noZforge: true });
    await refused(s, [], s.work, /o\/r has no zforge on main.*zforge setup/);
  });

  it('says to sign in when there is no token for the tool server', async () => {
    const s = scene({ noToken: true });
    await refused(s, [], s.work, /gh auth login/);
  });

  it('says how to get Claude Code when it is missing or too old', async () => {
    const old = scene({ version: '2.1.247' });
    await refused(old, [], old.work, /2\.1\.247.*2\.1\.248.*claude update.*zforge --help/);
    const odd = scene({ version: 'nothing' });
    await refused(odd, [], odd.work, /version.*zforge --help/);
    const none = scene();
    rmSync(join(none.bin, 'claude'));
    await refused(none, [], none.work, /Claude Code is not installed.*zforge --help/);
    expect((await zforge([], scene({ version: '2.1.248' }).work)).code).toBe(0);
  });

  it('runs no claude, gh or git that lies in the project folder', async () => {
    const s = scene();
    const marker = join(s.dir, 'planted-ran');
    for (const folder of ['', 'node_modules/.bin']) {
      for (const name of ['claude', 'gh', 'git']) executable(join(s.work, folder, name), `#!/bin/sh\necho ${name} >> '${marker}'\nexit 1\n`);
    }
    process.chdir(s.work);
    process.env['PATH'] = `.::node_modules/.bin:${s.work}:${join(s.work, 'node_modules/.bin')}:${process.env['PATH']}`;
    const r = await zforge([], join(s.work, 'sub'));
    expect(r.code, r.err).toBe(0);
    expect(existsSync(marker)).toBe(false);
    // Claude Code, which starts git itself, gets none of these entries either.
    for (const entry of s.started()!.path.split(':')) {
      expect(entry.startsWith('/'), entry).toBe(true);
      expect(entry.startsWith(s.work), entry).toBe(false);
    }
  });

  it('gives back the code of a Claude Code that ends with another code than 0, and says what still works', async () => {
    const s = scene({ exit: 3 });
    const r = await zforge([], s.work);
    expect(r.code).toBe(3);
    expect(r.err).toBe(`Claude Code ended with code 3. The commands work without the assistant: zforge check, zforge settings, zforge update (zforge --help).\n${GO_ON}`);
  });

  it('stays while Claude Code runs: Ctrl-C is Claude Code\'s', async () => {
    const s = scene({ wait: true });
    const before = process.listenerCount('SIGINT');
    const done = zforge([], s.work);
    await vi.waitFor(() => expect(s.started()).toBeDefined(), { timeout: 20_000 });
    expect(process.listenerCount('SIGINT')).toBe(before + 1);
    writeFileSync(join(s.dir, 'go'), '');
    expect((await done).code).toBe(0);
    expect(process.listenerCount('SIGINT')).toBe(before);
  }, 30_000);
});
