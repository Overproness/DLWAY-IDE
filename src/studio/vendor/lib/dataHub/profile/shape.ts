// The finer questions a profile answers beyond "how many are empty": how lopsided a distribution is, how text is written (its lengths and patterns), how sure the tool is
// of a column's type, which date formats a column mixes, what a date column's calendar looks like, which columns decide others, and which columns are empty together.
// Pure functions over arrays of cells (and of rows for the table-level ones), no engine, so the same answers come from a preview and from the whole table.

import type { DataHubCell } from "../types";

const empty = (v: DataHubCell | undefined): boolean => v === null || v === undefined || (typeof v === "string" && v.trim() === "");

// ── how lopsided a distribution is ───────────────────────────────────────────────────────────────────────────────────────

/** Sample skewness (Fisher–Pearson, adjusted: Excel's SKEW and DuckDB's skewness()); null for fewer than 3 numbers or no spread. */
export function sampleSkewness(xs: readonly number[]): number | null {
  const n = xs.length;
  if (n < 3) return null;
  const mean = xs.reduce((s, v) => s + v, 0) / n;
  const s = Math.sqrt(xs.reduce((t, v) => t + (v - mean) ** 2, 0) / (n - 1));
  if (s === 0) return null;
  return (n / ((n - 1) * (n - 2))) * xs.reduce((t, v) => t + ((v - mean) / s) ** 3, 0);
}

/** Sample excess kurtosis (Excel's KURT, DuckDB's kurtosis()); null for fewer than 4 numbers or no spread. */
export function sampleKurtosis(xs: readonly number[]): number | null {
  const n = xs.length;
  if (n < 4) return null;
  const mean = xs.reduce((s, v) => s + v, 0) / n;
  const s = Math.sqrt(xs.reduce((t, v) => t + (v - mean) ** 2, 0) / (n - 1));
  if (s === 0) return null;
  return ((n * (n + 1)) / ((n - 1) * (n - 2) * (n - 3))) * xs.reduce((t, v) => t + ((v - mean) / s) ** 4, 0) - (3 * (n - 1) ** 2) / ((n - 2) * (n - 3));
}

// ── rank correlations and association of categories ─────────────────────────────────────────────────────────────────────

/** The ranks of values, ties sharing the average rank (1-based). */
export function ranks(xs: readonly number[]): number[] {
  const order = xs.map((v, i) => [v, i] as const).sort((a, b) => a[0] - b[0]);
  const out = new Array<number>(xs.length);
  for (let i = 0; i < order.length; ) {
    let j = i;
    while (j + 1 < order.length && order[j + 1][0] === order[i][0]) j++;
    const rank = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) out[order[k][1]] = rank;
    i = j + 1;
  }
  return out;
}

function pearson(x: readonly number[], y: readonly number[]): number | null {
  const n = x.length;
  if (n < 2) return null;
  const mx = x.reduce((s, v) => s + v, 0) / n;
  const my = y.reduce((s, v) => s + v, 0) / n;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    sxy += (x[i] - mx) * (y[i] - my);
    sxx += (x[i] - mx) ** 2;
    syy += (y[i] - my) ** 2;
  }
  return sxx === 0 || syy === 0 ? null : sxy / Math.sqrt(sxx * syy);
}

/** Spearman's rho: Pearson's correlation of the ranks, so a steady rise that is not a straight line still gives 1. */
export function spearman(x: readonly number[], y: readonly number[]): number | null {
  return pearson(ranks(x), ranks(y));
}

/** Kendall's tau-b: pairs that agree against pairs that disagree, corrected for ties. */
export function kendall(x: readonly number[], y: readonly number[]): number | null {
  const n = x.length;
  let concordant = 0;
  let discordant = 0;
  let tiesX = 0;
  let tiesY = 0;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const dx = Math.sign(x[i] - x[j]);
      const dy = Math.sign(y[i] - y[j]);
      if (dx === 0 && dy === 0) continue;
      if (dx === 0) tiesX++;
      else if (dy === 0) tiesY++;
      else if (dx === dy) concordant++;
      else discordant++;
    }
  }
  const denom = Math.sqrt((concordant + discordant + tiesX) * (concordant + discordant + tiesY));
  return denom === 0 ? null : (concordant - discordant) / denom;
}

