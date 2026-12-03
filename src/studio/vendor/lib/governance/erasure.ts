// lib/governance/erasure.ts
// Retention and erasure: finding everything a person is in a project's tables when they ask to be forgotten, and removing it; and keeping data only as long as a policy allows. An erasure request names the
// value that identifies the person (an email, a customer id); the plan lists the tables, columns and rows that hold it, so the person deciding sees what will go before it does. The rows are removed (or
// the personal columns of those rows emptied, to keep the figures), the older versions of the table that still hold them are listed to be deleted for good, and the request is kept in a record
// that holds only a code for the subject — the record of an erasure must not itself hold what was erased. A retention policy removes the rows older than its limit by a date column.
import { hashCode } from "./masking";
import type { CellValue, DataFrame, PipelineStep } from "@/lib/ml/preprocessing/types";

export interface ErasureTable {
  id: string;
  name: string;
  df: DataFrame;
  /** Columns to look in; all the text and id columns when not given. */
  columns?: string[];
}

export interface ErasureMatch {
  table: string;
  tableName: string;
  column: string;
  /** Rows (from 0) in which the column holds the subject. */
  rows: number[];
}

export interface ErasurePlan {
  subject: string;
  matches: ErasureMatch[];
  /** The ways the value is spelt where it was found (BOB@Y.COM for bob@y.com): what a step has to match to remove exactly these rows. */
  spellings: string[];
  /** The distinct rows across columns, by table. */
  rowsByTable: Record<string, number[]>;
  totalRows: number;
}

const norm = (v: CellValue, caseSensitive: boolean): string => (caseSensitive ? String(v).trim() : String(v).trim().toLowerCase());

/** Where a subject is: in each table, the columns that hold exactly that value (not a part of a longer text), and the rows. */
export function planErasure(tables: readonly ErasureTable[], subject: string, options: { caseSensitive?: boolean } = {}): ErasurePlan {
  const want = norm(subject, !!options.caseSensitive);
  if (want === "") throw new Error("Give the value that identifies the person: an email address, a customer id.");
  const matches: ErasureMatch[] = [];
  const spellings = new Set<string>();
  const rowsByTable: Record<string, Set<number>> = {};
  for (const table of tables) {
    for (const column of table.df.columns) {
      if (table.columns && !table.columns.includes(column.name)) continue;
      if (!table.columns && column.type !== "string" && column.type !== "text" && column.type !== "int64" && column.type !== "float64") continue;
      const rows: number[] = [];
      column.values.forEach((v, i) => {
        if (v !== null && v !== undefined && v !== "" && norm(v, !!options.caseSensitive) === want) {
          rows.push(i);
          spellings.add(String(v));
        }
      });
      if (rows.length === 0) continue;
      matches.push({ table: table.id, tableName: table.name, column: column.name, rows });
      const set = (rowsByTable[table.id] ??= new Set());
      for (const r of rows) set.add(r);
    }
  }
  const byTable = Object.fromEntries(Object.entries(rowsByTable).map(([id, set]) => [id, [...set].sort((a, b) => a - b)]));
  return { subject, matches, spellings: [...spellings], rowsByTable: byTable, totalRows: Object.values(byTable).reduce((n, rows) => n + rows.length, 0) };
}

/** The table without the rows. */
export function eraseRows(df: DataFrame, rows: readonly number[]): DataFrame {
  const gone = new Set(rows);
  const keep: number[] = [];
  for (let i = 0; i < df.rowCount; i++) if (!gone.has(i)) keep.push(i);
  return { ...df, rowCount: keep.length, columns: df.columns.map((c) => ({ ...c, values: keep.map((i) => c.values[i]) })) };
}

