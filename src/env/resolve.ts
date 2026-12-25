import { envVarName, IMAGE_RE, NAME_RE, RESERVED_VARIABLES } from './names.js';
import { expandNeeds, type Profile } from './profile.js';
import { findPack, type Pack, type PackSource, type PackUnit } from './packs.js';
import { safeText, type EnvironmentsConfig, type LocalResource } from './schema.js';

export type { PackSource };

export interface ServiceSpec { id: string; image: string; ports: string[]; env: Record<string, string>; options?: string }
export interface StartStep { id: string; image: string; ports: string[]; env: Record<string, string>; command: string[]; waitPort: number }
export interface ResolvedEnv {
  services: ServiceSpec[];
  steps: StartStep[];
  vars: Record<string, string>;
  images: string[];
}

const HEALTH_RE = /^[A-Za-z0-9 _./:=@%+,-]{1,200}$/;
const OUTPUT_TEXT = safeText(2000);

const healthOptions = (cmd: string): string => `--health-cmd "${cmd}" --health-interval 5s --health-timeout 5s --health-retries 20`;
const sortedKeys = <T>(o: Record<string, T>): Record<string, T> => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
const isMap = (v: unknown): v is Record<string, string> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** What one resource contributes before the cross-checks. */
interface Part { units: { id: string; unit: PackUnit; env: Record<string, string>; hostPorts: number[] }[]; outputs: Record<string, string> }

function genericPart(name: string, input: Record<string, unknown>, problems: string[]): Part | null {
  const known = ['image', 'port', 'hostPort', 'env', 'health', 'outputs'];
  const before = problems.length;
  const bad = (m: string): void => void problems.push(`${name}: ${m}`);
  for (const k of Object.keys(input)) if (!known.includes(k)) bad(`container@1 has no input ${k}`);
  const image = input['image'];
  if (image === undefined) bad('image is required');
  else if (typeof image !== 'string' || !IMAGE_RE.test(image)) bad('image must be pinned by digest (name[:tag]@sha256:<64 hex>)');
  const port = input['port'];
  if (port === undefined) bad('port is required');
  else if (!Number.isInteger(port) || (port as number) < 1 || (port as number) > 65535) bad('port must be a whole number from 1 to 65535');
  const hostPort = input['hostPort'] ?? port;
  if (input['hostPort'] !== undefined && (!Number.isInteger(hostPort) || (hostPort as number) < 1 || (hostPort as number) > 65535)) bad('hostPort must be a whole number from 1 to 65535');
  const envIn = input['env'] ?? {};
  if (!isMap(envIn)) bad('env must be a map of text');
  const health = input['health'];
  if (health !== undefined && (typeof health !== 'string' || !HEALTH_RE.test(health))) bad('health must match /^[A-Za-z0-9 _./:=@%+,-]{1,200}$/ (no quote or shell character)');
  const outIn = input['outputs'] ?? {};
  if (!isMap(outIn)) bad('outputs must be a map of text');
  if (problems.length > before) return null;
  const host = hostPort as number;
  const outputs: Record<string, string> = { host: 'localhost', port: String(host) };
  for (const [k, v] of Object.entries(outIn as Record<string, string>)) {
    if (!NAME_RE.test(k)) {
      bad(`output name ${k} must match ^[a-z][a-z0-9-]{0,30}$`);
      continue;
    }
    outputs[k] = v.replaceAll('{port}', String(host));
  }
  const unit: PackUnit = { name: 'main', image: image as string, start: 'service', ports: [port as number], env: envIn as Record<string, string>, ...(health === undefined ? {} : { health: health as string }) };
  return { units: [{ id: `fx-${name}`, unit, env: { ...(envIn as Record<string, string>) }, hostPorts: [host] }], outputs };
}

function checkInput(name: string, key: string, spec: Pack['inputs'][string], value: unknown, problems: string[]): string | null {
  const at = `${name}: ${key}`;
  const text = (v: unknown): string | null => {
    if (spec.type === 'string') {
      if (typeof v !== 'string') return problems.push(`${at} must be text`), null;
      if (spec.pattern !== undefined && !new RegExp(spec.pattern).test(v)) return problems.push(`${at} does not match ${spec.pattern}`), null;
      return v;
    }
    if (spec.type === 'int') {
      if (!Number.isInteger(v)) return problems.push(`${at} must be a whole number`), null;
      return String(v);
    }
    if (spec.type === 'list') {
      if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) return problems.push(`${at} must be a list of text`), null;
      const bad = spec.pattern === undefined ? undefined : (v as string[]).find((x) => !new RegExp(spec.pattern!).test(x));
      if (bad !== undefined) return problems.push(`${at}: ${JSON.stringify(bad)} does not match ${spec.pattern}`), null;
      return v.join(',');
    }
    if (!isMap(v)) return problems.push(`${at} must be a map of text`), null;
    return null;
  };
  return text(value);
}

