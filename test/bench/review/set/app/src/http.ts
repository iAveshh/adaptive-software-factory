import { sessionOf, login } from './auth.ts';
import { listOrders, placeOrder } from './orders.ts';
import type { Cart } from './cart.ts';

export interface Req {
  method: string;
  path: string;
  headers: Record<string, string>;
  body?: unknown;
}
export interface Res {
  status: number;
  body: unknown;
}

const json = (status: number, body: unknown): Res => ({ status, body });

// A router as a plain function. The session token comes from the authorization header.
export async function handle(req: Req): Promise<Res> {
  const route = `${req.method} ${req.path}`;
  if (route === 'POST /login') {
    const b = req.body as { name?: string; password?: string } | undefined;
    try {
      return json(200, { token: await login(b?.name ?? '', b?.password ?? '') });
    } catch {
      return json(401, { error: 'bad name or password' });
    }
  }
  const user = await sessionOf(req.headers['authorization']);
  if (user === undefined) return json(401, { error: 'sign in first' });
  if (route === 'GET /orders') {
    return json(200, (await listOrders()).filter((o) => o.owner === user.name));
  }
  if (route === 'POST /orders') {
    try {
      return json(201, await placeOrder(user.name, req.body as Cart));
    } catch (e) {
      return json(400, { error: (e as Error).message });
    }
  }
  return json(404, { error: 'not found' });
}
