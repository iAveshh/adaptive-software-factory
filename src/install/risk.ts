/** Folder names whose code a person should look at before it changes. */
const RISKY = new Set(['auth', 'payments', 'billing', 'migrations', 'security', 'infra', 'terraform']);
/** Under these nothing counts: tests, other people's code and build output. */
const SKIPPED = new Set(['test', 'tests', '__tests__', 'spec', 'testdata', 'fixtures', 'vendor', 'node_modules', 'build', 'dist']);
const MAX_PATHS = 6;

/** Glob patterns, at most 6, from the paths git tracks. */
export function highRiskPaths(files: readonly string[]): string[] {
  const folders = new Set<string>();
  for (const file of files) {
    if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(file)) continue; // a pattern is one line of factory.yaml
    const parts = file.split('/').slice(0, -1);
    // The first such folder from the top: what is below it is covered by it.
    const at = parts.findIndex((p) => RISKY.has(p.toLowerCase()) || SKIPPED.has(p.toLowerCase()));
    if (at >= 0 && RISKY.has(parts[at]!.toLowerCase())) folders.add(parts.slice(0, at + 1).join('/'));
  }
  const depth = (p: string): number => p.split('/').length;
  return [...folders]
    .sort((a, b) => depth(a) - depth(b) || (a < b ? -1 : 1))
    .slice(0, MAX_PATHS)
    .map((p) => `${p.replace(/[\\*?[\]{}()!|]/g, '\\$&')}/**`);
}