/** The table with the personal columns of those rows emptied and the rows kept: the figures stay, the person goes. */
export function anonymizeRows(df: DataFrame, rows: readonly number[], columns: readonly string[]): DataFrame {
  const targets = new Set(rows);
  const personal = new Set(columns);
  return { ...df, columns: df.columns.map((c) => (personal.has(c.name) ? { ...c, values: c.values.map((v, i) => (targets.has(i) ? null : v)) } : c)) };
}

/** The recipe step that removes the rows where any of the columns holds the subject: what a person applies in Transform to erase them from the table. */
export function erasureStep(columns: readonly string[], spellings: readonly string[]): Pick<PipelineStep, "transformId" | "params"> {
  return { transformId: "filter-rows", params: { conditions: columns.map((column) => ({ column, operator: "in_list", value: spellings.join(","), values: [...spellings] })), logic: "OR", action: "remove" } };
}

/** The recipe step that removes the rows older than a retention policy keeps. */
export function retentionStep(policy: Pick<RetentionPolicy, "dateColumn" | "keepDays">, now: number): Pick<PipelineStep, "transformId" | "params"> {
  const cutoff = new Date(now - policy.keepDays * 864e5).toISOString().slice(0, 10);
  return { transformId: "filter-rows", params: { conditions: [{ column: policy.dateColumn, operator: "date_before", value: cutoff }], logic: "AND", action: "remove" } };
}

export interface ErasureRecord {
  id: string;
  /** A code for the subject, so the record can show a request was met without holding who it was about. */
  subjectCode: string;
  requestedBy: string;
  at: number;
  mode: "remove-rows" | "empty-columns";
  tables: { id: string; name: string; rows: number; columns: string[] }[];
  /** Versions of the tables that still held the person and were deleted for good. */
  versionsDeleted: number;
  note?: string;
}

export function erasureRecord(plan: ErasurePlan, input: { id: string; requestedBy: string; at: number; mode: ErasureRecord["mode"]; versionsDeleted?: number; note?: string }): ErasureRecord {
  const byTable = new Map<string, ErasureRecord["tables"][number]>();
  for (const m of plan.matches) {
    const entry = byTable.get(m.table) ?? { id: m.table, name: m.tableName, rows: plan.rowsByTable[m.table]?.length ?? 0, columns: [] };
    entry.columns.push(m.column);
    byTable.set(m.table, entry);
  }
  return { id: input.id, subjectCode: hashCode(plan.subject.trim().toLowerCase()), requestedBy: input.requestedBy, at: input.at, mode: input.mode, tables: [...byTable.values()], versionsDeleted: input.versionsDeleted ?? 0, ...(input.note ? { note: input.note } : {}) };
}

export interface RetentionPolicy {
  /** The column that dates a row. */
  dateColumn: string;
  keepDays: number;
  /** Remove the rows, or empty their personal columns and keep the rest. */
  action: "remove" | "empty";
  personalColumns?: string[];
}

function momentOf(v: CellValue): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v !== "string") return null;
  const t = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(v) ? `${v}T00:00:00Z` : v);
  return Number.isNaN(t) ? null : t;
}

/** The rows older than the policy keeps. A row with no date is kept (nothing says it is old). */
export function expiredRows(df: DataFrame, policy: RetentionPolicy, now: number): number[] {
  const column = df.columns.find((c) => c.name === policy.dateColumn);
  if (!column) throw new Error(`There is no column "${policy.dateColumn}" to date the rows by.`);
  const cutoff = now - policy.keepDays * 864e5;
  const out: number[] = [];
  column.values.forEach((v, i) => {
    const ms = momentOf(v);
    if (ms !== null && ms < cutoff) out.push(i);
  });
  return out;
}

export function applyRetention(df: DataFrame, policy: RetentionPolicy, now: number): { df: DataFrame; affected: number } {
  const rows = expiredRows(df, policy, now);
  if (rows.length === 0) return { df, affected: 0 };
  return { df: policy.action === "remove" ? eraseRows(df, rows) : anonymizeRows(df, rows, policy.personalColumns ?? []), affected: rows.length };
}
