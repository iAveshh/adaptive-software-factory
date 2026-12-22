import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { login, sessionOf } from '../src/auth.ts';
import { reset } from '../src/store.ts';
import { createUser } from '../src/users.ts';

beforeEach(() => reset());

test('a new account signs in with the password it was made with, and with no other', async () => {
  await createUser('ann', 'secret');
  const token = await login('ann', 'secret');
  assert.equal((await sessionOf(token))?.name, 'ann');
  await assert.rejects(login('ann', 'wrong'), /bad name or password/);
});
