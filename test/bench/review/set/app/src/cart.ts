import { add, multiply, type Cents } from './money.ts';

export interface CartItem {
  sku: string;
  qty: number;
  unitCents: Cents;
  taxExempt?: boolean;
}
export type Cart = CartItem[];

// Adding a sku that is already in the cart raises its quantity.
export function addItem(cart: Cart, item: CartItem): Cart {
  if (item.qty <= 0) throw new RangeError('qty must be more than 0');
  const same = cart.find((i) => i.sku === item.sku);
  if (same === undefined) return [...cart, { ...item }];
  return cart.map((i) => (i === same ? { ...i, qty: i.qty + item.qty } : i));
}

export function subtotal(cart: Cart): Cents {
  return cart.reduce((sum, i) => add(sum, multiply(i.unitCents, i.qty)), 0);
}

export function itemCount(cart: Cart): number {
  return cart.reduce((n, i) => n + i.qty, 0);
}
