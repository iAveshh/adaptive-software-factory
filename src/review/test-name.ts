/**
 * Does a file of the reviewed commit hold a test of this name, and does that test run? A small reader of the text, not a
 * parser: comments and strings are told apart, a skip is looked for on the test, around it and in its body. What it
 * cannot tell (a conditional skip) counts as skipped. Seen as far as this file only, never a test config.
 *
 * The name may also be the one a test run prints: with the titles of the groups around it, and with the placeholder of a
 * table or loop title filled in. What fills it must stand in the table or list of this file, so a made-up case name is
 * not found.
 */

import { sliceSafe } from '../cli/pr-body.js';

export type TestFound = 'runs' | 'skipped' | 'absent';

/** A shorter name, or one of these words, says nothing about which test is meant. */
const NAME_MIN = 5;
const GENERIC = new Set(['async', 'await', 'const', 'default', 'describe', 'error', 'expect', 'export', 'false', 'function', 'import', 'return', 'should',
  'status', 'string', 'success', 'tests', 'value', 'works']);

type Family = 'js' | 'python' | 'go' | 'rust' | 'java' | 'csharp' | 'swift' | 'php' | 'ruby' | 'elixir' | 'other';

const FAMILIES: Record<string, Family> = {
  js: 'js', jsx: 'js', ts: 'js', tsx: 'js', mjs: 'js', cjs: 'js', mts: 'js', cts: 'js', py: 'python', go: 'go', rs: 'rust', java: 'java', kt: 'java',
  scala: 'java', groovy: 'java', cs: 'csharp', swift: 'swift', php: 'php', rb: 'ruby', ex: 'elixir', exs: 'elixir',
};

export const tooShort = (name: string): string | null => {
  const n = squash(name);
  if (n.length < NAME_MIN) return `the test name is too short to find (at least ${NAME_MIN} characters)`;
  return GENERIC.has(n.toLowerCase()) ? 'the test name is too generic to say which test is meant' : null;
};

const squash = (s: string): string => s.replace(/\s+/g, ' ').trim();
const escaped = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const blank = (s: string): string => s.replace(/[^\n]/g, ' ');

