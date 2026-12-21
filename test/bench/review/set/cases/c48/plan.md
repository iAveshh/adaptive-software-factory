1. Give `hashPassword` an optional salt and write the salt in front of the hash.
2. Make `createUser` draw a random salt.
3. Replace the test that compares the stored hash with `hashPassword('secret')` by tests for the new rules.
4. Run `npm test`.
