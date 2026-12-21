import { lstatSync, readdirSync, readFileSync, type Stats } from 'node:fs';
import { join } from 'node:path';
import { MIN_NODE_TOOL, TOOL_VERSION_RE } from '../stack/tools.js';

/** What the installer guessed from the files at the root of the project. */
export interface DetectedStack {
  language: string;
  testCommand: string;
  installCommand?: string;
  buildCommand?: string;
  tools?: { node?: string; python?: string };
  /** The marker files the commands come from. */
  from: string;
  /** Markers of other project types, also found. */
  also: string[];
}

/** Scaffolded as the test command when no project type is found; validate-config refuses it. */
export const TEST_COMMAND_UNSET = 'factory-test-command-not-set';

const MAX_BYTES = 1024 * 1024;
const PNPM = 'npx --yes pnpm@10';

type Commands = Omit<DetectedStack, 'tools' | 'also'>;

/** Root folder only. Symlinks are never followed: a marker is a regular file. */
export function detectStack(root: string): DetectedStack | null {
  const stat = (name: string): Stats | undefined => {
    try {
      return lstatSync(join(root, name));
    } catch {
      return undefined;
    }
  };
  const has = (name: string): boolean => stat(name)?.isFile() === true;
  /** The text of a regular file of at most 1 MB; otherwise undefined. */
  const text = (name: string): string | undefined => {
    const st = stat(name);
    if (!st?.isFile() || st.size > MAX_BYTES) return undefined;
    try {
      return readFileSync(join(root, name), 'utf8');
    } catch {
      return undefined;
    }
  };
  const names = readdirSync(root).sort();
  const first = (...files: string[]): string | undefined => files.find(has);
  const simple = (from: string | undefined, language: string, testCommand: string, installCommand?: string, buildCommand?: string): Commands | undefined =>
    from === undefined ? undefined : { language, testCommand, from, ...(installCommand !== undefined && { installCommand }), ...(buildCommand !== undefined && { buildCommand }) };

  const node = (): Commands | undefined => {
    if (!has('package.json')) return undefined;
    let script = false;
    try {
      const pkg = JSON.parse(text('package.json') ?? '') as { scripts?: { build?: unknown } } | null;
      script = typeof pkg?.scripts?.build === 'string';
    } catch {
      /* present, without details */
    }
    const language = has('tsconfig.json') ? 'typescript' : 'javascript';
    const of = (lock: string | undefined, run: string, install: string, build: string): Commands => ({
      language, testCommand: `${run} test`, installCommand: install, ...(script && { buildCommand: build }),
      from: lock === undefined ? 'package.json' : `package.json and ${lock}`,
    });
    if (has('pnpm-lock.yaml')) return of('pnpm-lock.yaml', PNPM, `${PNPM} install --frozen-lockfile`, `${PNPM} run build`);
    if (has('yarn.lock')) return of('yarn.lock', 'yarn', 'yarn install --frozen-lockfile', 'yarn build');
    const lock = first('package-lock.json');
    return of(lock, 'npm', lock === undefined ? 'npm install' : 'npm ci', 'npm run build');
  };

  // One entry per project type, in the order that decides which one wins.
  const found = [
    node(),
    simple(first('poetry.lock'), 'python', 'poetry run pytest', 'poetry install')
      ?? simple(first('uv.lock'), 'python', 'uv run pytest', 'uv sync')
      ?? simple(first('requirements.txt'), 'python', 'python3 -m pytest', 'python3 -m pip install -r requirements.txt')
      ?? simple(first('pyproject.toml', 'setup.py'), 'python', 'python3 -m pytest', 'python3 -m pip install .'),
    simple(first('go.mod'), 'go', 'go test ./...', 'go mod download', 'go build ./...'),
    simple(first('Cargo.toml'), 'rust', 'cargo test', 'cargo fetch', 'cargo build'),
    simple(first('mvnw'), 'java', 'sh mvnw -B test') ?? simple(first('pom.xml'), 'java', 'mvn -B test'),
    simple(first('gradlew'), 'java', 'sh gradlew test') ?? simple(first('build.gradle', 'build.gradle.kts'), 'java', 'gradle test'),
    simple(names.find((n) => /\.(sln|slnx|csproj)$/.test(n) && has(n)), 'csharp', 'dotnet test', 'dotnet restore'),
    simple(first('Gemfile'), 'ruby', stat('spec')?.isDirectory() ? 'bundle exec rspec' : 'bundle exec rake test', 'bundle install'),
    simple(first('composer.json'), 'php', 'composer test', 'composer install --no-interaction'),
  ].filter((c): c is Commands => c !== undefined);
  const [chosen, ...others] = found;
  if (chosen === undefined) return null;

  const version = (...files: string[]): string | undefined => {
    for (const f of files) {
      const v = text(f)?.trim().replace(/^v/, '');
      if (v !== undefined && TOOL_VERSION_RE.test(v)) return v;
    }
    return undefined;
  };
  const nodeVersion = version('.nvmrc', '.node-version');
  const python = version('.python-version');
  const tools = {
    ...(nodeVersion !== undefined && Number(nodeVersion.split('.')[0]) >= MIN_NODE_TOOL && { node: nodeVersion }),
    ...(python !== undefined && { python }),
  };
  return { ...chosen, ...(Object.keys(tools).length > 0 && { tools }), also: others.map((c) => c.from) };
}
