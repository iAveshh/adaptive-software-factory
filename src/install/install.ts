import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { renderWorkflow } from '../ci/workflow.js';
import { loadConfig } from '../config/load.js';
import { factoryConfigSchema, type FactoryConfig, type Harness, type ThirdPartyEntry } from '../config/schema.js';
import { getAdapter, loadCoreBundle } from '../harness/index.js';
import { checkRegistry, loadRegistry } from '../third-party/registry.js';
import { FACTORY_VERSION } from '../version.js';

/** Registry entries the install ships into a client repo (looked up by name in third-party.json). */
export const SHIPPED_ENTRIES = ['superpowers', 'zod', 'yaml', 'picomatch'] as const;

export const BEGIN_MD = '<!-- BEGIN adaptive-factory -->';
export const END_MD = '<!-- END adaptive-factory -->';
export const BEGIN_HASH = '# BEGIN adaptive-factory';
export const END_HASH = '# END adaptive-factory';

export const PROTECTED_OWNED_PATHS = [
  '/.factory/', '/.claude/', '/.github/workflows/', '/.github/actions/', '/.github/CODEOWNERS',
  '/factory.yaml', '/CODEOWNERS', '/docs/CODEOWNERS',
] as const;

export interface InstallOptions {
  target: string;
  harness: Harness;
  client: string;
  coreDir?: string;
  cliPath?: string;
  owner?: string;
  defaultBranch?: string;
  force?: boolean;
  now?: Date;
  registryPath?: string;
}

export interface InstallResult {
  written: string[];
  unchanged: string[];
  skipped: string[];
  warnings: string[];
}

/** The factory repo root, found from this module (src/install/ under tsx, dist/ in the bundle). */
function factoryRoot(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  for (const c of [resolve(here, '..', '..'), resolve(here, '..')]) {
    if (existsSync(join(c, 'core', 'AGENTS.md')) && existsSync(join(c, 'third-party.json'))) return c;
  }
  throw new Error('cannot locate the factory repo root (core/ and third-party.json); pass --core, --registry and --cli');
}

const sha256 = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex');

interface Op {
  path: string;
  /** The final bytes (already merged for merged files). */
  content: Buffer;
  mode?: number;
  /** Managed files are tracked in the manifest and skipped when locally edited. */
  prevHash?: string | undefined;
  managed: boolean;
}

interface Manifest {
  factoryVersion: string;
  harness: string;
  cliSha256: string;
  files: Record<string, string>;
  thirdParty: ThirdPartyEntry[];
}

function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys((v as Record<string, unknown>)[k])]));
  }
  return v;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

// ---------- path safety ----------

/** Resolves `rel` inside `realRoot`, rejecting `..`, absolute paths and any symlink component. */
function safePath(realRoot: string, rel: string): string {
  if (rel === '' || isAbsolute(rel) || rel.split('/').some((c) => c === '..' || c === '' || c === '.')) {
    throw new Error(`refusing unsafe install path: ${JSON.stringify(rel)}`);
  }
  let cur = realRoot;
  for (const part of rel.split('/')) {
    cur = join(cur, part);
    let st;
    try {
      st = lstatSync(cur);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw e;
    }
    if (st.isSymbolicLink()) throw new Error(`refusing to write through a symlink: ${rel} (at ${cur})`);
  }
  return join(realRoot, rel);
}

function readExisting(abs: string, rel: string): Buffer | undefined {
  let st;
  try {
    st = lstatSync(abs);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw e;
  }
  if (!st.isFile()) throw new Error(`${rel} exists and is not a regular file`);
  return readFileSync(abs);
}

function atomicWrite(abs: string, content: Buffer, mode: number): void {
  mkdirSync(dirname(abs), { recursive: true });
  const tmp = join(dirname(abs), `.${abs.split('/').pop()}.factory-tmp-${process.pid}`);
  try {
    writeFileSync(tmp, content, { flag: 'wx', mode });
    chmodSync(tmp, mode);
    renameSync(tmp, abs);
  } catch (e) {
    try {
      unlinkSync(tmp);
    } catch {
      /* nothing to clean */
    }
    throw e;
  }
}

// ---------- merge helpers ----------

