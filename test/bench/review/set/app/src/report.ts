// Quotes a field when it holds a comma, a quote or a line break; a quote inside is doubled.
export function csvField(value: string | number): string {
  const s = String(value);
  return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

export function toCsv(rows: (string | number)[][]): string {
  return rows.map((row) => row.map(csvField).join(',')).join('\n') + (rows.length > 0 ? '\n' : '');
}
