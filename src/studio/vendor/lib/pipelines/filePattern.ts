// A file-name pattern with * (any characters) and ? (one character), matched without regard to case: "*.csv", "orders_??.xlsx". An empty pattern matches every name.
export function matchesPattern(pattern: string | undefined, name: string): boolean {
  const text = (pattern ?? "").trim();
  if (text === "") return true;
  const expression = text.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
  return new RegExp(`^${expression}$`, "i").test(name);
}
