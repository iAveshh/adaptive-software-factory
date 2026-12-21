import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { alertRecipients } from '../src/alerts.ts';
import { reset } from '../src/store.ts';
import { createUser } from '../src/users.ts';

beforeEach(() => reset());

test('the low-stock alert goes to every admin, also one who has a second role', async () => {
  await createUser('ann', 'pw', 'admin');
  await createUser('bob', 'pw', 'user');
  await createUser('cy', 'pw', ['support', 'admin']);
  assert.deepEqual(await alertRecipients(), ['ann', 'cy']);
});
