import { z } from 'zod';
import { IMAGE_RE, NAME_RE, PACK_REF_RE, RESERVED_RESOURCE_NAMES } from './names.js';

/** Text that reaches the workflow YAML: no Actions expression, no control character, at most `max` characters. */
export function safeText(max = 500): z.ZodString {
  return z
    .string()
    .max(max)
    .refine((s) => !s.includes('${{'), 'must not contain an Actions expression (${{)')
    .refine((s) => !/[\u0000-\u001f\u007f]/.test(s), 'must not contain a newline or another control character');
}

export type InputValue = string | number | boolean | string[] | Record<string, string>;

export const inputValue: z.ZodType<InputValue> = z.union([
  safeText(),
  z.number(),
  z.boolean(),
  z.array(safeText()),
  z.record(safeText(200), safeText()),
]);

export interface LocalResource {
  pack: string;
  [input: string]: unknown;
}
export interface EnvironmentsConfig {
  resources: Record<string, { local: LocalResource }>;
  /** Hashes of the client's own packs in factory-packs/<id>/ (folderHash). */
  packs: Record<string, string>;
  /** E1b: the owner profile that turns needs into resources, and the sha256 of its file. */
  profile?: string;
  profileSha256?: string;
  needs: Record<string, { type: string }>;
}

/** True when the config asks for at least one local resource, written directly or as a need. */
export const hasLocalResources = (e: EnvironmentsConfig | undefined): boolean => e !== undefined && (Object.keys(e.resources).length > 0 || Object.keys(e.needs).length > 0);

/** Keys of levels that are not built: refused with a message, not ignored. */
const NOT_BUILT = ['identities', 'allow', 'ledger', 'production', 'policies', 'sandbox', 'iacPaths'];
const KNOWN = ['resources', 'packs', 'profile', 'profileSha256', 'needs'];

const local = z.object({ pack: z.string().regex(PACK_REF_RE, 'must be a pack reference such as container@1') }).catchall(inputValue);

export const environmentsSchema: z.ZodType<EnvironmentsConfig> = z
  .looseObject({
    resources: z.record(z.string().regex(NAME_RE, 'must match ^[a-z][a-z0-9-]{0,30}$'), z.strictObject({ local })).default({}),
    packs: z.record(z.string().regex(NAME_RE), z.string().regex(/^[0-9a-f]{64}$/, 'must be a folder hash (64 hex)')).default({}),
    profile: z.string().regex(NAME_RE, 'must match ^[a-z][a-z0-9-]{0,30}$').optional(),
    profileSha256: z.string().regex(/^[0-9a-f]{64}$/, 'must be a sha256 (64 hex)').optional(),
    needs: z.record(z.string().regex(NAME_RE, 'must match ^[a-z][a-z0-9-]{0,30}$'), z.looseObject({ type: z.string().regex(NAME_RE, 'must be a type name such as postgres') })).default({}),
  })
  .superRefine((v, ctx) => {
    for (const key of Object.keys(v)) {
      if (KNOWN.includes(key)) continue;
      ctx.addIssue({
        code: 'custom',
        path: [key],
        message: NOT_BUILT.includes(key) ? `environments.${key} is not supported yet (only local resources are built)` : `environments.${key} is not a known key`,
      });
    }
    for (const [name, need] of Object.entries(v.needs)) {
      for (const k of Object.keys(need)) {
        if (k !== 'type') ctx.addIssue({ code: 'custom', path: ['needs', name, k], message: `needs.${name}.${k} is not supported yet` });
      }
      if (name in v.resources) ctx.addIssue({ code: 'custom', path: [], message: `environments: ${name} is in both needs and resources; it is refused, not merged` });
      if (RESERVED_RESOURCE_NAMES.includes(name.split('-')[0] ?? name)) {
        ctx.addIssue({ code: 'custom', path: ['needs', name], message: `${name} is reserved (its first part '${name.split('-')[0]}' is): FACTORY_${name.toUpperCase().replace(/-/g, '_')}_* belongs to the factory` });
      }
    }
    if (Object.keys(v.needs).length > 0 && v.profile === undefined) ctx.addIssue({ code: 'custom', path: ['profile'], message: 'needs need a profile (environments.profile and environments.profileSha256)' });
    if (v.profile !== undefined && v.profileSha256 === undefined) ctx.addIssue({ code: 'custom', path: ['profileSha256'], message: 'profile needs profileSha256 (factory profile add prints it)' });
    if (v.profileSha256 !== undefined && v.profile === undefined) ctx.addIssue({ code: 'custom', path: ['profile'], message: 'profileSha256 needs profile' });
    for (const name of Object.keys(v.resources)) {
      if (RESERVED_RESOURCE_NAMES.includes(name.split('-')[0] ?? name)) {
        ctx.addIssue({ code: 'custom', path: ['resources', name], message: `${name} is reserved (its first part '${name.split('-')[0]}' is): FACTORY_${name.toUpperCase().replace(/-/g, '_')}_* belongs to the factory` });
      }
    }
  }) as unknown as z.ZodType<EnvironmentsConfig>;

