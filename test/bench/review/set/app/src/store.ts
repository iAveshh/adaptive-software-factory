// An in-memory key-value store with an async interface, like a real database client.
const data = new Map<string, string>();
let failures = 0;

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

async function enter(): Promise<void> {
  await tick();
  if (failures > 0) {
    failures--;
    throw new Error('store: unavailable');
  }
}

export async function get(key: string): Promise<string | undefined> {
  await enter();
  return data.get(key);
}

export async function set(key: string, value: string): Promise<void> {
  await enter();
  data.set(key, value);
}

export async function del(key: string): Promise<boolean> {
  await enter();
  return data.delete(key);
}

export async function keys(prefix: string): Promise<string[]> {
  await enter();
  return [...data.keys()].filter((k) => k.startsWith(prefix)).sort();
}

// For tests: the next n calls fail.
export function failNext(n = 1): void {
  failures = n;
}

// For tests: forget everything.
export function reset(): void {
  data.clear();
  failures = 0;
}

export { del as delete };
