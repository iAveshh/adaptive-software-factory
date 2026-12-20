import { z } from 'zod';
import { NAME_RE, PACK_REF_RE, RESERVED_RESOURCE_NAMES } from './names.js';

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
}

/** Keys of levels that are not built: refused with a message, not ignored. */
const NOT_BUILT = ['identities', 'allow', 'ledger', 'production', 'policies', 'sandbox', 'iacPaths'];
const KNOWN = ['resources', 'packs'];

const local = z.object({ pack: z.string().regex(PACK_REF_RE, 'must be a pack reference such as container@1') }).catchall(inputValue);

export const environmentsSchema: z.ZodType<EnvironmentsConfig> = z
  .looseObject({
    resources: z.record(z.string().regex(NAME_RE, 'must match ^[a-z][a-z0-9-]{0,30}$'), z.strictObject({ local })).default({}),
    packs: z.record(z.string().regex(NAME_RE), z.string().regex(/^[0-9a-f]{64}$/, 'must be a folder hash (64 hex)')).default({}),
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
    for (const name of Object.keys(v.resources)) {
      if (RESERVED_RESOURCE_NAMES.includes(name)) {
        ctx.addIssue({ code: 'custom', path: ['resources', name], message: `${name} is reserved: FACTORY_${name.toUpperCase()}_* belongs to the factory` });
      }
    }
  }) as unknown as z.ZodType<EnvironmentsConfig>;
