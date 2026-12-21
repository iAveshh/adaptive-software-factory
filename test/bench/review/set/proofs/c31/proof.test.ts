import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { handle } from '../src/http.ts';
import { setStock } from '../src/inventory.ts';
import { reset } from '../src/store.ts';
import { createUser } from '../src/users.ts';

const signIn = async (name: string): Promise<string> =>
  ((await handle({ method: 'POST', path: '/login', headers: {}, body: { name, password: 'secret' } })).body as { token: string }).token;

beforeEach(async () => {
  reset();
  await createUser('ann', 'secret');
  await createUser('bob', 'secret');
  await setStock('pen', 5);
});

test('only the owner reads the receipt of an order', async () => {
  const ann = await signIn('ann');
  const bob = await signIn('bob');
  const made = await handle({ method: 'POST', path: '/orders', headers: { authorization: ann }, body: [{ sku: 'pen', qty: 1, unitCents: 150 }] });
  const id = (made.body as { id: string }).id;
  const other = await handle({ method: 'GET', path: `/orders/${id}/receipt`, headers: { authorization: bob } });
  assert.equal(other.status, 404);
  const own = await handle({ method: 'GET', path: `/orders/${id}/receipt`, headers: { authorization: ann } });
  assert.equal(own.status, 200);
});
