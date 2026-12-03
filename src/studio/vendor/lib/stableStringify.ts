// JSON.stringify with object keys sorted at every depth, so two structurally equal values always
// serialize to the same text regardless of the key order they were built with. Used wherever a
// content identity is derived from a serialized value (recipe dedup, pipeline revision hashes).
// Values JSON can't represent behave like JSON.stringify: undefined/functions are dropped from
// objects (null in arrays).

function sortDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortDeep);
  if (value && typeof value === "object") {
    const source = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) sorted[key] = sortDeep(source[key]);
    return sorted;
  }
  return value;
}

/** `space` indents the output for people to read; the default is the compact form hashes use. */
export function stableStringify(value: unknown, space?: number): string {
  return JSON.stringify(sortDeep(value), null, space);
}
