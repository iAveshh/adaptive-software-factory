import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { PACK_REF_RE } from './names.js';
import { packSchema } from './schema.js';

export interface PackUnit { name: string; when?: string; image: string; start: 'service' | 'step'; command?: string[]; ports: number[]; env: Record<string, string>; health?: string }
export interface PackInput { type: 'string' | 'int' | 'list' | 'map'; pattern?: string; default?: unknown; env?: string }
export interface Pack { id: string; version: string; generic: boolean; units: PackUnit[]; inputs: Record<string, PackInput>; outputs: Record<string, string>; hash: string }
export interface PackSource { catalogDir: string; clientDir: string | null }

const MAX_DEPTH = 2;

function listFiles(dir: string, rel: string, depth: number, out: string[]): void {
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    const here = rel === '' ? name : `${rel}/${name}`;
    const st = lstatSync(path);
    if (st.isSymbolicLink()) throw new Error(`${here}: a symlink is not allowed in a pack folder`);
    if (st.isDirectory()) {
      if (depth + 1 > MAX_DEPTH) throw new Error(`${here}: a pack folder may not nest deeper than ${MAX_DEPTH}`);
      listFiles(path, here, depth + 1, out);
    } else if (st.isFile()) out.push(here);
    else throw new Error(`${here}: only regular files are allowed in a pack folder`);
  }
}

/** sha256 over the lines `<relative path>\0<sha256 of the file>\n`, sorted by path; regular files only. */
export function folderHash(dir: string): string {
  const files: string[] = [];
  listFiles(dir, '', 0, files);
  files.sort();
  const h = createHash('sha256');
  for (const f of files) h.update(`${f}\0${createHash('sha256').update(readFileSync(join(dir, f))).digest('hex')}\n`);
  return h.digest('hex');
}

export function loadPack(dir: string): Pack {
  const file = join(dir, 'pack.yaml');
  let raw: unknown;
  try {
    raw = parse(readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`${file}: ${(e as Error).message}`);
  }
  const r = packSchema.safeParse(raw);
  if (!r.success) throw new Error(`${file}: ${r.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ')}`);
  const p = r.data;
  return {
    id: p.id,
    version: p.version,
    generic: p.generic === true,
    units: p.units as PackUnit[],
    inputs: p.inputs as Record<string, PackInput>,
    outputs: p.outputs,
    hash: folderHash(dir),
  };
}

/** `ref` is `id@major`. Catalog first; a client pack needs its hash in `clientHashes` and may not use a catalog id. */
export function findPack(ref: string, src: PackSource, clientHashes: Record<string, string>): Pack {
  if (!PACK_REF_RE.test(ref)) throw new Error(`${ref}: not a pack reference such as container@1`);
  const [id, majorText] = ref.split('@') as [string, string];
  const major = Number(majorText);
  const inCatalog = existsSync(join(src.catalogDir, id, 'pack.yaml'));
  const clientPath = src.clientDir === null ? null : join(src.clientDir, id);
  const inClient = clientPath !== null && existsSync(join(clientPath, 'pack.yaml'));
  if (inCatalog && inClient) throw new Error(`${id} is a catalog pack: rename the folder factory-packs/${id}`);
  const dir = inCatalog ? join(src.catalogDir, id) : inClient ? clientPath! : null;
  if (dir === null) throw new Error(`${ref}: unknown pack ${id}`);
  if (inClient) {
    const want = clientHashes[id];
    if (want === undefined) throw new Error(`${ref}: set environments.packs.${id} to the folder hash (factory validate-config --pack-hash factory-packs/${id})`);
    if (folderHash(dir) !== want) throw new Error(`${ref}: factory-packs/${id} does not match environments.packs.${id}`);
  }
  const pack = loadPack(dir);
  if (pack.id !== id) throw new Error(`${ref}: ${dir}/pack.yaml has id ${pack.id}, expected ${id}`);
  const have = Number(pack.version.split('.')[0]);
  if (have !== major) throw new Error(`${ref}: the ${inCatalog ? 'catalog' : 'folder'} has version ${have}.`);
  return pack;
}
