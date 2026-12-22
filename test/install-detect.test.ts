import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { stackCommandPrefixes } from '../src/ci/prefixes.js';
import type { FactoryConfig } from '../src/config/schema.js';
import { detectStack, TEST_COMMAND_UNSET, type DetectedStack } from '../src/install/detect.js';
import { MIN_NODE_TOOL, TOOL_VERSION_RE } from '../src/stack/tools.js';

const tmp = mkdtempSync(join(tmpdir(), 'factory-detect-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

/** A folder holding `files` (a name ending in `/` is a folder). */
function project(files: Record<string, string>): string {
  const d = mkdtempSync(join(tmp, 'p-'));
  for (const [name, text] of Object.entries(files)) {
    const p = join(d, name);
    if (name.endsWith('/')) mkdirSync(p, { recursive: true });
    else {
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, text);
    }
  }
  return d;
}

const PKG = '{"scripts":{"test":"x","build":"y"}}';
const PNPM = 'npx --yes pnpm@10';
const YARN = 'npx --yes corepack yarn';

type Row = [string, Record<string, string>, Omit<DetectedStack, 'also'>];
const ROWS: Row[] = [
  ['pnpm with TypeScript and a build script', { 'package.json': PKG, 'pnpm-lock.yaml': '', 'tsconfig.json': '{}' },
    { language: 'typescript', installCommand: `${PNPM} install --frozen-lockfile`, testCommand: `${PNPM} test`, buildCommand: `${PNPM} run build`, from: 'package.json and pnpm-lock.yaml' }],
  ['yarn 1', { 'package.json': PKG, 'yarn.lock': '' },
    { language: 'javascript', installCommand: 'yarn install --frozen-lockfile', testCommand: 'yarn test', buildCommand: 'yarn build', from: 'package.json and yarn.lock' }],
  ['yarn 1 named by packageManager', { 'package.json': '{"packageManager":"yarn@1.22.22"}', 'yarn.lock': '' },
    { language: 'javascript', installCommand: 'yarn install --frozen-lockfile', testCommand: 'yarn test', from: 'package.json and yarn.lock' }],
  ['yarn 4 goes through corepack', { 'package.json': '{"packageManager":"yarn@4.5.1+sha224.abc","scripts":{"build":"y"}}', 'yarn.lock': '' },
    { language: 'javascript', installCommand: `${YARN} install --immutable`, testCommand: `${YARN} test`, buildCommand: `${YARN} run build`, from: 'package.json and yarn.lock' }],
  ['npm with a lock file', { 'package.json': '{}', 'package-lock.json': '{}' },
    { language: 'javascript', installCommand: 'npm ci', testCommand: 'npm test', from: 'package.json and package-lock.json' }],
  ['npm without a lock file', { 'package.json': PKG, 'tsconfig.json': '{}' },
    { language: 'typescript', installCommand: 'npm install', testCommand: 'npm test', buildCommand: 'npm run build', from: 'package.json' }],
  ['poetry', { 'poetry.lock': '', 'pyproject.toml': '' }, { language: 'python', installCommand: 'pipx run poetry install', testCommand: 'pipx run poetry run pytest', from: 'poetry.lock' }],
  ['uv', { 'uv.lock': '', 'pyproject.toml': '' }, { language: 'python', installCommand: 'pipx run uv sync', testCommand: 'pipx run uv run pytest', from: 'uv.lock' }],
  ['requirements.txt', { 'requirements.txt': '' }, { language: 'python', installCommand: 'python3 -m pip install -r requirements.txt', testCommand: 'python3 -m pytest', from: 'requirements.txt' }],
  ...['requirements-dev.txt', 'dev-requirements.txt', 'requirements-test.txt'].map((dev): Row => [`requirements.txt with ${dev}`, { 'requirements.txt': '', [dev]: '' },
    { language: 'python', installCommand: `python3 -m pip install -r requirements.txt -r ${dev}`, testCommand: 'python3 -m pytest', from: `requirements.txt and ${dev}` }]),
  ['pyproject.toml', { 'pyproject.toml': '[project.optional-dependencies]\ndev = ["pytest"]\n' }, { language: 'python', installCommand: 'python3 -m pip install -e .', testCommand: 'python3 -m pytest', from: 'pyproject.toml' }],
  ['setup.py', { 'setup.py': 'tests_require=["pytest"]' }, { language: 'python', installCommand: 'python3 -m pip install -e .', testCommand: 'python3 -m pytest', from: 'setup.py' }],
  ['go', { 'go.mod': '' }, { language: 'go', installCommand: 'go mod download', testCommand: 'go test ./...', buildCommand: 'go build ./...', from: 'go.mod' }],
  ['rust', { 'Cargo.toml': '' }, { language: 'rust', installCommand: 'cargo fetch', testCommand: 'cargo test', buildCommand: 'cargo build', from: 'Cargo.toml' }],
  ['maven wrapper', { mvnw: '', 'pom.xml': '' }, { language: 'java', testCommand: 'sh mvnw -B test', from: 'mvnw' }],
  ['maven', { 'pom.xml': '' }, { language: 'java', testCommand: 'mvn -B test', from: 'pom.xml' }],
  ['gradle wrapper', { gradlew: '', 'build.gradle': '' }, { language: 'java', testCommand: 'sh gradlew test', from: 'gradlew' }],
  ['gradle', { 'build.gradle': '' }, { language: 'java', testCommand: 'gradle test', from: 'build.gradle' }],
  ['gradle kotlin', { 'build.gradle.kts': '' }, { language: 'java', testCommand: 'gradle test', from: 'build.gradle.kts' }],
  ['a solution', { 'App.sln': '' }, { language: 'csharp', installCommand: 'dotnet restore', testCommand: 'dotnet test', from: 'App.sln' }],
  ['an xml solution', { 'App.slnx': '' }, { language: 'csharp', installCommand: 'dotnet restore', testCommand: 'dotnet test', from: 'App.slnx' }],
  ['a C# project', { 'App.csproj': '' }, { language: 'csharp', installCommand: 'dotnet restore', testCommand: 'dotnet test', from: 'App.csproj' }],
  ['php', { 'composer.json': '{}' }, { language: 'php', installCommand: 'composer install --no-interaction', testCommand: 'composer test', from: 'composer.json' }],
];

describe('detectStack', () => {
  it.each(ROWS)('%s', (_name, files, expected) => {
    const found = detectStack(project(files));
    expect(found).toEqual({ ...expected, also: [] });
    // Every guessed command must be one the workflow accepts.
    expect(() => stackCommandPrefixes({ stack: found } as unknown as FactoryConfig)).not.toThrow();
  });

  it('Ruby cannot run on the runner: no commands are guessed, and the warning says why', () => {
    for (const files of [{ Gemfile: '', 'spec/': '' }, { Gemfile: '' }] as Record<string, string>[]) {
      const found = detectStack(project(files))!;
      expect(found).toEqual({ language: 'ruby', testCommand: TEST_COMMAND_UNSET, from: 'Gemfile', also: [], warning: expect.any(String) });
      expect(found.warning).toContain('has no Bundler');
      expect(found.warning).toContain('stack.tools does not cover Ruby yet');
    }
  });

  it('warns to add pytest when pyproject.toml or setup.py does not mention it', () => {
    for (const name of ['pyproject.toml', 'setup.py']) {
      const found = detectStack(project({ [name]: '' }))!;
      expect(found.installCommand).toBe('python3 -m pip install -e .');
      expect(found.warning, name).toContain('add pytest (and dev extras) to stack.installCommand');
    }
  });

  it('two project types: the first of the table wins and the others are named', () => {
    const found = detectStack(project({ 'package.json': '{}', 'pyproject.toml': '', 'pom.xml': '' }))!;
    expect(found.language).toBe('javascript');
    expect(found.also).toEqual(['pyproject.toml', 'pom.xml']);
  });

  it('nothing known: null; only the root folder is read', () => {
    expect(detectStack(project({}))).toBeNull();
    expect(detectStack(project({ 'app/package.json': '{}', 'README.md': '', '.nvmrc': '22' }))).toBeNull();
  });

  it('a marker that cannot be parsed or is over 1 MB still counts, without details', () => {
    expect(detectStack(project({ 'package.json': '{ nope' }))).toMatchObject({ testCommand: 'npm test', from: 'package.json' });
    const big = detectStack(project({ 'package.json': `{"scripts":{"build":"y"},"x":"${'a'.repeat(1_048_576)}"}` }))!;
    expect(big.testCommand).toBe('npm test');
    expect(big.buildCommand).toBeUndefined();
  });

  it('a symlink or a folder of a marker name is not a marker', () => {
    const real = project({ 'package.json': '{}' });
    const d = project({ 'pom.xml/': '' });
    symlinkSync(join(real, 'package.json'), join(d, 'package.json'));
    expect(detectStack(d)).toBeNull();
  });

  it('reads tools from .python-version, .nvmrc and .node-version', () => {
    expect(detectStack(project({ 'requirements.txt': '', '.python-version': '3.12\n' }))!.tools).toEqual({ python: '3.12' });
    expect(detectStack(project({ 'package.json': '{}', '.nvmrc': 'v22.11.0\n' }))!.tools).toEqual({ node: '22.11.0' });
    expect(detectStack(project({ 'package.json': '{}', '.node-version': '24.x' }))!.tools).toEqual({ node: '24.x' });
  });

  it('leaves a version out when it is not a plain version, or Node is below 22', () => {
    for (const nvmrc of ['lts/*', 'node', '20.11.0', 'v18', '22\n24']) {
      expect(detectStack(project({ 'package.json': '{}', '.nvmrc': nvmrc }))!.tools, nvmrc).toBeUndefined();
    }
    expect(detectStack(project({ 'go.mod': '', '.python-version': 'pypy3.10' }))!.tools).toBeUndefined();
  });

  it('exports the placeholder and the version rule', () => {
    expect(TEST_COMMAND_UNSET).toBe('factory-test-command-not-set');
    expect(MIN_NODE_TOOL).toBe(22);
    expect(TOOL_VERSION_RE.test('3.12')).toBe(true);
    expect(TOOL_VERSION_RE.test('3.12-dev')).toBe(false);
  });
});