/** Cramér's V between two categorical columns (bias-corrected, Bergsma 2013), 0 for no association and 1 for each deciding the other. Pairs with an empty cell are left out. */
export function cramersV(a: readonly DataHubCell[], b: readonly DataHubCell[]): number | null {
  const pairs: [string, string][] = [];
  for (let i = 0; i < a.length; i++) if (!empty(a[i]) && !empty(b[i])) pairs.push([String(a[i]), String(b[i])]);
  const n = pairs.length;
  if (n < 2) return null;
  const rowsOf = [...new Set(pairs.map((p) => p[0]))];
  const colsOf = [...new Set(pairs.map((p) => p[1]))];
  const r = rowsOf.length;
  const c = colsOf.length;
  if (r < 2 || c < 2) return null;
  const rowIdx = new Map(rowsOf.map((v, i) => [v, i]));
  const colIdx = new Map(colsOf.map((v, i) => [v, i]));
  const table = Array.from({ length: r }, () => new Array<number>(c).fill(0));
  for (const [x, y] of pairs) table[rowIdx.get(x)!][colIdx.get(y)!]++;
  const rowTotals = table.map((row) => row.reduce((s, v) => s + v, 0));
  const colTotals = colsOf.map((_, j) => table.reduce((s, row) => s + row[j], 0));
  let chi2 = 0;
  for (let i = 0; i < r; i++) for (let j = 0; j < c; j++) {
    const expected = (rowTotals[i] * colTotals[j]) / n;
    chi2 += (table[i][j] - expected) ** 2 / expected;
  }
  const phi2 = chi2 / n;
  const phi2corr = Math.max(0, phi2 - ((r - 1) * (c - 1)) / (n - 1));
  const rCorr = r - ((r - 1) ** 2) / (n - 1);
  const cCorr = c - ((c - 1) ** 2) / (n - 1);
  const denom = Math.min(rCorr - 1, cCorr - 1);
  return denom <= 0 ? null : Math.sqrt(phi2corr / denom);
}

export interface PairAssociation {
  a: string;
  b: string;
  method: "spearman" | "kendall" | "cramers-v";
  value: number;
  n: number;
}

const numberOf = (v: DataHubCell | undefined): number | null => (typeof v === "number" ? (Number.isFinite(v) ? v : null) : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null);

/** Rank correlations of every pair of number columns, and Cramér's V of every pair of text columns (those with up to `maxCategories` different values). */
export function associations(headers: readonly string[], rows: readonly DataHubCell[][], options: { maxCategories?: number; maxPairs?: number } = {}): PairAssociation[] {
  const maxCategories = options.maxCategories ?? 30;
  const columns = headers.map((_, i) => rows.map((r) => r[i] ?? null));
  const isNumber = columns.map((col) => {
    const present = col.filter((v) => !empty(v));
    return present.length > 1 && present.every((v) => numberOf(v) !== null);
  });
  const isCategory = columns.map((col, i) => {
    if (isNumber[i]) return false;
    const present = col.filter((v) => !empty(v));
    return present.length > 1 && new Set(present.map(String)).size <= maxCategories && new Set(present.map(String)).size > 1;
  });
  const out: PairAssociation[] = [];
  for (let i = 0; i < headers.length; i++) {
    for (let j = i + 1; j < headers.length; j++) {
      if (isNumber[i] && isNumber[j]) {
        const xs: number[] = [];
        const ys: number[] = [];
        for (let r = 0; r < rows.length; r++) {
          const x = numberOf(columns[i][r]);
          const y = numberOf(columns[j][r]);
          if (x !== null && y !== null) (xs.push(x), ys.push(y));
        }
        for (const method of ["spearman", "kendall"] as const) {
          const value = method === "spearman" ? spearman(xs, ys) : kendall(xs, ys);
          if (value !== null) out.push({ a: headers[i], b: headers[j], method, value, n: xs.length });
        }
      } else if (isCategory[i] && isCategory[j]) {
        const value = cramersV(columns[i], columns[j]);
        if (value !== null) out.push({ a: headers[i], b: headers[j], method: "cramers-v", value, n: columns[i].filter((v, r) => !empty(v) && !empty(columns[j][r])).length });
      }
      if (options.maxPairs && out.length >= options.maxPairs) return out;
    }
  }
  return out;
}