function packPart(name: string, ref: string, pack: Pack, input: Record<string, unknown>, problems: string[]): Part | null {
  const before = problems.length;
  for (const k of Object.keys(input)) if (!(k in pack.inputs)) problems.push(`${name}: ${ref} has no input ${k}`);
  const values: Record<string, unknown> = {};
  const inputEnv: Record<string, string> = {};
  for (const [k, spec] of Object.entries(pack.inputs)) {
    const v = input[k] ?? spec.default;
    if (v === undefined) {
      problems.push(`${name}: ${k} is required`);
      continue;
    }
    values[k] = v;
    const t = checkInput(name, k, spec, v, problems);
    if (t !== null && spec.env !== undefined) inputEnv[spec.env] = t;
  }
  if (problems.length > before) return null;
  const services = Array.isArray(values['services']) ? (values['services'] as string[]) : null;
  const units: Part['units'] = [];
  for (const u of pack.units) {
    if (u.when !== undefined && !(services?.includes(u.when) ?? false)) continue;
    units.push({ id: u.name === 'main' ? `fx-${name}` : `fx-${name}-${u.name}`, unit: u, env: { ...u.env, ...inputEnv }, hostPorts: u.ports });
  }
  return { units, outputs: { ...pack.outputs } };
}

export function resolveEnvironments(env: EnvironmentsConfig, src: PackSource, profile: Profile | null = null): ResolvedEnv {
  const problems: string[] = [];
  let resources: Record<string, { local: LocalResource }> = env.resources;
  try {
    resources = { ...expandNeeds(env, profile), ...env.resources };
  } catch (e) {
    problems.push(...(e as Error).message.split('\n'));
  }
  const services: ServiceSpec[] = [];
  const steps: StartStep[] = [];
  const vars: Record<string, string> = {};
  const varFrom: Record<string, string> = {};
  const portBy: Record<number, string> = {};
  const images = new Set<string>();

  for (const name of Object.keys(resources).sort()) {
    const { pack: ref, ...input } = resources[name]!.local;
    let part: Part | null;
    try {
      const pack = findPack(ref, src, env.packs);
      part = pack.generic ? genericPart(name, input, problems) : packPart(name, ref, pack, input, problems);
    } catch (e) {
      problems.push(`${name}: ${(e as Error).message}`);
      continue;
    }
    if (part === null) continue;
    for (const u of part.units) {
      images.add(u.unit.image);
      const ports = u.unit.ports.map((p, i) => `${u.hostPorts[i] ?? p}:${p}`);
      for (const hp of u.hostPorts) {
        const other = portBy[hp];
        if (other !== undefined && other !== name) problems.push(`host port ${hp} is used by ${other} and ${name}`);
        else portBy[hp] = name;
      }
      if (u.unit.start === 'service') {
        services.push({
          id: u.id,
          image: u.unit.image,
          ports,
          env: u.env,
          ...(u.unit.health === undefined ? {} : { options: healthOptions(u.unit.health) }),
        });
      } else {
        steps.push({ id: u.id, image: u.unit.image, ports, env: u.env, command: u.unit.command ?? [], waitPort: u.unit.ports[0]! });
      }
    }
    for (const [out, value] of Object.entries(part.outputs)) {
      const v = envVarName(name, out);
      const parsed = OUTPUT_TEXT.safeParse(value);
      if (!parsed.success) {
        problems.push(`${name}.${out}: ${parsed.error.issues[0]?.message ?? 'unsafe text'}`);
        continue;
      }
      const prev = varFrom[v];
      if (RESERVED_VARIABLES.includes(v)) problems.push(`${name}.${out}: ${v} belongs to zforge`);
      else if (prev !== undefined) problems.push(`${v} comes from ${prev} and ${name}.${out}`);
      else {
        varFrom[v] = `${name}.${out}`;
        vars[v] = value;
      }
    }
  }
  if (problems.length > 0) throw new Error(problems.join('\n'));
  const byId = (a: { id: string }, b: { id: string }): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  return { services: services.sort(byId), steps: steps.sort(byId), vars: sortedKeys(vars), images: [...images].sort() };
}

/** Images of resources written in zforge.yaml itself (no pack file needed): for validate-config. */
export function configImages(env: EnvironmentsConfig | undefined): string[] {
  if (env === undefined) return [];
  const found = Object.values(env.resources).map((r) => r.local['image']).filter((i): i is string => typeof i === 'string');
  return [...new Set(found)].sort();
}

/** The third-party entry an image needs: `image:<repository>` pinned by its digest (`name[:tag]@sha256:<hex>`). */
export function imageEntryKey(ref: string): { name: string; version: string } {
  const at = ref.indexOf('@');
  const repo = ref.slice(0, at);
  const lastSlash = repo.lastIndexOf('/');
  const colon = repo.indexOf(':', lastSlash + 1);
  return { name: `image:${colon === -1 ? repo : repo.slice(0, colon)}`, version: ref.slice(at + 1) };
}
