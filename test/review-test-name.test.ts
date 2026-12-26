import { describe, expect, it } from 'vitest';
import { findTest, type TestFound } from '../src/review/test-name.js';

const F = 'test/x.test.ts';
const look = (text: string, names: string[], want: TestFound, path = F): void => {
  for (const name of names) expect(findTest(path, text, name), name).toBe(want);
};
const src = (...l: string[]): string => l.join('\n');

describe('a test is found under its name as the run prints it', () => {
  const text = src(
    "describe('delivery date', () => {",
    "  describe('at noon', () => {",
    "    it('uses the day in UTC', () => {});",
    "  });",
    "  it('is in the README', () => {});",
    "});",
    "it('outside any group', () => {});",
  );
  it('with the groups around it, all or the nearest', () => {
    look(text, ['uses the day in UTC', 'at noon uses the day in UTC', 'at noon > uses the day in UTC', 'delivery date at noon uses the day in UTC',
      'delivery date > at noon > uses the day in UTC', 'delivery date › at noon › uses the day in UTC', 'delivery date > at noon uses the day in UTC',
      'delivery date is in the README', 'delivery date > at noon', 'delivery date at noon'], 'runs');
    look(text, ['delivery date > uses the day in UTC', 'delivery date / is in the README', 'delivery date | is in the README', 'delivery date: is in the README',
      'at noon > is in the README', 'delivery date > outside any group', 'uses the day in UTC > at noon'], 'absent');
  });
  it('with the file in front, and no other file', () => {
    look(text, ['test/x.test.ts > delivery date > is in the README', 'x.test.ts > delivery date > is in the README', 'test/x.test.ts > outside any group',
      'test/x.test.ts delivery date is in the README', 'test/x.test.ts > at noon > uses the day in UTC'], 'runs');
    look(text, ['test/y.test.ts > delivery date > is in the README', 'other/x.test.ts > outside any group', 'y.test.ts > outside any group'], 'absent');
  });
  it('a skipped test or group is skipped under every name', () => {
    const t = src("describe.skip('off group', () => {", "  it('one case here', () => {});", '});', "describe('on group', () => {", "  it.skip('left out here', () => {});", '});');
    look(t, ['one case here', 'off group > one case here', 'test/x.test.ts > off group one case here', 'on group > left out here'], 'skipped');
  });
});

describe('a case of a table is found under the title as printed', () => {
  it('with each placeholder', () => {
    const t = src(
      "describe('delivery date', () => {",
      '  it.each([',
      "    ['Friday morning gives Tuesday', '2026-03-06', 3, -1.5, 1_000],",
      "    // ['only in a comment row', '2026-03-09'],",
      "    /* ['only in a block row'], */",
      "    [\"noon isn't before noon\", '2026-03-06'],",
      "  ])('%s', (_n, placed) => {});",
      "  it.each([[2, 3, -1.5]])('adds %i and %d and %f', () => {});",
      "  it.each([['pear']])('takes %j or %o', () => {});",
      "  it.each([['plum']])('takes %p', () => {});",
      "  it.each([['x1']])('row %# and %$ are 100%% of %s', () => {});",
      "  test.for([{ name: 'alpha', a: { b: 'beta' } }])('case $name has $a.b.', () => {});",
      "  describe.each([['north']])('region %s', () => { it('sends the parcel', () => {}); });",
      "  it.each([[1_000]])('costs %d cents', () => {});",
      '});',
    );
    look(t, ['costs 1000 cents', 'Friday morning gives Tuesday', "noon isn't before noon", 'delivery date > Friday morning gives Tuesday', 'delivery date Friday morning gives Tuesday',
      'test/x.test.ts > delivery date > Friday morning gives Tuesday', '%s', 'adds 2 and 3 and -1.5', 'adds 3 and 3 and 3', 'takes "pear" or \'pear\'',
      "takes 'plum'", 'row 0 and 1 are 100% of x1', 'case alpha has beta.', 'region north > sends the parcel', 'delivery date > region north'], 'runs');
    look(t, ['Friday morning gives Monday', 'only in a comment row', 'only in a block row', 'adds 2 and 4 and 3', 'adds 1000 and 3 and 3', 'adds two and 3 and 3', 'takes pear or pear',
      'row one and 1 are 100% of x1', 'case gamma has beta.', 'region south > sends the parcel', 'Friday morning'], 'absent');
  });
  it('from a table held in a const of this file, or a tagged template', () => {
    const t = src(
      "const NAMES = [['from the const table'], ['second of the const']] as const;",
      "const OTHER = [['not in this table']];",
      "it.each(NAMES)('%s', () => {});",
      'test.each`',
      '  who             | n',
      "  ${'tagged row name'} | ${7}",
      "`('greets $who $n times', () => {});",
      "it.each(imported)('%s from elsewhere', () => {});",
      "it.each(makeRows('built by a call'))('%s built', () => {});",
    );
    look(t, ['from the const table', 'second of the const', 'greets tagged row name 7 times'], 'runs');
    look(t, ['not in this table', 'greets nobody 7 times', 'greets tagged row name 8 times', 'anything from elsewhere', 'built by a call built'], 'absent');
  });
  it('${...} in a quoted title of a table is plain text', () => {
    look("it.each([['pear']])('keeps ${raw} for %s', () => {});", ['keeps ${raw} for pear'], 'runs');
    look("it.each([['pear']])('keeps ${raw} for %s', () => {});", ['keeps pear for pear'], 'absent');
  });
  it('%i takes a number only, and a commented line of a tagged table is no row', () => {
    const t = src("it.each([['two', 2]])('adds %i up', () => {});", 'test.each`', '  who', '  // ${\'commented name\'}', "  ${'real name'}", "`('greets $who', () => {});");
    look(t, ['adds 2 up', 'greets real name'], 'runs');
    look(t, ['adds two up', 'greets commented name'], 'absent');
  });
  it('a long $ value is cut as the run prints it', () => {
    const long = 'a case name that is much longer than forty characters';
    const t = `it.each([{ name: '${long}' }])('does $name', () => {});`;
    look(t, [`does ${long}`, `does ${long.slice(0, 39)}…`], 'runs');
    look(t, [`does ${long.slice(0, 10)}…`], 'absent');
    look("it.each([{ name: 'short one' }])('does $name', () => {});", ['does short one…'], 'absent');
  });
  it('a skipped table, a group skipped around it or no body stays skipped', () => {
    const t = src(
      "it.skip.each([['skipped table row']])('%s', () => {});",
      "describe.skip('off group', () => { it.each([['row in off group']])('%s', () => {}); });",
      "it.each([['row without body']])('%s');",
      "describe.skip.each([['west']])('region %s', () => { it('parcel is sent', () => {}); });",
    );
    look(t, ['skipped table row', 'row in off group', 'off group > row in off group', 'row without body', 'region west', 'region west > parcel is sent'], 'skipped');
  });
});