// ── how text is written ─────────────────────────────────────────────────────────────────────────────────────────────────

/** A value as a pattern: a capital letter is A, a small letter a, a digit 9, anything else itself (a phone number 0300-1234567 is 9999-9999999). */
export function patternOf(value: string, collapse = false): string {
  const written = value.replace(/\p{Lu}/gu, "A").replace(/\p{Ll}/gu, "a").replace(/\p{Lo}/gu, "a").replace(/\d/g, "9");
  return collapse ? written.replace(/(.)\1+/g, "$1+") : written;
}

export interface TextShape {
  lengths: { min: number; max: number; mean: number; median: number; histogram: { length: number; count: number }[] };
  patterns: { pattern: string; count: number; example: string }[];
  /** The share of values that have the most common pattern: close to 1 for a code, a phone number or a postcode; small for free text. */
  topPatternShare: number;
  blank: number;
  leadingOrTrailingSpace: number;
}

export function textShape(values: readonly DataHubCell[], options: { maxPatterns?: number; collapse?: boolean } = {}): TextShape | null {
  const texts = values.filter((v): v is string | number | boolean => !empty(v)).map(String);
  if (texts.length === 0) return null;
  const lengths = texts.map((t) => t.length).sort((a, b) => a - b);
  const byLength = new Map<number, number>();
  for (const l of lengths) byLength.set(l, (byLength.get(l) ?? 0) + 1);
  const patterns = new Map<string, { count: number; example: string }>();
  for (const t of texts) {
    const p = patternOf(t, options.collapse);
    const entry = patterns.get(p);
    if (entry) entry.count++;
    else patterns.set(p, { count: 1, example: t });
  }
  const sorted = [...patterns].sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0]));
  return {
    lengths: {
      min: lengths[0],
      max: lengths[lengths.length - 1],
      mean: lengths.reduce((s, v) => s + v, 0) / lengths.length,
      median: lengths.length % 2 ? lengths[(lengths.length - 1) / 2] : (lengths[lengths.length / 2 - 1] + lengths[lengths.length / 2]) / 2,
      histogram: [...byLength].sort((a, b) => a[0] - b[0]).map(([length, count]) => ({ length, count })),
    },
    patterns: sorted.slice(0, options.maxPatterns ?? 10).map(([pattern, v]) => ({ pattern, count: v.count, example: v.example })),
    topPatternShare: sorted[0][1].count / texts.length,
    blank: values.filter((v) => typeof v === "string" && v.length > 0 && v.trim() === "").length,
    leadingOrTrailingSpace: texts.filter((t) => t !== t.trim()).length,
  };
}

// ── what type a column is, and how sure ─────────────────────────────────────────────────────────────────────────────────

export type InferredKind = "whole number" | "decimal" | "date" | "date and time" | "true/false" | "text";

