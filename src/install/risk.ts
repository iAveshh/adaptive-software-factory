/** Folder names whose code a person should look at before it changes. */
const RISKY = new Set(['auth', 'payments', 'billing', 'migrations', 'security', 'infra', 'terraform']);
/** Under these nothing counts: tests, documents and pictures, other people's code and build output. */
const SKIPPED = new Set([
  'test', 'tests', '__tests__', 'spec', 'testdata', 'fixtures', 'e2e', 'cypress', '__mocks__', 'docs', 'examples', 'locales',
  'vendor', 'third_party', 'node_modules', 'build', 'dist',
]);
/** Pictures and build output only at the top of the project or of a package: further down such a name can be code. */
const SKIPPED_AT_TOP = new Set(['images', 'icons', 'target', 'out', 'coverage']);
/** A file that makes its folder a package. */
const PACKAGE_FILE = /(^|\/)(package\.json|Cargo\.toml|go\.mod|pom\.xml|build\.gradle(\.kts)?|pyproject\.toml|setup\.py|composer\.json|Gemfile|mix\.exs|[^/]+\.csproj)$/;
const MAX_PATHS = 6;
/** Which patterns go first when there are more than six: the code itself, then migrations, then infrastructure. */
const RANK: Record<string, number> = { migrations: 1, migrate: 1, infra: 2, terraform: 2 };

/** Glob patterns, at most 6, from the paths git tracks. */
export function highRiskPaths(files: readonly string[]): string[] {
  const found = new Map<string, number>();
  const escaped = (p: string): string => p.replace(/[\\*?[\]{}()!|]/g, '\\$&');
  const packages = new Set(['', ...files.filter((f) => PACKAGE_FILE.test(f)).map((f) => f.split('/').slice(0, -1).join('/'))]);
  const skipped = (parts: string[], i: number): boolean => {
    const name = parts[i]!.toLowerCase();
    return SKIPPED.has(name) || (SKIPPED_AT_TOP.has(name) && packages.has(parts.slice(0, i).join('/')));
  };
  for (const file of files) {
    if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(file)) continue; // a pattern is one line of factory.yaml
    const parts = file.split('/').slice(0, -1);
    const lower = parts.map((p) => p.toLowerCase());
    // Rails: db/migrate.
    const rails = (i: number): boolean => lower[i] === 'migrate' && lower[i - 1] === 'db';
    // The first such folder from the top: what is below it is covered by it.
    const at = lower.findIndex((p, i) => RISKY.has(p) || skipped(parts, i) || rails(i));
    if (at < 0 || skipped(parts, at)) continue;
    // Migrations are one pattern for all of them: projects have many such folders.
    const pattern = lower[at] === 'migrations' ? `**/${parts[at]!}/**`
      : rails(at) ? `**/${parts[at - 1]!}/${parts[at]!}/**`
        : `${escaped(parts.slice(0, at + 1).join('/'))}/**`;
    found.set(pattern, RANK[lower[at]!] ?? 0);
  }
  const depth = (p: string): number => p.split('/').length;
  const folders = [...found.keys()].sort((a, b) => found.get(a)! - found.get(b)! || depth(a) - depth(b) || (a < b ? -1 : 1));
  // Terraform anywhere in the project is infrastructure, whatever its folder is called; it always has a place.
  const terraform = files.some((f) => f.endsWith('.tf') && !f.split('/').slice(0, -1).some((_, i, parts) => skipped(parts, i)));
  return terraform ? [...folders.slice(0, MAX_PATHS - 1), '**/*.tf'] : folders.slice(0, MAX_PATHS);
}
