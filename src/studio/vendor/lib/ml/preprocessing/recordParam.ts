/** Generic text fields serialize mapping parameters as JSON; dedicated editors
 * supply objects. Accept both representations and reject malformed mappings. */
export function recordParam(value: unknown, label: string): Record<string, unknown> {
  let parsed = value ?? {};
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      throw new Error(`${label} must be a JSON object.`);
    }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${label} must be a JSON object.`);
  }
  return parsed as Record<string, unknown>;
}

export function unionColumnMappings(value: unknown): Record<number, Record<string, string | null>> {
  const mapping = recordParam(value, "Column mappings");
  for (const [index, columns] of Object.entries(mapping)) {
    if (!/^\d+$/.test(index) || !columns || typeof columns !== "object" || Array.isArray(columns)
      || Object.values(columns).some(name => name !== null && typeof name !== "string")) {
      throw new Error("Column mappings must map input numbers to objects containing column names or null.");
    }
  }
  return mapping as Record<number, Record<string, string | null>>;
}

export function joinManualRenames(value: unknown): Record<string, string> {
  const renames = recordParam(value, "Manual renames");
  if (Object.values(renames).some(name => typeof name !== "string")) {
    throw new Error("Manual renames must map column names to text names.");
  }
  return renames as Record<string, string>;
}
