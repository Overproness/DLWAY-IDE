// Hashing shared by every part of DLWAY that writes something another program has to be able to check: a Research run, a portable project
// (docs/project-format.md), a capsule. A hash is only useful if TypeScript and Python agree on it, so the canonical form is one function in
// each language, held to each other by a test (__tests__/portable/hash.test.ts).
//
// Canonical JSON: object keys sorted by UTF-16 code unit, no whitespace, numbers in ECMAScript's form. The Python twin below produces the same
// bytes (it writes `1e-8` as `1e-8` and `1e21` as `1e+21`, as JSON.stringify does).

export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, v]) => `${JSON.stringify(key)}:${canonicalJson(v)}`).join(",")}}`;
  return JSON.stringify(value);
}
export async function sha256(value: string | Uint8Array): Promise<string> {
  const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value;
  const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes).buffer);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}
export async function fingerprint(value: unknown): Promise<string> { return sha256(canonicalJson(value)); }
export function newId(prefix: string): string { return `${prefix}-${crypto.randomUUID()}`; }

/** ECMAScript-compatible JSON numbers for the portable configuration/hash contract. */
export const PYTHON_CANONICAL = String.raw`def canonical(value):
    from decimal import Decimal
    def number(item):
        if not math.isfinite(item): raise ValueError("Nonfinite canonical number")
        if item == 0: return "0"
        if isinstance(item, int): return str(item)
        text = repr(item).lower()
        if 1e-6 <= abs(item) < 1e21:
            return format(Decimal(text), "f").rstrip("0").rstrip(".") if "." in format(Decimal(text), "f") else format(Decimal(text), "f")
        mantissa, exponent = text.split("e")
        if mantissa.endswith(".0"): mantissa = mantissa[:-2]
        power = int(exponent)
        return mantissa + "e" + ("+" if power >= 0 else "-") + str(abs(power))
    if value is None: return "null"
    if value is True: return "true"
    if value is False: return "false"
    if isinstance(value, (int, float)): return number(value)
    if isinstance(value, str): return json.dumps(value, ensure_ascii=False)
    if isinstance(value, list): return "[" + ",".join(canonical(item) for item in value) + "]"
    if isinstance(value, dict):
        keys = sorted(value, key=lambda key: key.encode("utf-16be"))
        return "{" + ",".join(canonical(key) + ":" + canonical(value[key]) for key in keys) + "}"
    raise TypeError("Unsupported canonical value")
`;