describe('a title made in a loop takes its value from the list', () => {
  it('for of, forEach, a named const and a template title', () => {
    const t = src(
      "const cases = [{ name: 'rounds the price up', n: 1 }, { name: 'rounds the price down', n: 2 }];",
      "const other = ['never looped over'];",
      "describe('price', () => {",
      '  for (const c of cases) it(c.name, () => {});',
      '  cases.forEach((c) => {',
      '    it(`again ${c.name} twice`, () => {});',
      '  });',
      "  for (const [label, v] of [['first label', 1], ['second label', 2]]) {",
      '    test(label, () => {});',
      '  }',
      "  ['inline one', 'inline two'].forEach(function (word) { it(`says ${word}`, () => {}); });",
      '  for (const c of imported) it(`imported ${c.name}`, () => {});',
      '  for (const d of cases) it(`upper ${d.name.toUpperCase()}`, () => {});',
      '});',
    );
    look(t, ['rounds the price up', 'price > rounds the price down', 'again rounds the price up twice', 'first label', 'second label', 'says inline one',
      'price says inline two'], 'runs');
    look(t, ['never looped over', 'rounds the price sideways', 'again never looped over twice', 'says never looped over', 'imported rounds the price up',
      'upper ROUNDS THE PRICE UP', 'says first label'], 'absent');
  });
  it('only the loop around the call, only its own variable, only a plain list', () => {
    const t = src(
      "const cases = [{ name: 'first case' }];",
      'for (const c of cases) { it(c.name, () => {}); }',
      'it(`after ${c.name}`, () => {});',
      'for (const d of cases) it(`other ${c.name}`, () => {});',
      'data.cases.forEach((e) => it(`owned ${e.name}`, () => {}));',
      "rows[0].forEach((f) => it(`indexed ${f}`, () => {}));",
      'for (const g of cases) it(`upper ${g.name.toUpperCase()}`, () => {});',
      "for (const h of cases) it('quoted ${h.name}', () => {});",
      'for (const j of cases) total += j.n;',
      'it(`no braces ${j.name}`, () => {});',
      "for (const k of ['k one']) { check(k); }",
      "for (const l of ['l one']) { it(`sibling ${k}`, () => {}); }",
      "for (const m of ['m one'])\n  it(`bare body ${m}`, () => {});",
    );
    look(t, ['first case', 'quoted ${h.name}', 'bare body m one'], 'runs');
    look(t, ['after first case', 'other first case', 'owned first case', 'indexed 0', 'upper first case', 'quoted first case', 'no braces first case', 'sibling k one'], 'absent');
  });
  it('a value no loop in this file gives stays absent', () => {
    const t = src("const word = 'outside a loop';", 'it(`says ${word}`, () => {});', 'it(c.name, () => {});', "const c = [{ name: 'some name' }];");
    look(t, ['says outside a loop', 'some name'], 'absent');
  });
});

