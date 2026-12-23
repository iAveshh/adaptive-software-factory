// The old name (before 2.0.0) must not come back. History keeps it (docs/superpowers/specs/2026-12-23-zenith-forge-rename-design.md,
// section 3); everything else must not hold it, and neither must what an install writes.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { parse } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { installZforge } from '../src/install/install.js';
import { freshRegistry, today } from './helpers/fresh-fixture.js';

const OLD = /factory|factories/i;

/** History, which says what was run under the old name; and this file, which names it. */
const UNTOUCHED = ['docs/superpowers/', 'docs/decisions.md', 'docs/harness-research/', 'acceptance/', 'test/bench/review/set/', 'test/old-name.test.ts'];
/** Until the projects are moved (plan, Task 6): the one-time script reads the old names. */
const MOVE = ['scripts/move-project.mjs', 'test/move-project.test.ts', 'test/fixtures/move-project/'];

/** The only places the old name may stand: exact strings, each with its reason. `files` limits a string to those files. */
const EXCEPTIONS: { text: string; files?: string[]; reason: string }[] = [
  { text: "join(o.appDir, 'factory.yaml')", files: ['test/bench/review/run-case.ts'], reason: "reads the frozen set's app, which keeps its file name: a changed file changes the set's hash" },
  { text: 'set/app/factory.yaml', files: ['test/bench/review/run-case.ts', 'test/bench-review-path.test.ts'], reason: "the path of that file in the frozen set" },
  { text: '2026-12-09-adaptive-software-factory-design.md', reason: 'the name of a history file' },
  { text: '2026-12-09-adaptive-software-factory-phase1.md', reason: 'the name of a history file' },
  ...['npm uninstall -g adaptive-software-factory', 'Its `factory update` does not lead here', 'The old `factory update` does not lead here'].map((text) => ({ text, files: ['README.md', 'CHANGELOG.md'], reason: 'tells people how to leave the old package' })),
  ...['factory-trial-pastebin', 'factory-trial-python', 'factory-bench', 'factory-acceptance-opencode', 'factory-acceptance-env', 'factory-acceptance'].map((text) => ({ text, reason: 'another repository of ours, under this name until Task 6' })),
];

const inScope = (path: string): boolean => ![...UNTOUCHED, ...MOVE].some((p) => (p.endsWith('/') ? path.startsWith(p) : path === p));
const tracked = (): string[] => spawnSync('git', ['ls-files', '-z'], { encoding: 'utf8', maxBuffer: 1 << 26 }).stdout.split('\0').filter((p) => p !== '' && inScope(p));

/** A file's text as far as it is checked: CHANGELOG.md down to the last release under the old name, without the exceptions. */
function checked(path: string, text: string): string {
  let t = text;
  if (path === 'CHANGELOG.md') {
    const end = t.indexOf('\n## 1.4.0');
    expect(end, 'CHANGELOG.md has a section 1.4.0').toBeGreaterThan(0);
    t = t.slice(0, end);
  }
  for (const e of EXCEPTIONS) if (e.files === undefined || e.files.includes(path)) t = t.replaceAll(e.text, '');
  return t;
}

const hits = (name: string, text: string, pattern: RegExp): string[] => text.split('\n').flatMap((l, i) => (pattern.test(l) ? [`${name}:${i + 1}: ${l.trim().slice(0, 160)}`] : []));

describe('the old name', () => {
  it('no path holds the old name', () => {
    const paths = tracked();
    expect(paths.length).toBeGreaterThan(400);
    expect(paths.filter((p) => OLD.test(checked(p === 'CHANGELOG.md' ? '' : p, p)))).toEqual([]);
  });

  it('no text holds the old name', () => {
    expect(tracked().flatMap((p) => hits(p, checked(p, readFileSync(p, 'utf8')), OLD))).toEqual([]);
  });
});

describe('the old name in an install', () => {
  let tmp: string;
  let cli: string;
  let registry: string;

  beforeAll(() => {
    tmp = mkdtempSync(join(tmpdir(), 'old-name-'));
    cli = join(tmp, 'cli.mjs');
    const r = spawnSync(process.execPath, [resolve('scripts/bundle.mjs'), cli], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`bundle failed: ${r.stderr}`);
    registry = freshRegistry(tmp);
  }, 120_000);
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));

  const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.name === '.git' ? [] : e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));

  /** A first install, then the settings as a person would add them, then the install that writes what they ask for. */
  function installed(harness: 'claude-code' | 'copilot'): string {
    const d = mkdtempSync(join(tmp, `${harness}-`));
    spawnSync('git', ['init', '-q', d]);
    const options = { target: d, harness, client: 'acme', cliPath: cli, registryPath: registry, owner: '@acme/security', defaultBranch: 'main' };
    installZforge(options);
    const config = join(d, 'zforge.yaml');
    const cfg = parse(readFileSync(config, 'utf8')) as Record<string, unknown>;
    const digest = `sha256:${'a'.repeat(64)}`;
    // copilot cannot run the AI reviewer, so there it stays off.
    if (harness === 'claude-code') cfg['aiReview'] = { enabled: true, secondLook: { enabled: true } };
    cfg['ci'] = { enabled: true };
    cfg['jira'] = { projectKey: 'ABC', tickets: true, site: 'acme.atlassian.net' };
    cfg['localHarnesses'] = [harness];
    if (harness === 'copilot') (cfg['agents'] as { version?: string }[])[0]!.version = '1.2.3';
    cfg['environments'] = { resources: { db: { local: { pack: 'container@1', image: `postgres:16.4@${digest}`, port: 5432, outputs: { url: 'postgres://localhost:{port}/postgres' } } } } };
    cfg['thirdParty'] = [...(cfg['thirdParty'] as unknown[]), { name: 'image:postgres', version: digest, license: 'PostgreSQL', reviewedAt: today(), source: 'https://hub.docker.com/_/postgres' }];
    writeFileSync(config, JSON.stringify(cfg));
    installZforge(options);
    return d;
  }

  it('an install holds the old name nowhere', () => {
    for (const harness of ['claude-code', 'copilot'] as const) {
      const d = installed(harness);
      const files = walk(d).map((p) => relative(d, p));
      expect(files.length).toBeGreaterThan(15);
      expect(files.filter((p) => OLD.test(p))).toEqual([]);
      expect(files.flatMap((p) => {
        const text = readFileSync(join(d, p), 'utf8');
        if (p !== '.zforge/zforge.mjs') return hits(`${harness} ${p}`, text, OLD);
        // The bundle holds zod's own `factory` variables: only what is a name of ours, outside the parts from node_modules.
        const ours = text.split(/^(?=\/\/ \S+\.[cm]?[jt]sx?$)/m).filter((part) => !part.startsWith('// node_modules/')).join('');
        return hits(`${harness} ${p}`, ours, /FACTORY_|Factory-|factory[:/-]|factory\.yaml|\.factory|\/factory/);
      })).toEqual([]);
    }
  });
});
