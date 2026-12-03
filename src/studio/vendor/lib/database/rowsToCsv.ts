// The rows of a query as the CSV text a dataset is made from ("Keep these rows as a dataset" on a native SQL result): a cell with a comma, a quote or a line break is quoted.
export function rowsToCsv(headers: readonly string[], rows: readonly (readonly (string | number)[])[]): string {
  const cell = (v: string | number): string => {
    const text = String(v);
    return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  return [headers.map(cell).join(","), ...rows.map((r) => r.map(cell).join(","))].join("\n") + "\n";
}
