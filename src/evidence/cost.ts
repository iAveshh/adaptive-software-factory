/** Reads `total_cost_usd` (UNVERIFIED(cc-cost-field) field name; confirm in Phase 1 acceptance). */
export function extractCost(runJson: unknown): number | null {
  if (typeof runJson !== 'object' || runJson === null) return null;
  const v = (runJson as Record<string, unknown>)['total_cost_usd'];
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
}
