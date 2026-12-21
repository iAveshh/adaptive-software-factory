export const DEFAULT_SIZE = 20;
export const MAX_SIZE = 100;

// A page size is a whole number from 1 to MAX_SIZE; anything else falls back to the default or the limit.
export function clampSize(size: number | undefined): number {
  if (size === undefined || !Number.isInteger(size) || size < 1) return DEFAULT_SIZE;
  return Math.min(size, MAX_SIZE);
}