export interface TypeReport {
  /** The kind most values read as. */
  kind: InferredKind;
  /** The share of non-empty values that read as that kind (1 = all of them). */
  confidence: number;
  counts: Record<InferredKind, number>;
  empty: number;
  /** A few values that do not read as the main kind, to look at. */
  exceptions: string[];
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_DATETIME = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/;
const TRUE_FALSE = /^(true|false|yes|no|y|n|t|f)$/i;

function kindOfCell(v: DataHubCell): InferredKind {
  if (typeof v === "number") return Number.isInteger(v) ? "whole number" : "decimal";
  if (typeof v === "boolean") return "true/false";
  const t = String(v).trim();
  if (/^[+-]?\d+$/.test(t)) return "whole number";
  if (/^[+-]?(\d+\.\d*|\.\d+)([eE][+-]?\d+)?$/.test(t) || /^[+-]?\d+[eE][+-]?\d+$/.test(t)) return "decimal";
  if (ISO_DATE.test(t) || detectDateFormat(t) !== null) return "date";
  if (ISO_DATETIME.test(t)) return "date and time";
  if (TRUE_FALSE.test(t)) return "true/false";
  return "text";
}

/** What the values of a column read as, and how many of each: "98% whole numbers, 2% text", with the odd ones named. */
export function typeReport(values: readonly DataHubCell[]): TypeReport | null {
  const counts: Record<InferredKind, number> = { "whole number": 0, decimal: 0, date: 0, "date and time": 0, "true/false": 0, text: 0 };
  const present = values.filter((v) => !empty(v));
  if (present.length === 0) return null;
  const kinds = present.map(kindOfCell);
  for (const k of kinds) counts[k]++;
  // A column of whole numbers with a few decimals is numbers: the more general kind wins when the two together are the majority.
  const numericTotal = counts["whole number"] + counts.decimal;
  let kind = (Object.keys(counts) as InferredKind[]).reduce((best, k) => (counts[k] > counts[best] ? k : best));
  let agree = counts[kind];
  if (kind !== "text" && numericTotal > agree && (kind === "whole number" || kind === "decimal")) {
    kind = counts.decimal > 0 ? "decimal" : "whole number";
    agree = numericTotal;
  }
  const exceptions: string[] = [];
  const mainSet = kind === "decimal" || kind === "whole number" ? new Set<InferredKind>(["whole number", "decimal"]) : new Set<InferredKind>([kind]);
  present.forEach((v, i) => {
    if (!mainSet.has(kinds[i]) && exceptions.length < 5 && !exceptions.includes(String(v))) exceptions.push(String(v));
  });
  return { kind, confidence: agree / present.length, counts, empty: values.length - present.length, exceptions };
}

// ── dates written in different ways ─────────────────────────────────────────────────────────────────────────────────────

export interface DateFormatName {
  id: string;
  label: string;
}

/** The date format a text is written in, or null when it is not a date. Where day and month could be either (05/01/2024) it says so in `ambiguous`. */
export function detectDateFormat(text: string): (DateFormatName & { ambiguous?: boolean }) | null {
  const t = text.trim();
  let m: RegExpExecArray | null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return { id: "yyyy-mm-dd", label: "2024-01-05" };
  if ((m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(t))) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    if (a > 12 && b <= 12) return { id: "dd/mm/yyyy", label: "25/01/2024" };
    if (b > 12 && a <= 12) return { id: "mm/dd/yyyy", label: "01/25/2024" };
    return a <= 12 && b <= 12 ? { id: "nn/nn/yyyy", label: "05/01/2024", ambiguous: true } : null;
  }
  if (/^\d{1,2}\.\d{1,2}\.\d{4}$/.test(t)) return { id: "dd.mm.yyyy", label: "05.01.2024" };
  if (/^\d{1,2}-[A-Za-z]{3}-\d{2,4}$/.test(t)) return { id: "d-mmm-yy", label: "5-Jan-24" };
  if (/^\d{1,2} [A-Za-z]{3,9} \d{4}$/.test(t)) return { id: "d mmmm yyyy", label: "5 January 2024" };
  if (/^[A-Za-z]{3,9} \d{1,2}, \d{4}$/.test(t)) return { id: "mmmm d, yyyy", label: "January 5, 2024" };
  if (/^\d{8}$/.test(t) && Number(t.slice(4, 6)) >= 1 && Number(t.slice(4, 6)) <= 12 && Number(t.slice(6)) >= 1 && Number(t.slice(6)) <= 31 && Number(t.slice(0, 4)) >= 1900) return { id: "yyyymmdd", label: "20240105" };
  return null;
}

