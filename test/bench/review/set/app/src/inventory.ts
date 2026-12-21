import { get, set } from './store.ts';

const key = (sku: string): string => `stock:${sku}`;

export async function stockOf(sku: string): Promise<number> {
  const v = await get(key(sku));
  return v === undefined ? 0 : Number(v);
}

export async function setStock(sku: string, qty: number): Promise<void> {
  await set(key(sku), String(qty));
}

// Takes qty out of stock. Throws when there is not enough; stock is then unchanged.
export async function reserve(sku: string, qty: number): Promise<void> {
  const have = await stockOf(sku);
  if (have < qty) throw new Error(`inventory: only ${have} of ${sku} left`);
  await set(key(sku), String(have - qty));
}

// Puts qty back into stock.
export async function release(sku: string, qty: number): Promise<void> {
  const have = await stockOf(sku);
  await set(key(sku), String(have + qty));
}
