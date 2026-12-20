import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { login, sessionOf } from '../src/auth.ts';
import { reset } from '../src/store.ts';
import { createUser } from '../src/users.ts';

beforeEach(async () => {
  reset();
  await createUser('ann', 'secret');
});

test('login gives a token that names the user', async () => {
  const token = await login('ann', 'secret');
  assert.equal((await sessionOf(token))?.name, 'ann');
});

test('login refuses a bad password and an unknown name', async () => {
  await assert.rejects(login('ann', 'wrong'), /bad name or password/);
  await assert.rejects(login('nobody', 'secret'), /bad name or password/);
});

test('an unknown or missing token has no session', async () => {
  assert.equal(await sessionOf('nope'), undefined);
  assert.equal(await sessionOf(undefined), undefined);
  assert.equal(await sessionOf(''), undefined);
});

test('two logins give two tokens', async () => {
  assert.notEqual(await login('ann', 'secret'), await login('ann', 'secret'));
});