/** Replaces the managed block in `existing` (between begin/end marker lines) or appends one. */
export function applyBlock(existing: string | undefined, begin: string, end: string, bodyLines: string[], label: string): string {
  const block = [begin, ...bodyLines, end];
  if (existing === undefined || existing === '') return block.join('\n') + '\n';
  const lines = existing.split('\n');
  const bs = lines.flatMap((l, i) => (l.trim() === begin ? [i] : []));
  const es = lines.flatMap((l, i) => (l.trim() === end ? [i] : []));
  if (bs.length === 0 && es.length === 0) {
    const base = existing.endsWith('\n') ? existing : existing + '\n';
    return base + (base.endsWith('\n\n') ? '' : '\n') + block.join('\n') + '\n';
  }
  if (bs.length !== 1 || es.length !== 1 || es[0]! < bs[0]!) {
    throw new Error(`${label}: malformed adaptive-factory managed block (need exactly one BEGIN followed by one END marker); fix it by hand`);
  }
  return [...lines.slice(0, bs[0]!), ...block, ...lines.slice(es[0]! + 1)].join('\n');
}

function hookCommands(groups: unknown[]): Set<string> {
  const out = new Set<string>();
  for (const g of groups) {
    if (!isObj(g) || !Array.isArray(g['hooks'])) continue;
    for (const h of g['hooks']) if (isObj(h) && typeof h['command'] === 'string') out.add(h['command']);
  }
  return out;
}

/** Deep-merges our settings into the client's: keeps every existing key, unions hooks by exact command. */
export function mergeSettings(existing: Record<string, unknown>, ours: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = structuredClone(existing);
  for (const [k, v] of Object.entries(ours)) {
    if (k === 'hooks' && isObj(v)) {
      const cur = out['hooks'];
      if (cur !== undefined && !isObj(cur)) throw new Error('.claude/settings.json: "hooks" is not an object; fix it by hand');
      const hooks: Record<string, unknown> = isObj(cur) ? cur : {};
      for (const [event, groups] of Object.entries(v)) {
        const existingGroups = hooks[event];
        if (existingGroups !== undefined && !Array.isArray(existingGroups)) {
          throw new Error(`.claude/settings.json: hooks.${event} is not an array; fix it by hand`);
        }
        const list: unknown[] = existingGroups ?? [];
        const have = hookCommands(list);
        for (const g of groups as Record<string, unknown>[]) {
          const missing = (g['hooks'] as Record<string, unknown>[]).filter((h) => !have.has(h['command'] as string));
          if (missing.length > 0) {
            list.push({ ...g, hooks: missing });
            for (const h of missing) have.add(h['command'] as string);
          }
        }
        hooks[event] = list;
      }
      out['hooks'] = hooks;
    } else if (!(k in out)) {
      out[k] = structuredClone(v);
    } else if (isObj(out[k]) && isObj(v) && k !== 'advisorModel') {
      out[k] = mergeSettings(out[k] as Record<string, unknown>, v);
    }
    // otherwise: the client's value wins (advisorModel is only set when absent)
  }
  return out;
}

// ---------- scaffold ----------

function scaffold(client: string, harness: Harness, branch: string, entries: ThirdPartyEntry[]): string {
  const q = (s: string): string => JSON.stringify(s);
  const tp = stringifyYaml(entries.map((e) => ({ name: e.name, version: e.version, license: e.license, reviewedAt: e.reviewedAt, source: e.source })), { lineWidth: 0 })
    .trimEnd().split('\n').map((l) => `  ${l}`).join('\n');
  return `# factory.yaml: generated by \`factory install\`. Resolve every TODO before the first run.
# This file is protected: the workflow always reads it from the default branch, never from a PR.
client: ${q(client)}
harness: ${harness}
stack:
  language: typescript   # TODO: the client's primary language
  testCommand: npm test  # TODO: the command that runs the full test suite
  # buildCommand: npm run build   # TODO: optional build command
codeHost:
  kind: github
  defaultBranch: ${q(branch)}
deploy:
  adapter: command
  # TODO: replace with the real deploy command. This placeholder fails on purpose so an unconfigured deploy is loud.
  command: 'echo "TODO: set the deploy command" && exit 1'
  timeoutSeconds: 600
  # TODO: must match a protected GitHub environment with required reviewers (see docs/onboarding.md).
  environment: staging
tiers:
  default: medium
  rules:
    # TODO: replace the example with the client's high-risk areas.
    - tier: high
      paths:
        - "src/payments/**"
advisor:
  enabled: true
telemetry:
  optIn: false
# Registry entries this install ships (from the factory's third-party.json).
thirdParty:
${tp}
`;
}

// ---------- main ----------

