// Bundles src/cli.ts into one self-contained ESM file (default dist/factory.mjs).
import { build } from 'esbuild';
import { chmodSync } from 'node:fs';

const outfile = process.argv[2] ?? 'dist/factory.mjs';
await build({
  entryPoints: ['src/cli.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  outfile,
  // Bundled CommonJS deps (picomatch) call require() on node builtins; give them one in ESM.
  banner: {
    js: "#!/usr/bin/env node\nimport { createRequire as __factoryCreateRequire } from 'node:module';\nconst require = __factoryCreateRequire(import.meta.url);",
  },
  logLevel: 'warning',
});
chmodSync(outfile, 0o755);
