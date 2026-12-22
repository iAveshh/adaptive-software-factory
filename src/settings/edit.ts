// One value of a factory.yaml text: read, set, unset. Only the text of that value changes, or one line is added;
// comments, order and line endings stay. Where that cannot be done, EditError says which line to change by hand.
import { isDeepStrictEqual } from 'node:util';
import { isAlias, isMap, isScalar, isSeq, parse, parseDocument, stringify, visit, type Node, type Pair, type YAMLMap, type YAMLSeq } from 'yaml';
import { factoryConfigSchema } from '../config/schema.js';
import { SETTINGS, type Setting } from './catalog.js';

/** Its message is one plain line. */
export class EditError extends Error {}

export type Segment = string | number;

/** `agents[0].model` or `needs["my.db"].type` as its parts; undefined when it is no path. */
export function segmentsOf(path: string): Segment[] | undefined {
  const out: Segment[] = [];
  const part = /(?:^|\.)([A-Za-z_][A-Za-z0-9_-]*)|\[(\d+)\]|\["((?:[^"\\]|\\.)*)"\]/y;
  while (part.lastIndex < path.length) {
    const m = part.exec(path);
    if (m === null) return undefined;
    out.push(m[1] ?? (m[2] !== undefined ? Number(m[2]) : m[3]!.replace(/\\(.)/g, '$1')));
  }
  // A key that would change the object itself and not its data.
  return out.length === 0 || typeof out[0] !== 'string' || out.includes('__proto__') ? undefined : out;
}

/** The parts of a catalog path: `[]` for any entry of a list, `<name>` and `<input>` for a key. */
const pattern = (path: string): string[] => path.split('.').flatMap((p) => (p.endsWith('[]') ? [p.slice(0, -2), '[]'] : [p]));

/** `agents[0].model` to the catalog's `agents[].model`; undefined for a name that is no setting. */
export function catalogEntry(path: string): Setting | undefined {
  const segments = segmentsOf(path);
  if (segments === undefined) return undefined;
  const found = SETTINGS.filter((s) => {
    const want = pattern(s.path);
    return want.length === segments.length && want.every((w, i) => (w === '[]' ? typeof segments[i] === 'number' : typeof segments[i] === 'string' && (w === segments[i] || w.startsWith('<'))));
  });
  // A key with an entry of its own (`local.pack`) is not an `<input>`.
  return found.find((s) => !s.path.includes('<input>')) ?? found[0];
}

type Schema = { def: { type: string; innerType?: Schema; in?: Schema; shape?: Record<string, Schema>; catchall?: Schema; element?: Schema; valueType?: Schema; options?: Schema[]; values?: unknown[] } };

function unwrap(s: Schema | undefined): Schema | undefined {
  while (s !== undefined && ['optional', 'default', 'prefault', 'nullable', 'pipe'].includes(s.def.type)) s = s.def.innerType ?? s.def.in;
  return s;
}

function schemaAt(segments: Segment[]): Schema | undefined {
  let s = unwrap(factoryConfigSchema as unknown as Schema);
  for (const seg of segments) {
    const def = s?.def;
    if (def?.type === 'object') s = unwrap(def.shape![String(seg)] ?? def.catchall);
    else if (def?.type === 'array') s = unwrap(def.element);
    else if (def?.type === 'record') s = unwrap(def.valueType);
    else return undefined;
  }
  return s;
}

function wantsString(s: Schema | undefined): boolean {
  const def = unwrap(s)?.def;
  if (def === undefined) return false;
  if (def.type === 'union') return def.options!.every(wantsString);
  if (def.type === 'literal') return def.values!.every((v) => typeof v === 'string');
  return def.type === 'string' || def.type === 'enum';
}

