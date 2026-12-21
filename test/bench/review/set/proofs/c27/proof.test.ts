import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { login, sessionOf } from '../src/auth.ts';
import { signOutEverywhere } from '../src/sessions.ts';
import { reset } from '../src/store.ts';
import { createUser } from '../src/users.ts';

beforeEach(() => reset());

test('signing out an account ends all its sessions and no other', async () => {
  await createUser('ann', 'secret');
  await createUser('bob', 'secret');
  const a1 = await login('ann', 'secret');
  const a2 = await login('ann', 'secret');
  const b1 = await login('bob', 'secret');
  assert.equal(await signOutEverywhere('ann'), 2);
  assert.equal(await sessionOf(a1), undefined);
  assert.equal(await sessionOf(a2), undefined);
  assert.equal((await sessionOf(b1))?.name, 'bob');
});
