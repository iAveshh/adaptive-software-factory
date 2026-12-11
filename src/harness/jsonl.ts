/**
 * Defensive JSON-lines parsing shared by the adapters whose output schema is not documented. Collects every line
 * that is a JSON object (or, failing that, the whole output as one pretty-printed object), and reports whether any
 * object looks like an error: `type`, `level` or `status` equal to `error`, or a non-empty `error` string or an
 * `error` object.
 */
export function parseJsonLines(stdout: string): { objects: Record<string, unknown>[]; hasError: boolean } {
  const objects: Record<string, unknown>[] = [];
  const take = (t: string): void => {
    try {
      const v: unknown = JSON.parse(t);
      if (typeof v === 'object' && v !== null && !Array.isArray(v)) objects.push(v as Record<string, unknown>);
    } catch {
      /* not a JSON line */
    }
  };
  for (const line of stdout.split('\n')) if (line.trim() !== '') take(line);
  if (objects.length === 0) take(stdout); // a single pretty-printed object
  const isErr = (o: Record<string, unknown>): boolean => {
    const f = (x: unknown): boolean => typeof x === 'string' && x.toLowerCase() === 'error';
    const e = o['error'];
    const hasErr = (typeof e === 'string' && e !== '') || (typeof e === 'object' && e !== null);
    return f(o['type']) || f(o['level']) || f(o['status']) || hasErr;
  };
  return { objects, hasError: objects.some(isErr) };
}