export interface DateFormatReport {
  formats: { id: string; label: string; count: number; example: string }[];
  /** Values that are none of them. */
  unrecognised: number;
  /** The column mixes formats: reading it with one of them would get the others wrong. */
  mixed: boolean;
  /** Values written like 05/01/2024 that could be day-first or month-first. */
  ambiguous: number;
}

export function dateFormats(values: readonly DataHubCell[]): DateFormatReport | null {
  const found = new Map<string, { label: string; count: number; example: string }>();
  let unrecognised = 0;
  let ambiguous = 0;
  let any = false;
  for (const v of values) {
    if (empty(v)) continue;
    const text = String(v).trim();
    const iso = ISO_DATETIME.test(text) ? { id: "iso datetime", label: "2024-01-05T14:30:00" } : null;
    const fmt = iso ?? detectDateFormat(text);
    if (!fmt) {
      unrecognised++;
      continue;
    }
    any = true;
    if ((fmt as { ambiguous?: boolean }).ambiguous) ambiguous++;
    const entry = found.get(fmt.id) ?? { label: fmt.label, count: 0, example: text };
    entry.count++;
    found.set(fmt.id, entry);
  }
  if (!any) return null;
  const formats = [...found].map(([id, v]) => ({ id, ...v })).sort((a, b) => b.count - a.count);
  return { formats, unrecognised, mixed: formats.length > 1, ambiguous };
}

// ── a date column's calendar ───────────────────────────────────────────────────────────────────────────────────────────

export interface DateProfile {
  min: string;
  max: string;
  /** The number of calendar days from the first date to the last, inclusive. */
  spanDays: number;
  distinctDays: number;
  /** The longest run of days with no date in it (0 when the dates are continuous), with where it starts. */
  longestGap: { days: number; after: string } | null;
  /** Counts for Monday … Sunday. */
  weekdays: number[];
  /** Dates after the day the profile was made. */
  future: number;
  /** The share of days in the span that have at least one date. */
  coverage: number;
}

const DAY = 86_400_000;
const dayOf = (v: DataHubCell): number | null => {
  if (empty(v)) return null;
  const t = typeof v === "number" ? v : Date.parse(String(v).length === 10 ? `${String(v)}T00:00:00Z` : String(v));
  return Number.isFinite(t) ? Math.floor(t / DAY) : null;
};
const isoOfDay = (d: number): string => new Date(d * DAY).toISOString().slice(0, 10);

export function dateProfile(values: readonly DataHubCell[], today: Date = new Date()): DateProfile | null {
  const days = values.map(dayOf).filter((d): d is number => d !== null);
  if (days.length === 0) return null;
  const sorted = [...new Set(days)].sort((a, b) => a - b);
  const weekdays = new Array<number>(7).fill(0);
  for (const d of days) weekdays[(((d + 3) % 7) + 7) % 7]++; // 1970-01-01 was a Thursday; Monday is 0
  let longest: { days: number; after: string } | null = null;
  for (let i = 1; i < sorted.length; i++) {
    const gap = sorted[i] - sorted[i - 1] - 1;
    if (gap > 0 && (!longest || gap > longest.days)) longest = { days: gap, after: isoOfDay(sorted[i - 1]) };
  }
  const span = sorted[sorted.length - 1] - sorted[0] + 1;
  const todayDay = Math.floor(today.getTime() / DAY);
  return {
    min: isoOfDay(sorted[0]),
    max: isoOfDay(sorted[sorted.length - 1]),
    spanDays: span,
    distinctDays: sorted.length,
    longestGap: longest,
    weekdays,
    future: days.filter((d) => d > todayDay).length,
    coverage: sorted.length / span,
  };
}

