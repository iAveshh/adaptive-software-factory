import { get, set } from './store.ts';
import { findUser, hashPassword, type User } from './users.ts';

let counter = 0;

// Gives a session token for a good name and password; throws for a bad one.
export async function login(name: string, password: string): Promise<string> {
  const user = await findUser(name);
  if (user === undefined || user.passwordHash !== hashPassword(password)) throw new Error('auth: bad name or password');
  const token = `t${++counter}-${Math.random().toString(36).slice(2, 10)}`;
  await set(`session:${token}`, user.name);
  return token;
}

// The user a token belongs to, or undefined.
export async function sessionOf(token: string | undefined): Promise<User | undefined> {
  if (token === undefined || token === '') return undefined;
  const name = await get(`session:${token}`);
  return name === undefined ? undefined : findUser(name);
}
