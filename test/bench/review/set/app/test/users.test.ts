import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { reset } from '../src/store.ts';
import { createUser, findUser, hashPassword } from '../src/users.ts';

beforeEach(() => reset());

test('createUser then findUser', async () => {
  const made = await createUser('ann', 'secret');
  assert.equal(made.role, 'user');
  assert.deepEqual(await findUser('ann'), made);
  assert.equal(await findUser('bob'), undefined);
});

test('an admin can be made', async () => {
  assert.equal((await createUser('root', 'pw', 'admin')).role, 'admin');
});

test('a name is needed and must be free', async () => {
  await assert.rejects(createUser('  ', 'pw'), /name is needed/);
  await createUser('ann', 'pw');
  await assert.rejects(createUser('ann', 'other'), /taken/);
});

test('the password is not stored as it was typed', async () => {
  const user = await createUser('ann', 'secret');
  assert.notEqual(user.passwordHash, 'secret');
  assert.equal(user.passwordHash, hashPassword('secret'));
});
