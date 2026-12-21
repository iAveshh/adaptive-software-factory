import type { Cart } from './cart.ts';
import { subtotal } from './cart.ts';
import { reserve } from './inventory.ts';
import { log } from './log.ts';
import { get, keys, set } from './store.ts';

export type OrderStatus = 'placed' | 'paid' | 'shipped' | 'cancelled';

export interface Order {
  id: string;
  owner: string;
  items: Cart;
  totalCents: number;
  status: OrderStatus;
}

let counter = 0;

export async function saveOrder(order: Order): Promise<void> {
  await set(`order:${order.id}`, JSON.stringify(order));
}

export async function getOrder(id: string): Promise<Order | undefined> {
  const raw = await get(`order:${id}`);
  return raw === undefined ? undefined : (JSON.parse(raw) as Order);
}

// Reserves the stock of every line, then saves the order as placed.
export async function placeOrder(owner: string, cart: Cart): Promise<Order> {
  if (cart.length === 0) throw new Error('orders: the cart is empty');
  for (const line of cart) await reserve(line.sku, line.qty);
  const order: Order = { id: `o${++counter}`, owner, items: cart, totalCents: subtotal(cart), status: 'placed' };
  await saveOrder(order);
  log('order.placed', { id: order.id, total: order.totalCents });
  return order;
}

export async function listOrders(): Promise<Order[]> {
  const out: Order[] = [];
  for (const k of await keys('order:')) out.push(JSON.parse((await get(k))!) as Order);
  return out;
}
