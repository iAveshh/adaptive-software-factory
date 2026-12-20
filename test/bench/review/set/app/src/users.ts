import { get, set } from './store.ts';

export type Role = 'user' | 'admin';

export interface User {
  id: string;
  name: string;
  role: Role;
  passwordHash: string;
}

let counter = 0;

// A stand-in for a real password hash; this app has no dependencies.
export function hashPassword(password: string): string {
  let h = 5381;
  for (const ch of password) h = (h * 33 + ch.charCodeAt(0)) >>> 0;
  return h.toString(16);
}

export async function findUser(name: string): Promise<User | undefined> {
  const id = await get(`user-name:${name}`);
  if (id === undefined) return undefined;
  const raw = await get(`user:${id}`);
  return raw === undefined ? undefined : (JSON.parse(raw) as User);
}

export async function createUser(name: string, password: string, role: Role = 'user'): Promise<User> {
  if (name.trim() === '') throw new Error('users: a name is needed');
  if (await findUser(name)) throw new Error(`users: ${name} is taken`);
  const user: User = { id: `u${++counter}`, name, role, passwordHash: hashPassword(password) };
  await set(`user:${user.id}`, JSON.stringify(user));
  await set(`user-name:${name}`, user.id);
  return user;
}
