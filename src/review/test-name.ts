/**
 * Does a file of the reviewed commit hold a test of this name, and does that test run? A small reader of the text, not a
 * parser: comments and strings are told apart, a skip is looked for on the test, around it and in its body. What it
 * cannot tell (a conditional skip) counts as skipped. Seen as far as this file only, never a test config.
 */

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
 * JavaScript and TypeScript: the name is the quoted first argument of a test call. A test runs when it has a body and
 * nothing skips it; a group (describe) when such a test is inside it.
 */
function jsHits(code: string, bare: string, name: string): Hit[] {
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
        i = table.end;
        group = false;
      } else if (code[i] === '(' && group) {
        i = closeOf(bare, i) + 1;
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
    const after = title?.end ?? at + Math.max(0, bare.slice(at, end).indexOf(','));
    const skipped = m[1]!.startsWith('x') || mods.some((x) => /^(?:skip|skipIf|runIf|todo|fixme|fails|failing|ignore)$/.test(x))
      || /^\s*,\s*\{[^{}]*\b(?:skip|todo|ignore)\s*:(?!\s*false\b)/.test(code.slice(after, after + 300));
    if (skipped && isGroup) skippedGroups.push([m.index, end]);
    const off = skipped || (!isGroup && (!hasBody(code, bare, after) || /\b(?:this|t|ctx|context)\.skip\s*\(/.test(bare.slice(i, end))));
    if (!off && !isGroup) running.push(m.index);
    if (title !== null && squash(title.value) === name) found.push({ at: m.index, end, group: isGroup, skipped: off });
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
  const last = /^[\w$]+(?:(?:::|\.|#|\/)[\w$]+)+$/.test(name) ? name.split(/::|\.|#|\//).at(-1)! : name;
  const decl = declarations(family, last);
  // Read in `code`, for a Kotlin name in backticks; one that starts inside a string is not a declaration.
  for (const m of decl === null ? [] : code.matchAll(decl.at)) {
    if (bare[m.index] !== code[m.index]) continue;
    const end = m.index + m[0].length;
    if (decl!.isTest(header(code, bare, m.index, end))) add(m.index, end, false);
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

/** How the test `name` stands in `text`, the file at `path`. */
export function findTest(path: string, text: string, name: string): TestFound {
  const family = FAMILIES[/\.([A-Za-z0-9]+)$/.exec(path)?.[1]?.toLowerCase() ?? ''] ?? 'other';
  const { code, bare } = lex(text.replace(/\r\n/g, '\n'), family);
  const wanted = squash(name);
  const hits = family === 'js' ? jsHits(code, bare, wanted) : otherHits(family, text, code, bare, wanted);
  if (hits.some((h) => !h.skipped)) return 'runs';
  return hits.length > 0 ? 'skipped' : 'absent';
}
