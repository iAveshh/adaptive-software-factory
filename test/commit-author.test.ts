// Commits with the project's GitHub App: the author is the App's, the committer stays zforge-bot.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { commitIdentityFrom } from '../src/cli/context.js';
import { bareGit } from '../src/git/branch-update.js';

const BOT = 'zforge-bot <zforge-bot@zforge.invalid>';
const APP_AUTHOR = 'zforge-acme[bot] <4242+zforge-acme[bot]@users.noreply.github.com>';
const APP = 'github:\n  app:\n    enabled: true\n    slug: zforge-acme\n    clientId: Iv23liAbCdEf\n    botId: 4242\n';
const YAML = (app: string): string => `client: c\nharness: claude-code\nstack: { language: ts, testCommand: t, installCommand: i }\ncodeHost: { kind: github, defaultBranch: main }\ndeploy: { adapter: command, command: echo, environment: staging }\nnetwork: { mode: report }\n${app}`;

const dirs: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A commit made as zforge's own commands make one, with the config at `path`; "author | committer". */
async function commit(values: Record<string, unknown>): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), 'zforge-author-'));
  dirs.push(dir);
  execFileSync('git', ['init', '-q', '--bare', dir]);
  const id = commitIdentityFrom(values);
  const git = bareGit(dir, id.committer, id.author);
  const tree = (await git(['hash-object', '-t', 'tree', '-w', '--stdin'])).stdout.trim() || '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
  const c = (await git(['commit-tree', tree, '-m', 'x'])).stdout.trim();
  return (await git(['log', '-1', '--format=%an <%ae> | %cn <%ce>', c])).stdout.trim();
}

function file(text: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'zforge-cfg-'));
  dirs.push(dir);
  writeFileSync(join(dir, 'zforge.yaml'), text);
  return join(dir, 'zforge.yaml');
}

describe('the author of the commits zforge makes itself', () => {
  it('is the App, from --config or ZFORGE_CONFIG; the committer is zforge-bot', async () => {
    expect(await commit({ config: file(YAML(APP)) })).toBe(`${APP_AUTHOR} | ${BOT}`);
    vi.stubEnv('ZFORGE_CONFIG', file(YAML(APP)));
    expect(await commit({})).toBe(`${APP_AUTHOR} | ${BOT}`);
  });
  it('is zforge-bot without an App, with it off, and with no config that can be read', async () => {
    for (const path of [file(YAML('')), file(YAML(APP.replace('enabled: true', 'enabled: false'))), '/nonexistent/zforge.yaml']) {
      expect(await commit({ config: path })).toBe(`${BOT} | ${BOT}`);
    }
    vi.stubEnv('ZFORGE_CONFIG', '');
    expect(await commit({})).toBe(`${BOT} | ${BOT}`);
  });
});
