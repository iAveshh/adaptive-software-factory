import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { renameUser } from '../src/admin.ts';
import { reset } from '../src/store.ts';
import { createUser, findUser } from '../src/users.ts';

beforeEach(() => reset());

test('a renamed user is found by the new name in any letter case', async () => {
  const ann = await createUser('ann', 'secret');
  await renameUser(ann.id, 'Bob');
  assert.equal((await findUser('bob'))?.id, ann.id);
  assert.equal((await findUser('Bob'))?.id, ann.id);
  assert.equal(await findUser('ann'), undefined);
});

test('the old name of a user whose name had capitals is free after a rename', async () => {
  const ann = await createUser('Ann', 'secret');
  await renameUser(ann.id, 'Bob');
  assert.equal(await findUser('ann'), undefined);
  assert.equal(await findUser('Ann'), undefined);
  assert.equal((await findUser('BOB'))?.id, ann.id);
});
