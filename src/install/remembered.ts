// The answers of the last install: the owner and the action pins (design 4.1, F4).
import { PINNED_ACTIONS } from '../ci/workflow.js';

export const BEGIN_HASH = '# BEGIN adaptive-factory';
export const END_HASH = '# END adaptive-factory';

/** What `--owner` accepts, and what a remembered owner must match. */
export const OWNER_RE = /^@[A-Za-z0-9][A-Za-z0-9._\/-]*$/;

const MANIFEST = '.factory/MANIFEST.json';
type Pins = Record<string, string>;

export interface Remembered { owner?: string; pins?: Pins; writtenPins?: Pins }

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The owner of the managed block; undefined when the file has no block or the block has no line. */
function blockOwner(text: string, path: string): string | undefined {
  const lines = text.split('\n').map((l) => l.trim());
  const at = (marker: string): number[] => lines.flatMap((l, i) => (l === marker ? [i] : []));
  const [begins, ends] = [at(BEGIN_HASH), at(END_HASH)];
  if (begins.length === 0 && ends.length === 0) return undefined;
  const stop = (why: string, way = 'fix the block by hand or pass --owner'): Error => new Error(`${path}: ${why}, so the install cannot tell the owner; ${way}`);
  // --owner alone does not help here: the install cannot replace a block whose markers it cannot read.
  if (begins.length !== 1 || ends.length !== 1 || ends[0]! < begins[0]!) throw stop('the adaptive-factory block is broken (it needs one BEGIN followed by one END marker)', 'fix the markers by hand (or remove the block), then re-run with --owner');
  const owners = new Set(lines.slice(begins[0]! + 1, ends[0]).filter((l) => l !== '' && !l.startsWith('#')).map((l) => l.replace(/^\S+\s*/, '')));
  if (owners.has('')) throw stop('a line of the adaptive-factory block has no owner');
  if (owners.size > 1) throw stop(`the adaptive-factory block names more than one owner (${[...owners].join(', ')})`);
  return [...owners][0];
}

function pinMap(manifest: Record<string, unknown>, key: 'pins' | 'writtenPins'): Pins | undefined {
  if (!(key in manifest)) return undefined;
  const v = manifest[key];
  // Never read as "no pins": that would drop the team's own.
  if (!isObj(v) || Object.values(v).some((x) => typeof x !== 'string')) throw new Error(`${MANIFEST}: "${key}" is not a map of action refs to commit SHAs; restore the file from git`);
  return v as Pins;
}

/**
 * The owner in the manifest and in the managed CODEOWNERS block. `givenOwner` wins. Without it, throws when the block
 * is broken, names two owners, or names another owner than the manifest. `pins` is undefined only when the manifest has no `pins` key.
 */
export function remembered(manifest: unknown, codeowners: string | undefined, givenOwner?: string, codeownersPath = 'CODEOWNERS'): Remembered {
  const m = isObj(manifest) ? manifest : {};
  let owner: string | undefined = givenOwner;
  if (owner === undefined) {
    const inBlock = codeowners === undefined ? undefined : blockOwner(codeowners, codeownersPath);
    const recorded = m['owner'];
    if (inBlock !== undefined && recorded !== undefined && inBlock !== recorded) {
      throw new Error(`${codeownersPath}: the adaptive-factory block names ${inBlock} but ${MANIFEST} names ${String(recorded)}; pass --owner to say which one is right`);
    }
    const found = inBlock ?? recorded;
    if (found !== undefined) {
      if (typeof found !== 'string' || !OWNER_RE.test(found)) {
        throw new Error(`${inBlock === undefined ? MANIFEST : codeownersPath}: invalid owner ${JSON.stringify(found)}: expected @user or @org/team; pass --owner`);
      }
      owner = found;
    }
  }
  const pins = pinMap(m, 'pins');
  const writtenPins = pinMap(m, 'writtenPins');
  return { ...(owner === undefined ? {} : { owner }), ...(pins === undefined ? {} : { pins }), ...(writtenPins === undefined ? {} : { writtenPins }) };
}

const actionOf = (ref: string): string => ref.slice(0, ref.indexOf('@'));

/**
 * Per action the workflow uses: the given pin, else the one the team changed in the workflow file after the last
 * install, else the team's own remembered one, else the shipped one. `existing` holds the pins in the workflow file; one
 * of them was changed when `remembered` is undefined (an install made before this) or the last install did not write
 * that SHA for the action. `own` is what the manifest keeps: the pins that differ from the shipped ones, and those for a
 * ref this release does not use.
 */
export function choosePins(o: { given?: Pins | 'shipped'; remembered?: Pins; existing: Pins; written?: Pins; shipped: Pins }): { pins: Pins; own: Pins } {
  if (o.given === 'shipped') return { pins: { ...o.shipped }, own: {} };
  const refs: string[] = Object.values(PINNED_ACTIONS);
  // By action, not by ref: a release that moves a tag must not read its predecessor's SHA as the team's.
  const wrote = (ref: string, sha: string): boolean => Object.entries(o.written ?? {}).some(([r, s]) => s === sha && actionOf(r) === actionOf(ref));
  const pins: Pins = {};
  const own: Pins = Object.fromEntries(Object.entries(o.remembered ?? {}).filter(([ref]) => !refs.includes(ref)));
  for (const ref of refs) {
    const inFile = o.existing[ref];
    const changed = inFile !== undefined && (o.remembered === undefined || !wrote(ref, inFile)) ? inFile : undefined;
    const sha = o.given?.[ref] ?? changed ?? o.remembered?.[ref] ?? o.shipped[ref]!;
    pins[ref] = sha;
    if (sha !== o.shipped[ref]) own[ref] = sha;
  }
  return { pins, own };
}
