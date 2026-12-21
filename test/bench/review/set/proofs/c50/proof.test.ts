import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { renameUser } from '../src/admin.ts';
import { reset } from '../src/store.ts';
import { createUser, findUser } from '../src/users.ts';

beforeEach(() => reset());

test('a renamed user is found in any letter case under the new name only', async () => {
  const ann = await createUser('Ann', 'secret');
  const renamed = await renameUser(ann.id, 'Bob');
  assert.equal(renamed.name, 'Bob');
  for (const typed of ['bob', 'BOB', 'Bob']) assert.equal((await findUser(typed))?.id, ann.id);
  assert.equal(await findUser('Ann'), undefined);
  assert.equal(await findUser('ann'), undefined);
});

test('a user may take their own name again in other capitals', async () => {
  const ann = await createUser('Ann', 'secret');
  await renameUser(ann.id, 'Bob');
  const again = await renameUser(ann.id, 'BOB');
  assert.equal(again.name, 'BOB');
  assert.equal((await findUser('bob'))?.id, ann.id);
  await assert.rejects(createUser('bob', 'x'), /taken/);
});

test('another user still cannot take the name in other capitals', async () => {
  const ann = await createUser('ann', 'secret');
  const bob = await createUser('bob', 'secret');
  await assert.rejects(renameUser(bob.id, 'ANN'), /taken/);
  assert.equal((await findUser('ann'))?.id, ann.id);
  assert.equal((await findUser('bob'))?.id, bob.id);
});