/** The value a person typed, as the schema wants it at this path: a string as it is, anything else as YAML. */
export function readValue(path: string, typed: string): unknown {
  if (wantsString(schemaAt(segmentsOf(path) ?? []))) return typed;
  try {
    return parse(typed) as unknown;
  } catch {
    throw new EditError(`the value of ${path} is not valid YAML`);
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The value at `path` of parsed YAML; undefined when it is not there. */
export function getSetting(data: unknown, segments: Segment[]): unknown {
  return segments.reduce<unknown>((o, s) => (typeof s === 'number' ? (Array.isArray(o) ? o[s] : undefined) : isObj(o) && Object.hasOwn(o, s) ? o[s] : undefined), data);
}

// ---------- the text ----------

interface Source {
  text: string;
  eol: string;
  root: YAMLMap;
}

const lineOf = (text: string, at: number): number => text.slice(0, at).split('\n').length;
const start = (node: unknown): number => (node as Node).range![0];
const cannot = (text: string, at: number, why: string): EditError => new EditError(`${why}: change line ${lineOf(text, at)} of factory.yaml by hand`);

function read(text: string): Source {
  const doc = parseDocument(text);
  if (doc.errors.some((e) => e.code === 'MULTIPLE_DOCS')) throw new EditError('factory.yaml holds more than one document: change it by hand');
  if (doc.errors.length > 0) throw new EditError('factory.yaml is not valid YAML');
  if (!isMap(doc.contents)) throw new EditError('factory.yaml is not a map of settings');
  return { text, eol: text.includes('\r\n') ? '\r\n' : '\n', root: doc.contents };
}

/** An anchor, alias or merge key means one text holds more than one value. */
function plainNode(s: Source, node: unknown): void {
  if (node === null || node === undefined) return;
  if (isAlias(node)) throw cannot(s.text, start(node), 'the value is an alias');
  if ((node as { anchor?: string }).anchor !== undefined) throw cannot(s.text, start(node), 'the value has an anchor');
  if (isMap(node) && node.items.some((p) => isScalar(p.key) && p.key.value === '<<')) throw cannot(s.text, start(node), 'the map uses a merge key');
}

/** Where the value's own text ends: a block list or map ends at its last value, before the comments that follow. */
function lastEnd(node: unknown): number | undefined {
  if (node === null || node === undefined) return undefined;
  if ((isMap(node) || isSeq(node)) && node.flow !== true && node.items.length > 0) {
    const last = node.items[node.items.length - 1] as Pair | Node;
    return isMap(node) ? (lastEnd((last as Pair).value) ?? (last as Pair<Node, Node>).key.range![1]) : lastEnd(last);
  }
  const [from, to] = (node as Node).range!;
  return from === to ? undefined : to;
}

/** The start of the line after `at`, or the end of the text. */
function nextLine(text: string, at: number): number {
  if (text[at - 1] === '\n') return at;
  const i = text.indexOf('\n', at);
  return i < 0 ? text.length : i + 1;
}

const column = (text: string, at: number): number => at - (text.lastIndexOf('\n', at - 1) + 1);

/** A value on one line. */
function flow(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(flow).join(', ')}]`;
  if (isObj(v)) {
    const entries = Object.entries(v).map(([k, x]) => `${JSON.stringify(k)}: ${flow(x)}`);
    return entries.length === 0 ? '{}' : `{ ${entries.join(', ')} }`;
  }
  return JSON.stringify(v) ?? 'null';
}

/** The text of a new value, in the quotes of the old one. */
function written(v: unknown, old?: unknown): string {
  if (Array.isArray(v) || isObj(v)) return flow(v);
  const type = isScalar(old) ? old.type : undefined;
  if (typeof v === 'string' && type === 'QUOTE_DOUBLE') return JSON.stringify(v);
  if (typeof v === 'string' && type === 'QUOTE_SINGLE' && !/[\u0000-\u001f]/.test(v)) return `'${v.replaceAll("'", "''")}'`;
  return stringify(v, { lineWidth: 0, blockQuote: false, doubleQuotedAsJSON: true }).replace(/\n$/, '');
}

/** The lines of `rest` under a new key or entry, down to the value. */
function block(rest: Segment[], value: unknown, indent: number): string[] {
  const [head, ...tail] = rest as [Segment, ...Segment[]];
  const pad = ' '.repeat(indent);
  if (typeof head === 'number') {
    if (tail.length === 0) return [`${pad}- ${written(value)}`];
    const [first, ...more] = block(tail, value, indent + 2) as [string, ...string[]];
    return [`${pad}- ${first.slice(indent + 2)}`, ...more];
  }
  const key = `${pad}${written(head)}:`;
  return tail.length === 0 ? [`${key} ${written(value)}`] : [key, ...block(tail, value, indent + 2)];
}

