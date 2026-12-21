// An in-memory event log. Tests read it back with entries().
export interface LogEntry {
  event: string;
  fields: Record<string, string | number | boolean>;
}

const list: LogEntry[] = [];

export function log(event: string, fields: LogEntry['fields'] = {}): void {
  list.push({ event, fields: { ...fields } });
}

export function entries(): readonly LogEntry[] {
  return list;
}

export function clearLog(): void {
  list.length = 0;
}
