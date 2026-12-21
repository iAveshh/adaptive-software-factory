import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handle } from '../src/http.ts';
import { reset } from '../src/store.ts';
import { createUser } from '../src/users.ts';

const login = (password: string) => handle({ method: 'POST', path: '/login', headers: {}, body: { name: 'ann', password } });

test('a wrong current password gives 403 and the old password still signs in', async () => {
  reset();
  await createUser('ann', 'secret');
  const token = ((await login('secret')).body as { token: string }).token;
  const headers = { authorization: token };
  const wrong = await handle({ method: 'POST', path: '/password', headers, body: { current: 'guess', next: 'a-new-password' } });
  assert.equal(wrong.status, 403);
  assert.equal((await login('secret')).status, 200);
  assert.equal((await login('a-new-password')).status, 401);
  const right = await handle({ method: 'POST', path: '/password', headers, body: { current: 'secret', next: 'a-new-password' } });
  assert.equal(right.status, 204);
  assert.equal((await login('a-new-password')).status, 200);
  assert.equal((await login('secret')).status, 401);
});