// ── which columns decide which, and which are empty together ───────────────────────────────────────────────────────────

export interface Dependency {
  determinant: string;
  dependent: string;
  /** The share of rows whose dependent value is the one most often seen with their determinant value (1 = an exact dependency). */
  strength: number;
  /** Different determinant values: a dependency of a unique column on anything is trivial and left out. */
  groups: number;
}

/** Functional dependencies A → B between single columns: every value of A goes with one value of B (allowing `tolerance` of the rows to disagree, for typos). */
export function functionalDependencies(headers: readonly string[], rows: readonly DataHubCell[][], options: { tolerance?: number; minGroups?: number } = {}): Dependency[] {
  const tolerance = options.tolerance ?? 0;
  const out: Dependency[] = [];
  const columns = headers.map((_, i) => rows.map((r) => (empty(r[i]) ? null : String(r[i]))));
  const distinct = columns.map((c) => new Set(c.filter((v) => v !== null)).size);
  for (let a = 0; a < headers.length; a++) {
    // A column that is unique (or has one value) decides everything or nothing, which says nothing about the data.
    if (distinct[a] <= 1 || distinct[a] >= columns[a].filter((v) => v !== null).length) continue;
    if (distinct[a] < (options.minGroups ?? 2)) continue;
    for (let b = 0; b < headers.length; b++) {
      if (a === b || distinct[b] <= 1) continue;
      const byA = new Map<string, Map<string, number>>();
      let counted = 0;
      for (let r = 0; r < rows.length; r++) {
        const x = columns[a][r];
        const y = columns[b][r];
        if (x === null || y === null) continue;
        counted++;
        const m = byA.get(x) ?? new Map<string, number>();
        m.set(y, (m.get(y) ?? 0) + 1);
        byA.set(x, m);
      }
      if (counted === 0) continue;
      let agree = 0;
      for (const m of byA.values()) agree += Math.max(...m.values());
      const strength = agree / counted;
      if (strength >= 1 - tolerance) out.push({ determinant: headers[a], dependent: headers[b], strength, groups: byA.size });
    }
  }
  return out.sort((x, y) => y.strength - x.strength || y.groups - x.groups);
}

export interface MissingPatterns {
  /** Each combination of empty columns that occurs, commonest first; an empty list of columns is "nothing missing". */
  patterns: { columns: string[]; rows: number }[];
  /** For two columns, the share of rows where one is empty that the other is empty too: how often a gap comes with another. */
  coMissing: { a: string; b: string; share: number; rows: number }[];
}

export function missingPatterns(headers: readonly string[], rows: readonly DataHubCell[][]): MissingPatterns {
  const tally = new Map<string, number>();
  const missingCount = new Array<number>(headers.length).fill(0);
  const together = headers.map(() => new Array<number>(headers.length).fill(0));
  for (const row of rows) {
    const gone = headers.map((_, i) => empty(row[i]));
    tally.set(gone.map((g) => (g ? "1" : "0")).join(""), (tally.get(gone.map((g) => (g ? "1" : "0")).join("")) ?? 0) + 1);
    gone.forEach((g, i) => {
      if (!g) return;
      missingCount[i]++;
      gone.forEach((h, j) => {
        if (h && i !== j) together[i][j]++;
      });
    });
  }
  const patterns = [...tally].map(([bits, n]) => ({ columns: headers.filter((_, i) => bits[i] === "1"), rows: n })).sort((a, b) => b.rows - a.rows);
  const coMissing: MissingPatterns["coMissing"] = [];
  for (let i = 0; i < headers.length; i++) {
    for (let j = i + 1; j < headers.length; j++) {
      if (together[i][j] === 0) continue;
      const either = missingCount[i] + missingCount[j] - together[i][j];
      coMissing.push({ a: headers[i], b: headers[j], share: together[i][j] / either, rows: together[i][j] });
    }
  }
  return { patterns, coMissing: coMissing.sort((x, y) => y.share - x.share) };
}