// ---- pack.yaml (local level) ----

const SEMVER = /^\d+\.\d+\.\d+$/;
const HEALTH_RE = /^[A-Za-z0-9 _./:=@%+,-]{1,200}$/;
const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,99}$/;
/** Fields of the later levels, refused for now with a message (design: "Packs"). */
const LATER_PACK_KEYS = ['up', 'down', 'sweep', 'check', 'describe', 'identity', 'hosts', 'tools', 'expiry', 'marking', 'cost', 'runsPullRequestCode'];

const packUnit = z
  .strictObject({
    name: z.string().regex(NAME_RE),
    when: z.string().regex(NAME_RE).optional(),
    image: z.string().regex(IMAGE_RE, 'must be pinned by digest (name[:tag]@sha256:<64 hex>)'),
    start: z.enum(['service', 'step']),
    command: z.array(safeText(200)).min(1).optional(),
    ports: z.array(z.number().int().min(1).max(65535)).min(1),
    env: z.record(z.string().regex(ENV_NAME_RE), safeText()).default({}),
    health: z.string().regex(HEALTH_RE, 'must match /^[A-Za-z0-9 _./:=@%+,-]{1,200}$/').optional(),
  })
  .superRefine((u, ctx) => {
    if (u.start === 'step' && u.command === undefined) ctx.addIssue({ code: 'custom', path: ['command'], message: 'a step unit needs command' });
    if (u.start === 'service' && u.command !== undefined) ctx.addIssue({ code: 'custom', path: ['command'], message: 'a service unit cannot have command (GitHub service containers run the image as it is)' });
  });

const packInput = z.strictObject({
  type: z.enum(['string', 'int', 'list', 'map']),
  pattern: safeText(200).optional(),
  default: inputValue.optional(),
  env: z.string().regex(ENV_NAME_RE).optional(),
});

export const packSchema = z
  .looseObject({
    id: z.string().regex(NAME_RE),
    version: z.string().regex(SEMVER, 'must be an exact version X.Y.Z'),
    levels: z.array(z.literal('local')).min(1),
    generic: z.boolean().optional(),
    units: z.array(packUnit).default([]),
    inputs: z.record(z.string().regex(NAME_RE), packInput).default({}),
    outputs: z.record(z.string().regex(NAME_RE), safeText(2000)).default({}),
  })
  .superRefine((p, ctx) => {
    const known = ['id', 'version', 'levels', 'generic', 'units', 'inputs', 'outputs'];
    for (const key of Object.keys(p)) {
      if (known.includes(key)) continue;
      ctx.addIssue({
        code: 'custom',
        path: [key],
        message: LATER_PACK_KEYS.includes(key) ? `${key} is not supported yet (local packs are data only)` : `${key} is not a known key`,
      });
    }
    const names = p.units.map((u) => u.name);
    names.forEach((n, i) => {
      if (names.indexOf(n) !== i) ctx.addIssue({ code: 'custom', path: ['units', i, 'name'], message: `unit ${n} is listed twice` });
    });
  });

export type PackFile = z.infer<typeof packSchema>;

// ---- profile file (factory-packs/profiles/<name>.yaml, local level) ----

const LATER_PROFILE_KEYS = ['identities', 'allow', 'ledger', 'production', 'policies', 'sandbox', 'envs'];
const profileType = z.looseObject({ local }).superRefine((t, ctx) => {
  for (const key of Object.keys(t)) {
    if (key === 'local') continue;
    ctx.addIssue({ code: 'custom', path: [key], message: LATER_PROFILE_KEYS.includes(key) ? `${key} is not supported yet (only the local level is built)` : `${key} is not a known key` });
  }
});

export const profileSchema = z
  .looseObject({
    name: z.string().regex(NAME_RE),
    version: z.string().regex(SEMVER, 'must be an exact version X.Y.Z'),
    types: z.record(z.string().regex(NAME_RE), profileType),
  })
  .superRefine((p, ctx) => {
    for (const key of Object.keys(p)) {
      if (['name', 'version', 'types'].includes(key)) continue;
      ctx.addIssue({ code: 'custom', path: [key], message: LATER_PROFILE_KEYS.includes(key) ? `${key} is not supported yet (only the local level is built)` : `${key} is not a known key` });
    }
  });