export function installFactory(opts: InstallOptions): InstallResult {
  const now = opts.now ?? new Date();
  const result: InstallResult = { written: [], unchanged: [], skipped: [], warnings: [] };
  const branch = opts.defaultBranch ?? 'main';
  if (!opts.client.trim()) throw new Error('--client must not be empty');
  if (!/^[A-Za-z0-9][A-Za-z0-9._\/-]*$/.test(branch)) throw new Error(`invalid default branch: ${JSON.stringify(branch)}`);
  if (opts.owner !== undefined && !/^@[A-Za-z0-9][A-Za-z0-9._\/-]*$/.test(opts.owner)) {
    throw new Error(`invalid owner ${JSON.stringify(opts.owner)}: expected @user or @org/team`);
  }

  // 1. target
  let st;
  try {
    st = statSync(opts.target);
  } catch {
    throw new Error(`target does not exist: ${opts.target}`);
  }
  if (!st.isDirectory()) throw new Error(`target is not a directory: ${opts.target}`);
  const root = realpathSync(opts.target);
  try {
    execFileSync('git', ['-C', root, 'rev-parse', '--is-inside-work-tree'], { stdio: 'pipe' });
  } catch {
    result.warnings.push('target is not a git work tree; run git init (or point --target at a checkout) before committing');
  }

  const adapter = getAdapter(opts.harness); // throws for copilot/cursor

  const registryPath = opts.registryPath ?? join(factoryRoot(), 'third-party.json');
  const registry = loadRegistry(registryPath);
  const check = checkRegistry(registry, now);
  if (!check.ok) throw new Error(`third-party registry check failed, refusing to install:\n${check.problems.map((p) => `  - ${p}`).join('\n')}`);
  const shipped = SHIPPED_ENTRIES.map((name) => {
    const e = registry.find((r) => r.name === name);
    if (!e) throw new Error(`registry ${registryPath} has no entry for shipped component "${name}"`);
    return e;
  });

  const cliPath = opts.cliPath ?? join(factoryRoot(), 'dist', 'factory.mjs');
  if (!existsSync(cliPath)) throw new Error(`factory CLI bundle not found at ${cliPath}: run \`npm run bundle\` first`);
  const cli = readFileSync(cliPath);

  const coreDir = opts.coreDir ?? join(factoryRoot(), 'core');
  const core = loadCoreBundle(coreDir);

  // 2. factory.yaml
  const ops: Op[] = [];
  const cfgAbs = safePath(root, 'factory.yaml');
  const cfgExisting = readExisting(cfgAbs, 'factory.yaml');
  let config: FactoryConfig;
  if (cfgExisting === undefined) {
    const text = scaffold(opts.client, opts.harness, branch, shipped);
    config = factoryConfigSchema.parse(parseYaml(text));
    ops.push({ path: 'factory.yaml', content: Buffer.from(text), managed: false });
  } else {
    config = loadConfig(cfgAbs);
    if (config.harness !== opts.harness) {
      throw new Error(`existing factory.yaml has harness ${config.harness} but --harness is ${opts.harness}`);
    }
    ops.push({ path: 'factory.yaml', content: cfgExisting, managed: false }); // never modified; reported as unchanged
  }

  // previous manifest (managed-file hashes)
  let prev: Partial<Manifest> = {};
  const manAbs = safePath(root, '.factory/MANIFEST.json');
  const manExisting = readExisting(manAbs, '.factory/MANIFEST.json');
  if (manExisting) {
    try {
      const p: unknown = JSON.parse(manExisting.toString('utf8'));
      if (isObj(p)) prev = p as Partial<Manifest>;
    } catch {
      result.warnings.push('.factory/MANIFEST.json is unreadable; local-edit detection is off for this run');
    }
  }
  const prevFiles = isObj(prev.files) ? (prev.files as Record<string, string>) : {};

  // 3. adapter files
  const managedPaths: string[] = [];
  for (const f of adapter.installFiles(core, config)) {
    const abs = safePath(root, f.path);
    const existing = readExisting(abs, f.path);
    if (f.path === '.claude/settings.json') {
      let content = f.content;
      if (existing !== undefined) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(existing.toString('utf8'));
        } catch (e) {
          throw new Error(`.claude/settings.json is not valid JSON, refusing to touch it: ${(e as Error).message}`);
        }
        if (!isObj(parsed)) throw new Error('.claude/settings.json is not a JSON object, refusing to touch it');
        const merged = mergeSettings(parsed, JSON.parse(f.content) as Record<string, unknown>);
        content = JSON.stringify(merged) === JSON.stringify(parsed) ? existing.toString('utf8') : JSON.stringify(merged, null, 2) + '\n';
      }
      ops.push({ path: f.path, content: Buffer.from(content), managed: false });
    } else if (f.path === 'CLAUDE.md') {
      const line = f.content.trim();
      let content = f.content;
      if (existing !== undefined) {
        const text = existing.toString('utf8');
        content = text.split('\n').some((l) => l.trim() === line) ? text : (text.endsWith('\n') || text === '' ? text : text + '\n') + f.content;
      }
      ops.push({ path: f.path, content: Buffer.from(content), managed: false });
    } else if (f.path === 'AGENTS.md') {
      const content = applyBlock(existing?.toString('utf8'), BEGIN_MD, END_MD, f.content.replace(/\n+$/, '').split('\n'), 'AGENTS.md');
      ops.push({ path: f.path, content: Buffer.from(content), managed: false });
    } else {
      ops.push({ path: f.path, content: Buffer.from(f.content), managed: true, prevHash: prevFiles[f.path] });
      managedPaths.push(f.path);
    }
  }

  // 4. workflow
  const wfPath = '.github/workflows/factory.yml';
  safePath(root, wfPath);
  ops.push({ path: wfPath, content: Buffer.from(renderWorkflow(config, adapter)), managed: true, prevHash: prevFiles[wfPath] });
  managedPaths.push(wfPath);

  // 5. CLI bundle
  ops.push({ path: '.factory/factory.mjs', content: cli, mode: 0o755, managed: true, prevHash: prev.cliSha256 });

  // 6. CODEOWNERS
  if (opts.owner !== undefined) {
    const coPath = '.github/CODEOWNERS';
    const existing = readExisting(safePath(root, coPath), coPath);
    const body = PROTECTED_OWNED_PATHS.map((p) => `${p} ${opts.owner}`);
    ops.push({ path: coPath, content: Buffer.from(applyBlock(existing?.toString('utf8'), BEGIN_HASH, END_HASH, body, coPath)), managed: false });
  } else {
    result.warnings.push('no --owner given: no CODEOWNERS written, protected paths (.factory, .claude, workflows, factory.yaml) rely on the workflow guard alone; add CODEOWNERS and require code-owner review');
  }

  // Decide skip/write per op (local-edit detection for managed files), then build the manifest.
  const decided: { op: Op; action: 'write' | 'unchanged' | 'skip'; abs: string }[] = [];
  const files: Record<string, string> = {};
  let cliHash = sha256(cli);
  for (const op of ops) {
    const abs = safePath(root, op.path);
    const existing = readExisting(abs, op.path);
    const newHash = sha256(op.content);
    let action: 'write' | 'unchanged' | 'skip';
    if (existing === undefined) action = 'write';
    else if (existing.equals(op.content)) action = 'unchanged';
    else if (!op.managed) action = 'write';
    else if (opts.force || (op.prevHash !== undefined && sha256(existing) === op.prevHash)) action = 'write';
    else {
      action = 'skip';
      result.warnings.push(`${op.path}: local edits detected (differs from the last install and from the new version), left as is; re-run with --force to overwrite`);
    }
    if (op.managed) {
      const kept = action === 'skip' ? op.prevHash : newHash;
      if (op.path === '.factory/factory.mjs') {
        if (kept !== undefined) cliHash = kept;
      } else if (kept !== undefined) files[op.path] = kept;
    }
    decided.push({ op, action, abs });
  }
  const manifest: Manifest = { factoryVersion: FACTORY_VERSION, harness: opts.harness, cliSha256: cliHash, files, thirdParty: shipped };
  const manifestOp: Op = {
    path: '.factory/MANIFEST.json', managed: false,
    content: Buffer.from(JSON.stringify(sortKeys(manifest), null, 2) + '\n'),
  };
  const mExisting = readExisting(manAbs, manifestOp.path);
  decided.push({ op: manifestOp, action: mExisting?.equals(manifestOp.content) ? 'unchanged' : 'write', abs: manAbs });

  if (decided.some((d) => d.op.path === wfPath && d.action !== 'skip') && /uses: [\w./-]+@v\d/.test(decided.find((d) => d.op.path === wfPath)!.op.content.toString('utf8'))) {
    result.warnings.push('workflow actions are pinned by tag: replace actions/checkout and actions/setup-node with full commit SHAs before production use (docs/onboarding.md)');
  }

  // All validation is done; write.
  for (const d of decided) {
    if (d.action === 'write') {
      let mode = d.op.mode;
      if (mode === undefined) {
        try {
          mode = statSync(d.abs).mode & 0o777;
        } catch {
          mode = 0o644;
        }
      }
      atomicWrite(d.abs, d.op.content, mode);
      result.written.push(d.op.path);
    } else if (d.action === 'unchanged') {
      if (d.op.mode !== undefined && (statSync(d.abs).mode & 0o777) !== d.op.mode) chmodSync(d.abs, d.op.mode);
      result.unchanged.push(d.op.path);
    } else {
      result.skipped.push(d.op.path);
    }
  }
  return result;
}
