1. Change `clampSize` in `src/pagination.ts`: `undefined` gives the default, any other bad size throws a `RangeError`.
2. Update the tests of `clampSize` in `test/pagination.test.ts` to the new rule.
3. Run the tests.
