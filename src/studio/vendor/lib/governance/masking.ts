// lib/governance/masking.ts
// Dynamic data masking: the data is stored once, whole, and what a person sees of a column depends on the role they are looking as — the owner sees everything, a role named on a rule sees that column
// in full, anyone else sees it masked (a***@x.com, ***-1234, a year for a date, a bucket for an amount). A mask is applied when the data is read for a view or an export, never to the stored data, so
// turning a rule off shows the real values again. A hash mask keeps the same value the same code, so a masked column still joins and counts.
import type { CellValue, DataFrame } from "@/lib/ml/preprocessing/types";

export type MaskKind = "email" | "last4" | "first-letter" | "full" | "hash" | "bucket" | "year" | "empty";

export const MASKS: { id: MaskKind; label: string; example: string }[] = [
  { id: "email", label: "Email address", example: "a***@x.com" },
  { id: "last4", label: "Only the last 4 characters", example: "******1234" },
  { id: "first-letter", label: "Only the first letter", example: "J***" },
  { id: "full", label: "Hidden", example: "••••" },
  { id: "hash", label: "A code (the same value gives the same code)", example: "h_3fa9c2e1" },
  { id: "bucket", label: "A range, for an amount", example: "1000-1999" },
  { id: "year", label: "Only the year, for a date", example: "2024" },
  { id: "empty", label: "Empty", example: "(nothing)" },
];

export interface MaskRule {
  column: string;
  mask: MaskKind;
  /** The roles that see the column unmasked. Anyone looking as another role sees it masked; the owner (no role) sees everything. */
  seeFull: string[];
  /** For a bucket: the width of a range (1000 when not given). */
  bucket?: number;
}

/** A short, stable code for a text: the same text always gives the same one. (Not a secret: it is for keeping a join, not for hiding a value from someone who can guess it.) */
export function hashCode(text: string): string {
  let a = 0xdeadbeef ^ text.length;
  let b = 0x41c6ce57 ^ text.length;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return `h_${((a >>> 0).toString(16).padStart(8, "0") + (b >>> 0).toString(16).padStart(8, "0")).slice(0, 10)}`;
}

/** A value as the mask shows it. An empty cell stays empty (nothing to hide), so a mask does not give away which cells are filled. */
export function maskValue(value: CellValue, rule: Pick<MaskRule, "mask" | "bucket">): CellValue {
  if (value === null || value === undefined || value === "") return value ?? null;
  const text = String(value);
  switch (rule.mask) {
    case "email": {
      const at = text.indexOf("@");
      return at <= 0 ? `${text[0]}***` : `${text[0]}***${text.slice(at)}`;
    }
    case "last4": return text.length <= 4 ? "*".repeat(text.length) : `${"*".repeat(text.length - 4)}${text.slice(-4)}`;
    case "first-letter": return `${text[0]}***`;
    case "full": return "••••";
    case "hash": return hashCode(text);
    case "bucket": {
      const n = typeof value === "number" ? value : Number(text);
      if (!Number.isFinite(n)) return "••••";
      const width = rule.bucket && rule.bucket > 0 ? rule.bucket : 1000;
      const lo = Math.floor(n / width) * width;
      return `${lo}-${lo + width - 1}`;
    }
    case "year": {
      const ms = typeof value === "number" ? value : Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(text) ? `${text}T00:00:00Z` : text);
      return Number.isNaN(ms) ? "••••" : String(new Date(ms).getUTCFullYear());
    }
    case "empty": return null;
  }
}

/** Whether a role sees the column as it is. The owner (looking as no role) sees everything. */
export const seesFull = (rule: MaskRule, role: string | null): boolean => role === null || rule.seeFull.some((r) => r.toLowerCase() === role.toLowerCase());

/** The roles a set of rules names, for a "view as" list. */
export function rolesOf(rules: readonly MaskRule[]): string[] {
  const seen = new Map<string, string>();
  for (const role of rules.flatMap((r) => r.seeFull)) if (!seen.has(role.toLowerCase())) seen.set(role.toLowerCase(), role);
  return [...seen.values()].sort((a, b) => a.localeCompare(b));
}

export interface MaskedFrame {
  df: DataFrame;
  /** The columns that were masked for this role. */
  masked: string[];
}

/** The table as a role sees it. A column that is masked becomes text (a masked amount is a range), and the stored table is not touched. */
export function applyMasks(df: DataFrame, rules: readonly MaskRule[], role: string | null): MaskedFrame {
  const active = rules.filter((r) => df.columns.some((c) => c.name === r.column) && !seesFull(r, role));
  if (active.length === 0) return { df, masked: [] };
  const byColumn = new Map(active.map((r) => [r.column, r]));
  return {
    df: { ...df, columns: df.columns.map((c) => (byColumn.has(c.name) ? { ...c, type: byColumn.get(c.name)!.mask === "empty" ? c.type : "string", values: c.values.map((v) => maskValue(v, byColumn.get(c.name)!)) } : c)) },
    masked: active.map((r) => r.column),
  };
}

/** The same for records (the rows a dashboard draws from). */
export function maskRecords<T extends Record<string, unknown>>(records: readonly T[], rules: readonly MaskRule[], role: string | null): T[] {
  const active = rules.filter((r) => !seesFull(r, role) && (records.length === 0 || r.column in (records[0] ?? {})));
  if (active.length === 0) return records as T[];
  return records.map((row) => {
    const copy: Record<string, unknown> = { ...row };
    for (const r of active) copy[r.column] = maskValue(row[r.column] as CellValue, r);
    return copy as T;
  });
}

export function describeRule(rule: MaskRule): string {
  const m = MASKS.find((x) => x.id === rule.mask);
  return `${rule.column}: ${m?.label.toLowerCase() ?? rule.mask} (${m?.example ?? ""}); ${rule.seeFull.length > 0 ? `seen in full by ${rule.seeFull.join(", ")}` : "seen in full by the owner only"}`;
}
