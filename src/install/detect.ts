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
  /** What the person must still do before these commands work. */
  warning?: string;
}

/** Scaffolded as the test command when no project type is found; validate-config refuses it. */
export const TEST_COMMAND_UNSET = 'factory-test-command-not-set';

const MAX_BYTES = 1024 * 1024;
const PNPM = 'npx --yes pnpm@10';
/** Yarn 2 or later: the runner's yarn is 1.x, and npx runs corepack whether or not Node ships it. */
const COREPACK_YARN = 'npx --yes corepack yarn';
const DEV_REQUIREMENTS = ['requirements-dev.txt', 'dev-requirements.txt', 'requirements-test.txt'];
const RUBY_WARNING = "this is a Ruby project, and GitHub's runner has no Bundler and stack.tools does not cover Ruby yet, so no commands were written";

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
    let berry = false;
    try {
      const pkg = JSON.parse(text('package.json') ?? '') as { scripts?: { build?: unknown }; packageManager?: unknown } | null;
      script = typeof pkg?.scripts?.build === 'string';
      berry = Number(/^yarn@(\d+)/.exec(String(pkg?.packageManager))?.[1] ?? 0) >= 2;
    } catch {
      /* present, without details */
    }
    const language = has('tsconfig.json') ? 'typescript' : 'javascript';
    const of = (lock: string | undefined, run: string, install: string, build: string): Commands => ({
      language, testCommand: `${run} test`, installCommand: install, ...(script && { buildCommand: build }),
      from: lock === undefined ? 'package.json' : `package.json and ${lock}`,
    });
    if (has('pnpm-lock.yaml')) return of('pnpm-lock.yaml', PNPM, `${PNPM} install --frozen-lockfile`, `${PNPM} run build`);
    if (has('yarn.lock')) {
      return berry
        ? of('yarn.lock', COREPACK_YARN, `${COREPACK_YARN} install --immutable`, `${COREPACK_YARN} run build`)
        : of('yarn.lock', 'yarn', 'yarn install --frozen-lockfile', 'yarn build');
    }
    const lock = first('package-lock.json');
    return of(lock, 'npm', lock === undefined ? 'npm install' : 'npm ci', 'npm run build');
  };

  const requirements = (): Commands | undefined => {
    if (!has('requirements.txt')) return undefined;
    const files = ['requirements.txt', ...DEV_REQUIREMENTS.filter(has)];
    return simple(files.join(' and '), 'python', 'python3 -m pytest', `python3 -m pip install ${files.map((f) => `-r ${f}`).join(' ')}`);
  };

  // Editable: a plain `pip install .` copies the package, so the tests would still run the code from before the change.
  const editable = (): Commands | undefined => {
    const c = simple(first('pyproject.toml', 'setup.py'), 'python', 'python3 -m pytest', 'python3 -m pip install -e .');
    if (c === undefined || ['pyproject.toml', 'setup.py'].some((n) => text(n)?.includes('pytest'))) return c;
    return { ...c, warning: `${c.from} does not mention pytest: add pytest (and dev extras) to stack.installCommand` };
  };

  // One entry per project type, in the order that decides which one wins.
  const found = [
    node(),
    // The runner has pipx, not uv or poetry.
    simple(first('poetry.lock'), 'python', 'pipx run poetry run pytest', 'pipx run poetry install')
      ?? simple(first('uv.lock'), 'python', 'pipx run uv run pytest', 'pipx run uv sync')
      ?? requirements()
      ?? editable(),
    simple(first('go.mod'), 'go', 'go test ./...', 'go mod download', 'go build ./...'),
    simple(first('Cargo.toml'), 'rust', 'cargo test', 'cargo fetch', 'cargo build'),
    simple(first('mvnw'), 'java', 'sh mvnw -B test') ?? simple(first('pom.xml'), 'java', 'mvn -B test'),
    simple(first('gradlew'), 'java', 'sh gradlew test') ?? simple(first('build.gradle', 'build.gradle.kts'), 'java', 'gradle test'),
    simple(names.find((n) => /\.(sln|slnx|csproj)$/.test(n) && has(n)), 'csharp', 'dotnet test', 'dotnet restore'),
    has('Gemfile') ? { language: 'ruby', testCommand: TEST_COMMAND_UNSET, from: 'Gemfile', warning: RUBY_WARNING } : undefined,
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
