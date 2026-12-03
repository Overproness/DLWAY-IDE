// Milestone 4, ERD canvas — field-level display-format editing (design artboard 10a's own
// "$ 1,234.00" field-format picker). A pure, small formatting module reused by two real
// consumers: a column's own live-formatted sample value on its TableNode card, and a measure's
// own Preview result (measures.ts's Measure gained its own optional `format`, the DAX-accurate
// design — a measure's display format is a property of the measure itself, not inherited from
// whatever column it happens to aggregate).
//
// Deliberately a small, fixed set of real formats rather than a general format-string mini-
// language (Excel/DAX's own "#,##0.00" syntax) — this pass's own scope, disclosed rather than
// silently narrower: "currency"/"percent"/"number" all assume the underlying value is already a
// plain number (SUM/AVG's own output, or a numeric column's own raw value), and "date" assumes an
// ISO-8601-ish string or epoch value Date() can parse. A non-numeric/non-date value under any
// format beyond "none" falls back to a plain String(value) rather than showing garbage.

import type { ColumnFormatSpec } from "@/lib/ml/preprocessing/columnFormat";

export type FieldFormatKind = "none" | "currency" | "percent" | "number" | "date";

/** The data model's field format as the one format a column has (the format saved with the dataset version, which Transform, Profile, dashboards and PrepFlow read): a currency is
 *  a US dollar amount with two decimals, a percent is a number that is already a percentage, and so on. Null for "none". */
export function fieldFormatToSpec(kind: FieldFormatKind): ColumnFormatSpec | null {
  switch (kind) {
    case "currency":
      return { kind: "currency", currencySymbol: "$", currencyPosition: "before", decimalPlaces: 2, thousandsSeparator: true };
    case "percent":
      return { kind: "percentage", percentageStored: "percent", decimalPlaces: 1 };
    case "number":
      return { kind: "number", decimalPlaces: 2, thousandsSeparator: true };
    case "date":
      return { kind: "date" };
    default:
      return null;
  }
}

/** The data model's name for a column's format, for the picker: the closest of its five, "none" when the format is a kind it has no name for (it keeps the format as it is). */
export function specToFieldFormat(spec: ColumnFormatSpec | undefined): FieldFormatKind {
  switch (spec?.kind) {
    case "currency":
      return "currency";
    case "percentage":
      return "percent";
    case "number":
      return "number";
    case "date":
    case "datetime":
      return "date";
    default:
      return "none";
  }
}

export const FIELD_FORMAT_KINDS: readonly FieldFormatKind[] = ["none", "currency", "percent", "number", "date"];

export const FIELD_FORMAT_LABEL: Record<FieldFormatKind, string> = {
  none: "Default",
  currency: "Currency ($)",
  percent: "Percent (%)",
  number: "Number (1,234)",
  date: "Date",
};

/** Formats one real value for display. null/undefined always render as "—", regardless of
 *  format — a missing value has no format to speak of. */
export function formatFieldValue(value: unknown, format: FieldFormatKind): string {
  if (value === null || value === undefined) return "-";
  if (format === "none") return String(value);

  if (format === "currency" || format === "percent" || format === "number") {
    const n = Number(value);
    if (!Number.isFinite(n)) return String(value);
    if (format === "currency") return new Intl.NumberFormat(undefined, { style: "currency", currency: "USD" }).format(n);
    if (format === "number") return new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(n);
    // "percent": the raw value is treated as already-scaled (12.3 -> "12.3%"), NOT a 0-1
    // fraction Intl's own `style: "percent"` would multiply by 100 — most real tabular percent
    // columns already store the scaled number, and silently re-scaling it would be a real,
    // surprising bug (12.3 rendering as "1,230%").
    return `${new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(n)}%`;
  }

  // "date"
  const d = new Date(value as string | number);
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleDateString();
}