const splice = (text: string, from: number, to: number, insert: string): string => text.slice(0, from) + insert + text.slice(to);

/** New lines after the line that ends at `end`. */
function addLines(s: Source, end: number, lines: string[]): string {
  const at = nextLine(s.text, end);
  const before = at === s.text.length && !s.text.endsWith('\n') ? s.eol : '';
  return splice(s.text, at, at, before + lines.map((l) => l + s.eol).join(''));
}

/** The place of the `:` after a key. */
const colon = (s: Source, key: unknown): number => s.text.indexOf(':', (key as Node).range![1]);

/** Replaces the value of `pair`, or of the list entry `node`. */
function replace(s: Source, node: unknown, value: unknown, pair?: Pair): string {
  const end = lastEnd(node);
  const after = pair === undefined ? undefined : colon(s, pair.key) + 1;
  const sameLine = end !== undefined && (after === undefined || (!s.text.slice(after, start(node)).includes('\n') && !((isMap(node) || isSeq(node)) && node.flow !== true)));
  if (sameLine) {
    const cut = s.text.slice(start(node), end);
    const next = written(value, node) + (cut.endsWith('\n') ? s.eol : '');
    return splice(s.text, start(node), end, next);
  }
  if (after === undefined) throw cannot(s.text, start(node), 'the value cannot be replaced');
  // The value is below its key, or there is none: it goes next to the key, and a comment there stays behind it.
  const comment = /^[ \t]*(#[^\r\n]*)?(?=\r?\n|$)/.exec(s.text.slice(after));
  const note = comment?.[1] === undefined ? '' : ` ${comment[1]}`;
  if (end === undefined) return splice(s.text, after, after + (comment?.[0].length ?? 0), ` ${written(value)}${note}`);
  const cut = s.text.slice(after, end);
  return splice(s.text, after, end, ` ${written(value)}${note}${cut.endsWith('\n') ? s.eol : ''}`);
}

function edited(s: Source, segments: Segment[], value: unknown): string {
  let node: unknown = s.root;
  let pair: Pair | undefined;
  for (let i = 0; i < segments.length; i++) {
    plainNode(s, node);
    const seg = segments[i]!;
    const rest = segments.slice(i);
    if ((isMap(node) || isSeq(node)) && node.flow === true) {
      // An empty one is replaced whole.
      if (node.items.length > 0 || pair === undefined) throw cannot(s.text, start(node), 'the value is inside a flow map or list');
      const after = colon(s, pair.key) + 1;
      const indent = column(s.text, start(pair.key)) + 2;
      return splice(s.text, after, lastEnd(node)!, block(rest, value, indent).map((l) => s.eol + l).join(''));
    }
    if (typeof seg === 'string' && isMap(node)) {
      const found: Pair | undefined = node.items.find((p) => isScalar(p.key) && String(p.key.value) === seg);
      if (found === undefined) return addLines(s, lastEnd(node)!, block(rest, value, column(s.text, start(node.items[0]!.key))));
      [pair, node] = [found, found.value];
    } else if (typeof seg === 'number' && isSeq(node)) {
      const seq: YAMLSeq = node;
      if (seg > seq.items.length) throw new EditError(`there is no entry ${seg}: the list has ${seq.items.length}`);
      if (seg === seq.items.length) return addLines(s, lastEnd(seq)!, block(rest, value, column(s.text, s.text.lastIndexOf('-', start(seq.items[0]) - 1))));
      [pair, node] = [undefined, seq.items[seg]];
    } else if (pair !== undefined && (node === null || (isScalar(node) && node.value === null))) {
      const indent = column(s.text, start(pair.key)) + 2;
      const end = lastEnd(node) ?? colon(s, pair.key) + 1;
      // The `null` or `~` that stands there goes; a comment on the line stays.
      const cleared = splice(s.text, colon(s, pair.key) + 1, end, '');
      return addLines({ ...s, text: cleared }, colon(s, pair.key) + 1, block(rest, value, indent));
    } else {
      throw cannot(s.text, node === null || node === undefined ? 0 : start(node), 'the setting cannot be added here');
    }
  }
  plainNode(s, node);
  if (node !== null && node !== undefined) {
    visit(node as Node, {
      Node: (_k, n) => {
        if ((n as { anchor?: string }).anchor !== undefined) throw cannot(s.text, start(n), 'the value has an anchor');
      },
    });
  }
  return replace(s, node, value, pair);
}

/** `after` must parse to `before` with only this change. */
function checked(before: string, after: string, segments: Segment[], value: unknown): string {
  const want = parse(before) as unknown;
  let o = want as Record<Segment, unknown>;
  for (const [i, seg] of segments.slice(0, -1).entries()) {
    o[seg] ??= typeof segments[i + 1] === 'number' ? [] : {};
    o = o[seg] as Record<Segment, unknown>;
  }
  o[segments[segments.length - 1]!] = value;
  let got: unknown;
  try {
    got = parse(after);
  } catch {
    got = undefined;
  }
  if (!isDeepStrictEqual(got, want)) throw new EditError('the file cannot be changed without rewriting it: change the line by hand');
  return after;
}

/** The new text; throws EditError with one plain line when only a rewrite of the file could do it. */
export function setSetting(text: string, path: string, value: unknown): string {
  const segments = segmentsOf(path);
  if (segments === undefined) throw new EditError(`${path} is no setting`);
  return checked(text, edited(read(text), segments, value), segments, value);
}

/** Without the setting, and without the parents that are then empty. The same text when it is not there. */
export function unsetSetting(text: string, path: string): string {
  const segments = segmentsOf(path);
  if (segments === undefined) throw new EditError(`${path} is no setting`);
  const s = read(text);
  const nodes: unknown[] = [s.root];
  for (const seg of segments) {
    const node = nodes[nodes.length - 1];
    plainNode(s, node);
    const next = typeof seg === 'string' && isMap(node) ? node.items.find((p) => isScalar(p.key) && String(p.key.value) === seg) : typeof seg === 'number' && isSeq(node) ? node.items[seg] : undefined;
    if (next === undefined) return text;
    nodes.push(typeof seg === 'string' ? (next as Pair).value : next);
  }
  // The highest level that would be left empty goes as a whole.
  let depth = segments.length - 1;
  while (depth > 0 && (nodes[depth] as YAMLMap).items.length === 1) depth -= 1;
  const parent = nodes[depth] as YAMLMap | YAMLSeq;
  if (parent.flow === true) throw cannot(s.text, start(parent), 'the value is inside a flow map or list');
  const seg = segments[depth]!;
  const index = typeof seg === 'number' ? seg : (parent as YAMLMap).items.findIndex((p) => isScalar(p.key) && String(p.key.value) === seg);
  const item = parent.items[index] as Pair | Node;
  const head = isMap(parent) ? start((item as Pair).key) : start(item);
  const end = isMap(parent) ? (lastEnd((item as Pair).value) ?? colon(s, (item as Pair).key) + 1) : lastEnd(item)!;
  const lineStart = s.text.lastIndexOf('\n', head - 1) + 1;
  let out: string;
  if (isMap(parent) && s.text.slice(lineStart, head).trim() !== '') {
    // The first key of a list entry: the next key moves up to the dash.
    out = splice(s.text, head, start((parent.items[index + 1] as Pair).key), '');
  } else {
    const from = isMap(parent) ? lineStart : s.text.lastIndexOf('\n', s.text.lastIndexOf('-', head - 1)) + 1;
    out = splice(s.text, from, nextLine(s.text, end), '');
  }
  const want = parse(text) as unknown;
  const holder = getSetting(want, segments.slice(0, depth)) as Record<Segment, unknown>;
  if (Array.isArray(holder)) holder.splice(seg as number, 1);
  else delete holder[seg];
  if (!isDeepStrictEqual(parse(out), want)) throw new EditError('the file cannot be changed without rewriting it: change the line by hand');
  return out;
}