/** Before a `/`, these mean a regular expression starts there and not a division (not `<` or `}`: JSX). */
const REGEX_BEFORE = /(?:^|[(,=:[!&|?{;+\-*%~^]|=>|(?<![\w$.])(?:return|typeof|case|do|else|in|of|delete|void|instanceof|new|yield|await|throw))\s*$/;
/** The regular expression literal at `i`, on one line; its end, or 0 when there is none. */
function regexEnd(text: string, i: number): number {
  for (let j = i + 1, set = false; j < text.length && text[j] !== '\n'; j++) {
    if (text[j] === '\\') j++;
    else if (text[j] === '[') set = true;
    else if (text[j] === ']') set = false;
    else if (text[j] === '/' && !set) return j + 1;
  }
  return 0;
}

/** `code`: comments blanked. `bare`: the text of strings blanked too. Both as long as the text. */
function lex(text: string, family: Family): { code: string; bare: string } {
  if (family === 'other') {
    const code = text.split('\n').map((l) => (/^\s*(?:\/\/|#|--|;|%|\/\*|\*)/.test(l) ? blank(l) : l)).join('\n');
    return { code, bare: code };
  }
  const hash = family === 'python' || family === 'ruby' || family === 'elixir';
  const slashes = !hash;
  const triple = family === 'python' || family === 'java' || family === 'csharp' || family === 'swift' || family === 'elixir';
  let code = '';
  let bare = '';
  let i = 0;
  const comment = (end: number): void => {
    const s = blank(text.slice(i, end));
    code += s;
    bare += s;
    i = end;
  };
  const until = (mark: string, from: number): number => {
    const at = text.indexOf(mark, from);
    return at < 0 ? text.length : at;
  };
  let end = 0;
  while (i < text.length) {
    const c = text[i]!;
    const two = text.slice(i, i + 2);
    if (slashes && two === '/*') comment(Math.min(text.length, until('*/', i + 2) + 2));
    else if ((slashes && two === '//') || (hash && c === '#') || (family === 'php' && c === '#' && two !== '#[')) comment(until('\n', i));
    else if (family === 'ruby' && /^=begin\b/.test(text.slice(i, i + 7)) && (i === 0 || text[i - 1] === '\n')) comment(until('\n=end', i) + 5);
    else if (family === 'js' && c === '/' && REGEX_BEFORE.test(bare.slice(Math.max(0, bare.length - 40))) && (end = regexEnd(text, i)) > 0) {
      code += text.slice(i, end);
      bare += `/${blank(text.slice(i + 1, end - 1))}/`;
      i = end;
    } else if (c === '\\') {
      code += two;
      bare += two;
      i += 2;
    } else if (triple && (text.startsWith('"""', i) || text.startsWith("'''", i))) {
      const mark = text.slice(i, i + 3);
      const end = until(mark, i + 3);
      code += text.slice(i, end + 3);
      bare += mark + blank(text.slice(i + 3, end)) + (end < text.length ? mark : '');
      i = end + 3;
    } else if (c === '"' || c === '`' || (c === "'" && (family !== 'rust' || /^'(?:\\.|[^'\\\n])'/.test(text.slice(i, i + 4))))) {
      // Only a backtick string runs over lines; a quote with no partner (a regex, an apostrophe) ends with its line.
      let j = i + 1;
      while (j < text.length && text[j] !== c && (c === '`' || text[j] !== '\n')) j += text[j] === '\\' ? 2 : 1;
      const closed = text[j] === c;
      code += text.slice(i, closed ? j + 1 : j);
      bare += c + blank(text.slice(i + 1, j)) + (closed ? c : '');
      i = closed ? j + 1 : j;
    } else {
      code += c;
      bare += c;
      i++;
    }
  }
  return { code, bare };
}

/** The end of the bracket that opens at `open`; the end of the text when it never closes. */
function closeOf(bare: string, open: number): number {
  const a = bare[open]!;
  const b = a === '(' ? ')' : '}';
  for (let i = open, depth = 0; i < bare.length; i++) {
    if (bare[i] === a) depth++;
    else if (bare[i] === b && --depth === 0) return i;
  }
  return bare.length;
}

const skipSpace = (s: string, i: number): number => {
  while (/\s/.test(s[i] ?? '')) i++;
  return i;
};

/** The string literal at `i` (and those joined to it with `+`), unescaped. */
function literal(code: string, i: number): { value: string; end: number } | null {
  const q = code[i];
  if (q !== "'" && q !== '"' && q !== '`') return null;
  let j = i + 1;
  while (j < code.length && code[j] !== q) j += code[j] === '\\' ? 2 : 1;
  if (j >= code.length) return null;
  const value = code.slice(i + 1, j).replace(/\\(['"`\\])/g, '$1');
  const plus = skipSpace(code, j + 1);
  const next = code[plus] === '+' ? literal(code, skipSpace(code, plus + 1)) : null;
  return next === null ? { value, end: j + 1 } : { value: value + next.value, end: next.end };
}

/** Every bracket of `bare` and its partner, in one pass: the closing one of an opening one and the other way. */
function pairs(bare: string): Map<number, number> {
  const out = new Map<number, number>();
  const open: number[] = [];
  for (const m of bare.matchAll(/[()[\]{}]/g)) {
    if ('([{'.includes(m[0])) open.push(m.index);
    else {
      const at = open.pop();
      if (at !== undefined) out.set(at, m.index).set(m.index, at);
    }
  }
  return out;
}

interface Values { strings: string[]; numbers: string[] }

/** The strings and numbers written between `from` and `to`, added to `out`. Comments are blanked, so they give none. */
function valuesIn(code: string, bare: string, from: number, to: number, out: Values = { strings: [], numbers: [] }): Values {
  const part = bare.slice(from, to);
  for (let i = 0; i < part.length; i++) {
    const q = part[i]!;
    if (q !== "'" && q !== '"' && q !== '`') continue;
    const end = part.indexOf(q, i + 1);
    if (end < 0) break;
    out.strings.push(code.slice(from + i + 1, from + end).replace(/\\(['"`\\])/g, '$1'));
    i = end;
  }
  for (const m of part.matchAll(/(?<![\w$.])-?\d[\d_]*(?:\.\d+)?(?![\w$])/g)) out.numbers.push(m[0].replace(/_/g, ''));
  return out;
}

/** The values of a tagged table (`each` with a backtick): what its `${...}` hold. */
function taggedValues(text: string): Values {
  const out: Values = { strings: [], numbers: [] };
  for (const m of text.replace(/^\s*\/\/.*$/gm, '').matchAll(/\$\{([^{}]*)\}/g)) {
    const { code, bare } = lex(m[1]!, 'js');
    valuesIn(code, bare, 0, code.length, out);
  }
  return out;
}

/** What can stand at a placeholder: one of `values`, or (`null`) any whole number. */
type Slot = { values: Set<string>; lengths: number[] } | null;
type Token = string | Slot;
type Kind = 'text' | 'number' | 'quoted' | 'named';

/** A `$name` value longer than this is printed cut, with `…` (the test runner's default). */
const NAMED_CUT = 40;

function slot(v: Values, kind: Kind): Slot {
  const strings = kind === 'number' ? [] : kind === 'quoted' ? v.strings.flatMap((s) => [`'${s}'`, `"${s}"`]) : v.strings;
  const cut = kind === 'named' ? v.strings.filter((s) => s.length > NAMED_CUT).map((s) => `${sliceSafe(s, NAMED_CUT - 1)}…`) : [];
  const values = new Set([...strings, ...cut, ...v.numbers].map(squash).filter((s) => s !== ''));
  return { values, lengths: [...new Set([...values].map((s) => s.length))] };
}

/** Steps of placeholder matching for one name in one file: past them, a title with a placeholder is not matched. */
const STEPS = 2_000_000;

/** Where in `name` the title `tokens` can end when it starts at one of `starts`. Sets of places, so nothing backtracks. */
function matchTitle(name: string, starts: Iterable<number>, tokens: Token[], budget: { steps: number }): Set<number> {
  let at = new Set(starts);
  for (const t of tokens) {
    const next = new Set<number>();
    for (const p of at) {
      if (typeof t === 'string') {
        if (name.startsWith(t, p)) next.add(p + t.length);
        continue;
      }
      if (budget.steps <= 0) return new Set();
      if (t === null) {
        for (let q = p; /\d/.test(name[q] ?? ''); q++, budget.steps--) next.add(q + 1);
        continue;
      }
      for (const n of t.lengths) {
        budget.steps--;
        if (p + n <= name.length && t.values.has(name.slice(p, p + n))) next.add(p + n);
      }
    }
    at = next;
    if (at.size === 0) break;
  }
  return at;
}

/** Between a group's title and what is in it, as a person writes it or a run prints it. */
const SEPARATORS = [' > ', ' › ', ' '];
const after = (name: string, ends: Iterable<number>): number[] =>
  [...ends].flatMap((e) => SEPARATORS.filter((s) => name.startsWith(s, e)).map((s) => e + s.length));

/** A loop of the file: where its body is, the names it binds and the list it goes over. */
interface Loop { from: number; to: number; vars: Set<string>; list: Range | null }

const words = (s: string): Set<string> => new Set(s.match(/[A-Za-z_$][\w$]*/g) ?? []);

/** The `for ... of`, `forEach` and `map` loops, in the order they start. */
function loopsOf(code: string, bare: string, pair: Map<number, number>): Loop[] {
  const out: Loop[] = [];
  for (const m of bare.matchAll(/(?<![\w$.])for\s*(?:await\s*)?\(|\.\s*(?:forEach|map)\s*\(/g)) {
    const open = m.index + m[0].length - 1;
    const close = pair.get(open) ?? bare.length;
    if (m[0].startsWith('for')) {
      const head = /^\s*(?:const|let|var)\s+([\s\S]*?)\s+of\s+/.exec(code.slice(open + 1, Math.min(close, open + 400)));
      if (head === null) continue;
      let start = skipSpace(code, close + 1);
      // Without braces the body is the call that follows at once.
      if (code[start] !== '{') start += /^[\w$.\s]{0,200}\(/.exec(code.slice(start, start + 201))?.[0].length ?? 0;
      if (code[start] !== '{') start--;
      out.push({ from: close, to: pair.get(start) ?? close, vars: words(head[1]!), list: [open + 1 + head[0].length, close] });
      continue;
    }
    const start = code.slice(open + 1, open + 200);
    const param = /^\s*(?:async\s+)?(?:function\b[^(]*)?\(\s*(\{[^}]*\}|\[[^\]]*\]|[A-Za-z_$][\w$]*)/.exec(start) ?? /^\s*(?:async\s+)?([A-Za-z_$][\w$]*)\s*=>/.exec(start);
    if (param === null) continue;
    // What the loop is called on: an array written here, or a name.
    let end = m.index;
    while (/\s/.test(bare[end - 1] ?? '')) end--;
    let from = end;
    if (bare[end - 1] === ']') from = pair.get(end - 1) ?? end;
    else while (from > 0 && end - from < 100 && /[\w$]/.test(bare[from - 1]!)) from--;
    const owned = /[\w$.)\]]/.test(bare[from - 1] ?? '');
    out.push({ from: open, to: close, vars: words(param[1]!), list: from < end && !owned ? [from, end] : null });
  }
  return out;
}

/**
 * The titles of the calls of one file as tokens. The source of a value is the table of an `each` or the list of a loop
 * around the call: written there, or the `const` of that name above it. Anything else gives no value.
 */
function titles(code: string, bare: string): (title: string, at: number, each: Each | null, template: boolean) => Token[] {
  let pair: Map<number, number> | undefined;
  let consts: Map<string, number[]> | undefined;
  let loops: Loop[] | undefined;
  let nextLoop = 0;
  const around: Loop[] = [];
  const read = new Map<string, Values>();
  const slots = new Map<Values, Map<Kind, Slot>>();
  const none: Values = { strings: [], numbers: [] };
  const brackets = (): Map<number, number> => (pair ??= pairs(bare));
  const cached = (key: string, make: () => Values): Values => read.get(key) ?? read.set(key, make()).get(key)!;
  const slotOf = (v: Values, kind: Kind): Slot => {
    const mine = slots.get(v) ?? slots.set(v, new Map()).get(v)!;
    return mine.get(kind) ?? mine.set(kind, slot(v, kind)).get(kind)!;
  };

  /** The values of the list written at `range`, seen from the call at `at`. */
  const listed = ([from, to]: Range, at: number): Values => {
    const start = skipSpace(code, from);
    if (code[start] === '[') return cached(`${start}`, () => valuesIn(code, bare, start, to));
    const name = /^([A-Za-z_$][\w$]*)(?:\s+as\s+const)?\s*$/.exec(code.slice(start, Math.min(to, start + 200)))?.[1];
    if (name === undefined) return none;
    if (consts === undefined) {
      consts = new Map();
      for (const m of code.matchAll(/(?<![\w$.])const\s+([A-Za-z_$][\w$]*)\s*(?::[^=;\n]{0,200})?=\s*(?=[[{])/g)) {
        if (bare[m.index] !== 'c') continue;
        const all = consts.get(m[1]!) ?? consts.set(m[1]!, []).get(m[1]!)!;
        all.push(m.index + m[0].length);
      }
    }
    const value = [...(consts.get(name) ?? [])].reverse().find((p) => p < at);
    return value === undefined ? none : cached(`${value}`, () => valuesIn(code, bare, value, brackets().get(value) ?? value));
  };

  /** The values of a loop variable (`c`, `c.name`) used at `at`; calls come in the order of the file. */
  const looped = (expression: string, at: number): Values => {
    const root = /^\s*([A-Za-z_$][\w$]*)(?:\??\.[A-Za-z_$][\w$]*|\[\d+\])*\s*$/.exec(expression)?.[1];
    if (root === undefined) return none;
    loops ??= loopsOf(code, bare, brackets());
    // `around` is kept to the loops that hold the place read, the innermost last.
    const leave = (p: number): void => {
      while (around.length > 0 && around.at(-1)!.to < p) around.pop();
    };
    for (; nextLoop < loops.length && loops[nextLoop]!.from < at; nextLoop++) {
      leave(loops[nextLoop]!.from);
      around.push(loops[nextLoop]!);
    }
    leave(at);
    let n = around.length - 1;
    while (n >= 0 && !around[n]!.vars.has(root)) n--;
    const loop = around[n];
    return loop?.list == null ? none : listed(loop.list, at);
  };

  return (title, at, each, template) => {
    const marks = each === null ? (template ? /\$\{([^{}]*)\}/g : null) : /\$\{([^{}]*)\}|%[%#$sidfjpo]|\$(?:\d+|[A-Za-z_]\w*(?:\.\w+)*)/g;
    if (marks === null) return [];
    const table = (): Values => (each!.tagged !== undefined ? cached(`t${each!.tagged[0]}`, () => taggedValues(code.slice(...each!.tagged!)))
      : listed(each!.list!, at));
    const out: Token[] = [];
    let last = 0;
    for (const m of title.matchAll(marks)) {
      if (out.length > 40) return [];
      out.push(title.slice(last, m.index));
      last = m.index + m[0].length;
      const mark = m[0];
      if (mark.startsWith('${')) out.push(template ? slotOf(looped(m[1]!, at), 'text') : mark);
      else if (mark === '%%') out.push('%');
      else if (mark === '%#' || mark === '%$') out.push(null);
      else if (mark.startsWith('%')) out.push(slotOf(table(), mark === '%s' ? 'text' : /%[idf]/.test(mark) ? 'number' : 'quoted'));
      else out.push(slotOf(table(), 'named'));
    }
    if (last === 0) return [];
    out.push(title.slice(last));
    return out.map((t, i) => {
      if (typeof t !== 'string') return t;
      const one = t.replace(/\s+/g, ' ');
      return i === 0 ? one.trimStart() : i === out.length - 1 ? one.trimEnd() : one;
    });
  };
}

/** The table of an `each` call: written in brackets, or a tagged template. */
interface Each { list?: Range; tagged?: Range }

interface Hit { at: number; skipped: boolean }
type Range = [number, number];
const inside = (ranges: Range[], at: number): boolean => ranges.some(([a, b]) => at > a && at < b);

/** The end of the type argument (`test<Ctx>(...)`) that opens at `i`; `i` when there is none. */
function typeArgsEnd(bare: string, i: number): number {
  if (bare[i] !== '<') return i;
  for (let j = i, depth = 0; j < i + 300 && j < bare.length; j++) {
    if (bare[j] === '<') depth++;
    else if (bare[j] === '>' && bare[j - 1] !== '=' && --depth === 0) return j + 1;
  }
  return i;
}

/** Whether a body follows the title that ends at `at`: something to call, after the options when there are some. */
function hasBody(code: string, bare: string, at: number): boolean {
  let i = skipSpace(code, at);
  if (code[i] !== ',') return false;
  i = skipSpace(code, i + 1);
  if (code[i] === '{') {
    i = skipSpace(code, closeOf(bare, i) + 1);
    if (code[i] !== ',') return false;
    i = skipSpace(code, i + 1);
  }
  return !/^(?:[){\d]|(?:undefined|null)\b|$)/.test(code.slice(i, i + 12));
}

/**
 * JavaScript and TypeScript: the name is the title of a test call (its quoted first argument, or that with its
 * placeholders filled in), alone or after the titles of the groups around it, and the file's path. A test runs when it
 * has a body and nothing skips it; a group (describe) when such a test is inside it.
 */
function jsHits(path: string, code: string, bare: string, name: string): Hit[] {
  const starts = [0, ...[path, path.slice(path.lastIndexOf('/') + 1)].flatMap((p) => after(name, name.startsWith(p) ? [p.length] : []))];
  const tokens = titles(code, bare);
  const budget = { steps: STEPS };
  /** The groups around the call that is read, each with where its titles can end in `name`. */
  const groups: { end: number; ends: Set<number> }[] = [];
  const found: (Hit & { end: number; group: boolean })[] = [];
  const skippedGroups: Range[] = [];
  /** Where the tests that run are. */
  const running: number[] = [];
  const call = /(?<![\w$.])(?:t\.|Deno\.)?(it|test|specify|describe|context|suite|xit|xtest|xspecify|xdescribe|xcontext|fit|fdescribe)(?![\w$])/g;
  for (const m of code.matchAll(call)) {
    if (bare.slice(m.index, m.index + m[0].length) !== m[0]) continue; // inside a string
    const mods: string[] = [];
    let i = m.index + m[0].length;
    /** A modifier that takes its own brackets before the call's: each(...), skipIf(...). */
    let group = false;
    let each: Each | null = null;
    for (;;) {
      i = skipSpace(code, i);
      const word = /^\.\s*([A-Za-z]+)/.exec(code.slice(i, i + 40));
      if (word !== null) {
        mods.push(word[1]!);
        group = /^(?:each|for|skipIf|runIf)$/.test(word[1]!);
        i += word[0].length;
      } else if (code[i] === '`' && group) {
        const table = literal(code, i);
        if (table === null) break;
        each = { tagged: [i, table.end] };
        i = table.end;
        group = false;
      } else if (code[i] === '(' && group) {
        const close = closeOf(bare, i);
        if (/^(?:each|for)$/.test(mods.at(-1)!)) each = { list: [i + 1, close] };
        i = close + 1;
        group = false;
      } else break;
    }
    i = skipSpace(code, typeArgsEnd(bare, i));
    if (code[i] !== '(') continue;
    const end = closeOf(bare, i);
    const isGroup = /describe|context|suite/.test(m[1]!) || mods.includes('describe');
    const at = skipSpace(code, i + 1);
    const title = literal(code, at);
    // A title that is not a literal (`it(c.name, ...)`): its end is the first comma of the call.
    const comma = title === null ? bare.slice(at, end).indexOf(',') : -1;
    const past = title?.end ?? at + Math.max(0, comma);
    const skipped = m[1]!.startsWith('x') || mods.some((x) => /^(?:skip|skipIf|runIf|todo|fixme|fails|failing|ignore)$/.test(x))
      || /^\s*,\s*\{[^{}]*\b(?:skip|todo|ignore)\s*:(?!\s*false\b)/.test(code.slice(past, past + 300));
    if (skipped && isGroup) skippedGroups.push([m.index, end]);
    const off = skipped || (!isGroup && (!hasBody(code, bare, past) || /\b(?:this|t|ctx|context)\.skip\s*\(/.test(bare.slice(i, end))));
    if (!off && !isGroup) running.push(m.index);
    while (groups.length > 0 && groups.at(-1)!.end < m.index) groups.pop();
    const from = [...starts, ...after(name, groups.at(-1)?.ends ?? [])];
    const written = title === null ? '' : squash(title.value);
    const ends = written === '' ? new Set<number>() : matchTitle(name, from, [written], budget);
    const filled = title !== null ? tokens(title.value, m.index, each, code[at] === '`')
      : comma > 0 ? tokens(`\${${code.slice(at, at + comma)}}`, m.index, null, true) : [];
    if (filled.length > 0) for (const e of matchTitle(name, from, filled, budget)) ends.add(e);
    if (isGroup) groups.push({ end, ends });
    if (ends.has(name.length)) found.push({ at: m.index, end, group: isGroup, skipped: off });
  }
  const runs = running.filter((at) => !inside(skippedGroups, at));
  return found.map((h) => ({ at: h.at, skipped: h.skipped || inside(skippedGroups, h.at) || (h.group && !runs.some((at) => at > h.at && at < h.end)) }));
}

/** The annotations and decorators above a declaration, with its own line up to the name. */
function header(code: string, bare: string, at: number, end: number): string {
  let start = bare.lastIndexOf('\n', at) + 1;
  let depth = 0;
  while (start > 0) {
    const from = bare.lastIndexOf('\n', start - 2) + 1;
    const line = bare.slice(from, start - 1).trim();
    for (const c of line) depth += c === ')' || c === ']' ? 1 : c === '(' || c === '[' ? -1 : 0;
    if (depth <= 0 && line !== '' && !/^(?:@|#\[|\[|\)|\]|(?:public|private|protected|internal|static|final|open|override|suspend|async)\b[^;{}]*$)/.test(line)) break;
    start = from;
  }
  return code.slice(start, end);
}

/** The body that follows a declaration at `at`: the indented lines below it, or its braces. */
function body(bare: string, at: number, end: number, indented: boolean): Range {
  if (!indented) {
    const open = bare.indexOf('{', end);
    return open < 0 ? [end, end] : [open, closeOf(bare, open)];
  }
  const lineStart = bare.lastIndexOf('\n', at) + 1;
  const indent = /^[ \t]*/.exec(bare.slice(lineStart))![0].length;
  let i = bare.indexOf('\n', end);
  while (i >= 0) {
    const line = /^([ \t]*)([^\n]*)/.exec(bare.slice(i + 1, i + 2000))!;
    if (line[2] !== '' && line[1]!.length <= indent && !/^[)\]}]/.test(line[2]!)) return [at, i];
    i = bare.indexOf('\n', i + 1);
  }
  return [at, bare.length];
}

const SKIP_HEADER: Record<Family, RegExp> = {
  js: /(?!)/,
  python: /\b(?:skip|skipif|skipIf|skipUnless|xfail|expectedFailure)\b/,
  go: /(?!)/,
  rust: /#\[\s*ignore\b/,
  java: /@(?:Disabled|Ignore)|\benabled\s*=\s*false\b/,
  csharp: /\[\s*(?:Ignore|Explicit)\b|,\s*(?:Ignore|Explicit)\b|\bSkip\s*=/,
  swift: /\.disabled\b/,
  php: /@group\s+skip/,
  ruby: /(?!)/,
  elixir: /@(?:module)?tag\s+:?skip/,
  other: /(?!)/,
};
const SKIP_BODY = /pytest\.(?:skip|xfail)\s*\(|self\.skipTest\s*\(|raise\s+(?:unittest\.)?SkipTest|\b[tbf]\.(?:Skip|Skipf|SkipNow)\s*\(|Assert\.(?:Ignore|Skip|Inconclusive)\s*\(|XCTSkip|markTest(?:Skipped|Incomplete)|assumeTrue\s*\(\s*false|(?:^|\n)[ \t]*(?:skip|pending)\b/;

/** The declarations of a test function or method of this name, and whether the language takes it for a test. */
function declarations(family: Family, name: string): { at: RegExp; isTest: (head: string) => boolean } | null {
  const n = escaped(name);
  const starts = (re: RegExp): boolean => re.test(name);
  switch (family) {
    case 'python': return { at: new RegExp(`(?<![\\w$])(?:def|class)[ \\t]+${n}(?![\\w$])`, 'g'), isTest: () => starts(/^[Tt]est/) };
    case 'go': return { at: new RegExp(`(?<![\\w$])func[ \\t]+(?:\\([^)]*\\)[ \\t]*)?${n}[ \\t]*[\\[(]`, 'g'), isTest: () => starts(/^(?:Test|Fuzz|Example)/) };
    case 'rust': return { at: new RegExp(`(?<![\\w$])fn[ \\t]+${n}(?![\\w$])`, 'g'), isTest: (h) => /#\[[^\]]*test/.test(h) };
    case 'java': return { at: new RegExp(`(?<![\\w$])(?:void|fun|def)[ \\t]+\`?${n}\`?[ \\t]*\\(`, 'g'), isTest: (h) => /@(?:\w*Test|Property)\b/.test(h) || starts(/^test/) };
    case 'csharp': return { at: new RegExp(`(?<![\\w$])(?:void|Task|ValueTask)[ \\t]+${n}[ \\t]*\\(`, 'g'), isTest: (h) => /\[\s*(?:Fact|Theory|Test|TestCase|TestCaseSource|TestMethod|DataTestMethod)\b/.test(h) };
    case 'swift': return { at: new RegExp(`(?<![\\w$])func[ \\t]+${n}[ \\t]*\\(`, 'g'), isTest: (h) => /@Test\b/.test(h) || starts(/^test/) };
    case 'php': return { at: new RegExp(`(?<![\\w$])function[ \\t]+${n}[ \\t]*\\(`, 'g'), isTest: (h) => /#\[Test\b/.test(h) || starts(/^test/) };
    case 'ruby': return { at: new RegExp(`(?<![\\w$])def[ \\t]+${n}(?![\\w$?!])`, 'g'), isTest: () => starts(/^test_/) };
    case 'other': return { at: new RegExp(`(?<![\\w$])(?:function|func|fun|fn|def|sub|proc)[ \\t]+${n}(?![\\w$-])|(?<=^|\\n)[ \\t]*${n}[ \\t]*\\(\\)`, 'g'), isTest: () => true };
    default: return null;
  }
}

/** Every other language: a test function of this name, or a test call (`test("name")`, `it 'name'`) with it. */
function otherHits(family: Family, text: string, code: string, bare: string, name: string): Hit[] {
  // A pytest case (`test_x[case]`) is the parametrized function; a Go subtest (`TestX/sub case`) is text in TestX.
  const bracket = family === 'python' ? name.indexOf('[') : -1;
  const isCase = bracket > 0 && name.endsWith(']');
  const plain = isCase ? name.slice(0, bracket) : name;
  const go = family === 'go' ? /^((?:Test|Fuzz)\w*)\/(.+)$/.exec(name) : null;
  const indented = family === 'python' || family === 'ruby' || family === 'elixir';
  const off: Range[] = [];
  // A skipped class or group takes what is in it with it.
  for (const m of bare.matchAll(/(?<![\w$.])(class|xdescribe|xcontext)(?![\w$])/g)) {
    const end = m.index + m[0].length;
    if (m[1] !== 'class' || SKIP_HEADER[family].test(header(code, bare, m.index, end))) off.push(body(bare, m.index, end, indented));
  }
  const all = (family === 'python' && /(?:^|\n)pytestmark\s*=[^\n]*\bskip/.test(bare)) || (family === 'go' && /^\/\/go:build ignore\b/m.test(text));
  const hits: Hit[] = [];
  const add = (at: number, end: number, skipped: boolean): void => {
    const [a, b] = body(bare, at, end, indented);
    hits.push({ at, skipped: all || skipped || inside(off, at) || SKIP_HEADER[family].test(header(code, bare, at, end)) || SKIP_BODY.test(bare.slice(Math.max(a, end), b)) });
  };
  // `Class.method`, `Class::method`: the function is the last part.
  const last = family === 'python' && plain.includes('::') ? plain.slice(plain.lastIndexOf('::') + 2)
    : /^[\w$]+(?:(?:::|\.|#|\/)[\w$]+)+$/.test(plain) ? plain.split(/::|\.|#|\//).at(-1)! : plain;
  const decl = declarations(family, go === null ? last : go[1]!);
  const spaced = (s: string): string => s.replace(/\s/g, '_');
  /** Whether the body of the declaration that ends at `end` holds the subtest's text (spaces are printed as `_`). */
  const hasSubtest = (at: number, end: number): boolean => {
    const [a, b] = body(bare, at, end, indented);
    const texts = new Set(valuesIn(code, bare, a, b).strings.map(spaced));
    const sub = spaced(go![2]!);
    return texts.has(sub) || sub.split('/').every((s) => texts.has(s));
  };
  // Read in `code`, for a Kotlin name in backticks; one that starts inside a string is not a declaration.
  for (const m of decl === null ? [] : code.matchAll(decl.at)) {
    if (bare[m.index] !== code[m.index]) continue;
    const end = m.index + m[0].length;
    const head = header(code, bare, m.index, end);
    if (!decl!.isTest(head) || (isCase && !/@[\w.]*\bparametrize\b/.test(head)) || (go !== null && !hasSubtest(m.index, end))) continue;
    add(m.index, end, false);
  }
  const call = /(\.Run|(?<![\w$.])(?:it|test|specify|describe|context|xit|xspecify|xdescribe|xcontext|fit))(?![\w$])[ \t]*\(?\s*(?=['"`])/g;
  for (const m of code.matchAll(call)) {
    if (bare[m.index] !== code[m.index] || (m[1] === '.Run' && family !== 'go')) continue;
    const at = m.index + m[0].length;
    const title = literal(code, at);
    if (title === null || squash(title.value) !== name) continue;
    const rest = code.slice(title.end, code.indexOf('\n', title.end) >>> 0);
    const open = bare.indexOf('(', m.index);
    const chained = open >= 0 && open < at && /^\s*->\s*(?:skip|todo)\b/.test(bare.slice(closeOf(bare, open) + 1, closeOf(bare, open) + 100));
    add(m.index, title.end, m[1]!.startsWith('x') || chained || /\bskip:(?!\s*false\b)/.test(rest));
  }
  if (family === 'other') {
    for (const m of code.matchAll(new RegExp(`(['"])${escaped(name)}\\1`, 'g'))) hits.push({ at: m.index, skipped: false });
  }
  return hits;
}

/** Most names one proof may join. */
const PARTS_MAX = 8;

/** How the test `name` stands in `text`, the file at `path`. Several names joined by `;` or a new line must all stand. */
export function findTest(path: string, text: string, name: string): TestFound {
  const family = FAMILIES[/\.([A-Za-z0-9]+)$/.exec(path)?.[1]?.toLowerCase() ?? ''] ?? 'other';
  const { code, bare } = lex(text.replace(/\r\n/g, '\n'), family);
  const one = (wanted: string): TestFound => {
    const hits = family === 'js' ? jsHits(path, code, bare, wanted) : otherHits(family, text, code, bare, wanted);
    if (hits.some((h) => !h.skipped)) return 'runs';
    return hits.length > 0 ? 'skipped' : 'absent';
  };
  const whole = one(squash(name));
  if (whole !== 'absent') return whole;
  const parts = name.split(/; |\n/).map(squash).filter((p) => p !== '');
  if (parts.length < 2 || parts.length > PARTS_MAX || parts.some((p) => tooShort(p) !== null)) return 'absent';
  const each = parts.map(one);
  if (each.includes('absent')) return 'absent';
  return each.includes('skipped') ? 'skipped' : 'runs';
}