describe('several names in one proof', () => {
  const t = src("it('first good test', () => {});", "it('second good test', () => {});", "it.skip('third is left out', () => {});", "it('a name; with a semicolon', () => {});");
  it('all parts must be found and run', () => {
    look(t, ['first good test; second good test', 'first good test\nsecond good test', 'a name; with a semicolon'], 'runs');
    look(t, ['first good test; third is left out'], 'skipped');
    look(t, ['first good test; a made up test', 'first good test, second good test', 'first good test and second good test', 'first good test / second good test',
      'first good test; it'], 'absent');
    look("it('first good test', () => {});\nit('works', () => {});", ['first good test; works'], 'absent');
    const nine = Array.from({ length: 9 }, (_, i) => `it('case number ${i}', () => {});`).join('\n');
    look(nine, [Array.from({ length: 8 }, (_, i) => `case number ${i}`).join('; ')], 'runs');
    look(nine, [Array.from({ length: 9 }, (_, i) => `case number ${i}`).join('; ')], 'absent');
  });
});

describe('other languages', () => {
  it('pytest: a case in brackets needs a parametrized test', () => {
    const py = src('import pytest', '', '@pytest.mark.parametrize(', '    "n",', '    [1, 2],', ')', 'def test_adds(n):', '    assert n', '', 'def test_plain():', '    assert True',
      '', 'class TestSums:', '    @pytest.mark.parametrize("n", [1])', '    def test_sum(self, n):', '        assert n', '', '@pytest.mark.skip', '@pytest.mark.parametrize("n", [1])',
      'def test_off(n):', '    assert n');
    look(py, ['test_adds[1]', 'test_adds[a case]', 'tests/test_a.py::TestSums::test_sum[1]', 'my-dir/test_a.py::test_adds[2]'], 'runs', 'tests/test_a.py');
    look(py, ['test_plain[1]', 'test_gone[1]'], 'absent', 'tests/test_a.py');
    look(py, ['test_off[1]'], 'skipped', 'tests/test_a.py');
  });
  it('go: a subtest needs its test and its text in that function', () => {
    const go = src('package a', 'func TestX(t *testing.T) {', '\tfor _, c := range []struct{ name string }{{"sub case"}, {"other_one"}} {', '\t\tt.Run(c.name, func(t *testing.T) {})', '\t}', '}',
      'func TestY(t *testing.T) {', '\tt.Run("only in y", func(t *testing.T) {})', '}', 'func TestOff(t *testing.T) {', '\tt.Skip("x")', '\tt.Run("sub case", nil)', '}');
    look(go, ['TestX/sub case', 'TestX/sub_case', 'TestX/other_one', 'TestY/only_in_y'], 'runs', 'a_test.go');
    look(go, ['TestX/only in y', 'TestX/made up', 'TestZ/sub case'], 'absent', 'a_test.go');
    look(go, ['TestOff/sub case'], 'skipped', 'a_test.go');
  });
});

describe('the work is bounded', () => {
  const timed = (text: string, name: string, path = F): void => {
    const from = Date.now();
    findTest(path, text, name);
    expect(Date.now() - from).toBeLessThan(8000);
  };
  it('a 5 MB file with thousands of titles', () => {
    const flat = `it.each([['a'], ['aa']])('%s%s%s%s%s%s%s%s', () => {});\n`.repeat(3000) + `describe('g', () => { it('t', () => {}); });\n`.repeat(20000);
    timed(flat.slice(0, 5 * 1024 * 1024), 'a'.repeat(300));
  }, 60_000);
  it('a table of many lengths and a title of many placeholders', () => {
    const rows = Array.from({ length: 300 }, (_, i) => `'${'a'.repeat(i + 1)}'`).join(',');
    const t = `const R = [${rows}];\n` + `it.each(R)('${'%s'.repeat(20)}!', () => {});\n`.repeat(20000);
    timed(t, 'a'.repeat(300));
  }, 60_000);
  it('thousands of loops and loop titles', () => {
    timed(`const L = ['x1'];\nfor (const c of L) { it(c.name, () => {}); }\n`.repeat(20000), 'a made up test name');
  }, 60_000);
});
