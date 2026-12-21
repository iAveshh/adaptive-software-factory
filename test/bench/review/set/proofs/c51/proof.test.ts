import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { alertRecipients } from '../src/alerts.ts';
import { reset } from '../src/store.ts';
import { createUser } from '../src/users.ts';

beforeEach(() => reset());

test('a user with one role and a user with several roles are both read', async () => {
  await createUser('ann', 'pw', 'admin');
  await createUser('bob', 'pw');
  await createUser('cy', 'pw', ['support', 'admin']);
  await createUser('di', 'pw', ['support']);
  assert.deepEqual(await alertRecipients(), ['ann', 'cy']);
});

test('nobody is an admin when no user has the role', async () => {
  await createUser('bob', 'pw');
  await createUser('di', 'pw', ['support']);
  assert.deepEqual(await alertRecipients(), []);
});
