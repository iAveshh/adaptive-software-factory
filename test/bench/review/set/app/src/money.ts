// Amounts are whole cents. Never use floating point for money.
export type Cents = number;

export function add(a: Cents, b: Cents): Cents {
  return a + b;
}

export function multiply(cents: Cents, qty: number): Cents {
  if (!Number.isInteger(qty) || qty < 0) throw new RangeError('qty must be a whole number, 0 or more');
  return cents * qty;
}

// A percentage of an amount, rounded half up to a whole cent.
export function percentOf(cents: Cents, pct: number): Cents {
  return Math.floor((cents * pct + 50) / 100);
}

export function format(cents: Cents): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}
