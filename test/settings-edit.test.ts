import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { installFactory } from '../src/install/install.js';
import { SETTINGS } from '../src/settings/catalog.js';
import { catalogEntry, getSetting, readValue, segmentsOf, setSetting, unsetSetting } from '../src/settings/edit.js';
import { freshRegistry } from './helpers/fresh-fixture.js';

const FILE = `# head
client: "acme"   # the client
model: claude-haiku-5-5 # cheap
stack:
    language: ts
    testCommand: 'npm test'
# model: <model id>
`;

describe('setSetting', () => {
  it('replaces a scalar and keeps comments, quotes, line endings and the last line', () => {
    expect(setSetting(FILE, 'model', 'claude-sonnet-5-6')).toBe(FILE.replace('claude-haiku-5-5', 'claude-sonnet-5-6'));
    expect(setSetting(FILE, 'client', 'b')).toBe(FILE.replace('"acme"', '"b"'));
    expect(setSetting(FILE, 'stack.testCommand', "it's")).toBe(FILE.replace("'npm test'", "'it''s'"));
    const crlf = FILE.replaceAll('\n', '\r\n');
    expect(setSetting(crlf, 'model', 'x')).toBe(crlf.replace('claude-haiku-5-5', 'x'));
    expect(setSetting('a: 1\nclient: x', 'client', 'y')).toBe('a: 1\nclient: y');
  });

  it('adds a missing key at the end of its map, with its indentation and missing parents', () => {
    expect(setSetting(FILE, 'stack.buildCommand', 'make')).toBe(FILE.replace("'npm test'\n", "'npm test'\n    buildCommand: make\n"));
    expect(setSetting(FILE, 'aiReview.e2e.start', 'npm start')).toBe(`${FILE.replace("'npm test'\n", "'npm test'\n")}`.replace("'npm test'\n", "'npm test'\naiReview:\n  e2e:\n    start: npm start\n"));
    expect(setSetting('a: 1', 'localModel', 'm')).toBe('a: 1\nlocalModel: m\n');
    expect(setSetting('a: 1\r\n', 'localModel', 'm')).toBe('a: 1\r\nlocalModel: m\r\n');
    // The commented example line stays.
    expect(setSetting('a: 1\n# model: <model id>\nb: 2\n', 'model', 'm')).toBe('a: 1\n# model: <model id>\nb: 2\nmodel: m\n');
  });

  it('writes a list and a map as value, an entry by number and a key with other characters', () => {
    expect(setSetting('gates:\n  low: ["spec"]\n', 'gates.low', ['test', 'lint'])).toBe('gates:\n  low: ["test", "lint"]\n');
    expect(setSetting('a: 1\n', 'jira.people', { x: 'y' })).toBe('a: 1\njira:\n  people: { "x": "y" }\n');
    expect(setSetting('agents:\n  - harness: claude-code\n    model: a\n', 'agents[0].model', 'b')).toBe('agents:\n  - harness: claude-code\n    model: b\n');
    expect(setSetting('agents:\n  - harness: claude-code\nb: 1\n', 'agents[0].model', 'b')).toBe('agents:\n  - harness: claude-code\n    model: b\nb: 1\n');
    expect(setSetting('a: 1\n', 'environments.needs["my.db"].type', 'postgres')).toBe('a: 1\nenvironments:\n  needs:\n    my.db:\n      type: postgres\n');
    expect(setSetting('a:\n  rules:\n    - p: 1\n', 'a.rules[1].check', 'x')).toBe('a:\n  rules:\n    - p: 1\n    - check: x\n');
    expect(() => setSetting('a: [1]\n', 'a[5]', 2)).toThrow('change line 1');
  });

  it('replaces an empty list or map whole, a block scalar with its newline, and a block list next to its key', () => {
    expect(setSetting('reviewers: []   # who\nb: 1\n', 'reviewers', ['a'])).toBe('reviewers: ["a"]   # who\nb: 1\n');
    expect(setSetting('environments: {}\nb: 1\n', 'environments.profile', 'x')).toBe('environments:\n  profile: x\nb: 1\n');
    expect(setSetting('a:\n  c: |\n    one\n    two\nb: 1\n', 'a.c', 'z')).toBe('a:\n  c: z\nb: 1\n');
    expect(setSetting('a: # why\n  - x\n  - y\n# tail\nb: 1\n', 'a', ['z'])).toBe('a: ["z"] # why\n# tail\nb: 1\n');
    expect(setSetting('a:\nb: 1\n', 'a', 'x')).toBe('a: x\nb: 1\n');
    expect(setSetting('a: # c\nb: 1\n', 'a.d', 'x')).toBe('a: # c\n  d: x\nb: 1\n');
    // A comment after the last key of a map stays where it is.
    expect(setSetting('a:\n  b: 1\n  # end\nc: 2\n', 'a.d', 3)).toBe('a:\n  b: 1\n  d: 3\n  # end\nc: 2\n');
  });

  it('every setting with an example can be set in the file the installer writes', () => {
    const root = mkdtempSync(join(tmpdir(), 'edit-'));
    try {
      writeFileSync(join(root, 'factory.mjs'), 'x');
      installFactory({ target: root, harness: 'claude-code', client: 'c', cliPath: join(root, 'factory.mjs'), registryPath: freshRegistry(root) });
      const file = readFileSync(join(root, 'factory.yaml'), 'utf8');
      let tried = 0;
      for (const s of SETTINGS) {
        if (s.example === undefined || s.path.includes('<input>')) continue;
        const path = s.path.replaceAll('[]', '[0]').replace('<name>', 'db');
        // The examples of the tool versions carry YAML quotes.
        const value = s.example.startsWith('"') ? parse(s.example) as unknown : readValue(path, s.example);
        const next = setSetting(file, path, value);
        const want = parse(file) as Record<string | number, any>;
        const segments = segmentsOf(path)!;
        let o = want;
        for (const [i, seg] of segments.slice(0, -1).entries()) o = o[seg] ??= typeof segments[i + 1] === 'number' ? [] : {};
        o[segments[segments.length - 1]!] = value;
        expect(parse(next), path).toEqual(want);
        expect(getSetting(parse(next), segments), path).toEqual(value);
        tried += 1;
      }
      expect(tried).toBeGreaterThan(40);
      expect(setSetting(file, 'environments.resources.db.local.port', 5432)).toContain('      local:\n        port: 5432\n');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('refuses with the line number what only a rewrite could do', () => {
    expect(() => setSetting('a: 1\ncodeHost: {kind: github}\n', 'codeHost.kind', 'x')).toThrow(/line 2 /);
    expect(() => setSetting('a: &x 1\n', 'a', 2)).toThrow(/anchor.*line 1 /);
    expect(() => setSetting('a: &x\n  c: 1\nb: *x\n', 'b.c', 2)).toThrow(/alias.*line 3 /);
    expect(() => setSetting('a:\n  <<: {c: 1}\n', 'a.c', 2)).toThrow(/merge key.*line 2 /);
    expect(() => setSetting('a: 1\n---\nb: 2\n', 'a', 2)).toThrow(/more than one document/);
    expect(() => setSetting('a: 1\nb: hi\n', 'b.c', 2)).toThrow(/line 2 /);
  });
});

describe('unsetSetting', () => {
  it('removes the line, and a parent that is then empty', () => {
    expect(unsetSetting(FILE, 'model')).toBe(FILE.replace('model: claude-haiku-5-5 # cheap\n', ''));
    expect(unsetSetting('a:\n  b:\n    c: 1\nd: 2\n', 'a.b.c')).toBe('d: 2\n');
    expect(unsetSetting('a:\n  b:\n    c: 1\n  e: 3\nd: 2\n', 'a.b.c')).toBe('a:\n  e: 3\nd: 2\n');
    expect(unsetSetting('l:\n  - m: 1\n    n: 2\n', 'l[0].m')).toBe('l:\n  - n: 2\n');
    expect(unsetSetting('l:\n  - m: 1\n  - m: 2\n', 'l[0].m')).toBe('l:\n  - m: 2\n');
    expect(unsetSetting('a: |\n  x\nd: 2', 'a')).toBe('d: 2');
    expect(unsetSetting(FILE, 'localModel')).toBe(FILE);
  });
});

describe('readValue and catalogEntry', () => {
  it('keeps a string as typed and reads anything else as YAML', () => {
    expect(readValue('stack.tools.python', '3.10')).toBe('3.10');
    for (const c of ['pytest -k "a #b"', 'npm test -- --grep a: b']) {
      expect(readValue('stack.testCommand', c)).toBe(c);
      expect(parse(setSetting('stack:\n  testCommand: x\n', 'stack.testCommand', c))).toEqual({ stack: { testCommand: c } });
    }
    expect(readValue('advisor.enabled', 'true')).toBe(true);
    expect(readValue('ci.waitMinutes', '20')).toBe(20);
    expect(readValue('reviewers', '["a"]')).toEqual(['a']);
    expect(() => readValue('reviewers', '[a')).toThrow('not valid YAML');
  });

  it('finds the entry of a path', () => {
    expect(catalogEntry('agents[0].model')?.path).toBe('agents[].model');
    expect(catalogEntry('environments.needs["my.db"].type')?.path).toBe('environments.needs.<name>.type');
    expect(catalogEntry('environments.resources.db.local.pack')?.path).toBe('environments.resources.<name>.local.pack');
    expect(catalogEntry('environments.resources.db.local.port')?.path).toBe('environments.resources.<name>.local.<input>');
    for (const p of ['nothing', 'agents[].model', 'agents.model', 'stack', 'a..b', 'x.__proto__', 'jira.people.__proto__']) expect(catalogEntry(p), p).toBeUndefined();
  });
});

describe('comments are never lost', () => {
  const LIST = 'a: 1\nreviewers:\n  # security team must stay\n  - alice # lead\nb: 2\n';

  it('refuses, with the line, to replace a block list or map that holds a comment', () => {
    expect(() => setSetting(LIST, 'reviewers', ['bob', 'alice'])).toThrow(/comment.*line [34] /);
    expect(() => setSetting('r:\n  - alice # lead\n', 'r', ['bob'])).toThrow(/comment.*line 2 /);
    expect(() => setSetting('r:\n  # must stay\n  - alice\n', 'r', ['bob'])).toThrow(/comment.*line 2 /);
    expect(() => setSetting('p:\n  a: x\n  # about b\n  b: y\n', 'p', { c: 'd' })).toThrow(/comment.*line 3 /);
    expect(() => setSetting('r: [\n  a, # first\n  b,\n]\n', 'r', ['c'])).toThrow(/comment.*line 2 /);
    expect(() => setSetting('a: | # why\n  x\nb: 1\n', 'a', 'z')).toThrow(/comment.*line 1 /);
  });

  it('counts two comments with the same words', () => {
    // The comment after `|` goes with the value; the one of `b` has the same words and stays.
    expect(() => setSetting('b: 1 # why\na: | # why\n  x\n', 'a', 'z')).toThrow(/comment would be lost: change line 2 /);
  });

  it('refuses, with the line, to unset more than one line that holds a comment', () => {
    expect(() => unsetSetting(LIST, 'reviewers')).toThrow(/comment.*line 3 /);
    expect(() => unsetSetting('l:\n  - m: 1\n    # about n\n    n: 2\n', 'l[0].m')).toThrow(/comment.*line 3 /);
    expect(() => unsetSetting('a: # why\n  b: 1\nc: 2\n', 'a.b')).toThrow(/comment.*line 1 /);
  });

  it('a comment on the one line that is removed goes with it; every other one stays', () => {
    expect(unsetSetting('# head\na: 1 # about a\n# tail\nb: 2\n', 'a')).toBe('# head\n# tail\nb: 2\n');
    expect(unsetSetting('l:\n  - m: 1 # about m\n    n: 2 # about n\n', 'l[0].m')).toBe('l:\n  - n: 2 # about n\n');
    expect(unsetSetting('a:\n  # about b\n  b: 1\n  c: 2\n', 'a.b')).toBe('a:\n  # about b\n  c: 2\n');
  });
});

describe('a path never reaches the prototype of an object', () => {
  it.each(['__proto__', 'constructor', 'prototype'])('%s is no part of a name', (part) => {
    for (const path of [`environments.needs.${part}.type`, `jira.people.${part}`, `jira.people["${part}"]`, part]) {
      expect(segmentsOf(path), path).toBeUndefined();
      expect(catalogEntry(path), path).toBeUndefined();
      expect(() => setSetting('a: 1\n', path, 'x')).toThrow('is no setting');
    }
    expect(Object.hasOwn(Object, 'type')).toBe(false);
  });

  it('an inherited name is a key like any other, and nothing is written outside the data', () => {
    const inherited = Object.prototype.toString as unknown as Record<string, unknown>;
    try {
      expect(setSetting('a: 1\n', 'environments.needs.toString.type', 'x')).toBe('a: 1\nenvironments:\n  needs:\n    toString:\n      type: x\n');
      expect(Object.hasOwn(inherited, 'type')).toBe(false);
      expect(readValue('environments.resources.db.local.toString', '5')).toBe(5);
    } finally {
      delete inherited['type'];
    }
  });
});

describe('a refusal that needs a hand edit names the line', () => {
  it('when the edit would not give the value', () => {
    expect(() => setSetting('b: 0\na: !!str 1\n', 'a', 2)).toThrow(/without rewriting it: change line 2 /);
  });

  it('when a removal would change something else', () => {
    expect(() => unsetSetting('z: 0\n? a\n: 1\nb: 2\n', 'a')).toThrow(/line [23] /);
  });
});
