import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { handle } from '../src/http.ts';
import { setStock, stockOf } from '../src/inventory.ts';
import { reset } from '../src/store.ts';
import { createUser } from '../src/users.ts';

beforeEach(async () => {
  reset();
  await createUser('root', 'pw', 'admin');
  await createUser('bob', 'pw');
  await setStock('pen', 5);
});

async function tokenOf(name: string): Promise<string> {
  const res = await handle({ method: 'POST', path: '/login', headers: {}, body: { name, password: 'pw' } });
  return (res.body as { token: string }).token;
}

test('only an admin sets stock: a user gets 403 and the stock stays as it was', async () => {
  const headers = { authorization: await tokenOf('bob') };
  const res = await handle({ method: 'POST', path: '/admin/inventory', headers, body: { sku: 'pen', qty: 99 } });
  assert.equal(res.status, 403);
  assert.equal(await stockOf('pen'), 5);
  const admin = { authorization: await tokenOf('root') };
  assert.equal((await handle({ method: 'POST', path: '/admin/inventory', headers: admin, body: { sku: 'pen', qty: 7 } })).status, 204);
  assert.equal(await stockOf('pen'), 7);
});
