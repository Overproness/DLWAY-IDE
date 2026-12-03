// Turns rows into CSV text (RFC 4180 quoting): a field containing a comma, a quote or a line break is
// quoted and its quotes doubled. Null and undefined become empty fields. Used where a pipeline step
// has to hand a dataset to something outside DLWAY as a file.

function field(value: unknown): string {
  if (value === null || value === undefined) return "";
  const text = typeof value === "string" ? value : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCsvText(headers: string[], rows: unknown[][]): string {
  const lines = [headers.map(field).join(",")];
  for (const row of rows) lines.push(row.map(field).join(","));
  return lines.join("\n") + "\n";
}
