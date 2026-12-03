// The year → month → day tree the column menu shows for a date column, in place of the flat list of values: the days the column holds with how often each occurs (read from the
// whole table when the steps so far run as SQL, else from the preview's rows), grouped into months and years, and the choice made in it turned back into the shortest list of
// years, months and days that says the same thing (a whole year ticked is "2024", not 366 days). Pure apart from the one query.

import { dayOfCell, isoOfDay } from "../../ml/preprocessing/transforms/row/filterDates";
import type { DataFrame } from "../../ml/preprocessing/types";
import { quoteIdent } from "../engine/sql";
import type { EngineHandle } from "../engine/types";

export interface DayCount {
  /** 2024-03-05 */
  day: string;
  count: number;
}

export interface DayCounts {
  days: DayCount[];
  /** Empty cells (and, in the preview, text that does not read as a date). */
  blanks: number;
  rows: number;
  /** There were more different days than fit: the tree would leave some out, so it is not offered. */
  limitHit: boolean;
  source: "table" | "preview";
}

export const DAY_LIMIT = 20_000;

/** The types DuckDB hands over as days or moments with no time zone, which fall on the same day wherever they are read. */
const NAIVE = new Set(["DATE", "TIMESTAMP", "TIMESTAMP_S", "TIMESTAMP_MS", "TIMESTAMP_NS"]);

export async function loadDayCounts(input: {
  engine: EngineHandle;
  /** A SELECT giving the table at this point of the recipe, or null when the steps so far can't run as SQL. */
  selectSql: string | null;
  df: DataFrame;
  column: string;
  columnIsDateTime: boolean;
}): Promise<DayCounts> {
  if (input.selectSql && input.columnIsDateTime) {
    const described = await input.engine.query(`DESCRIBE ${input.selectSql}`);
    const type = String(described.rows.find((r) => String(r[0]) === input.column)?.[1] ?? "").toUpperCase();
    if (NAIVE.has(type)) {
      const ident = quoteIdent(input.column);
      const from = `FROM (${input.selectSql}) AS _t`;
      const list = await input.engine.query(`SELECT strftime(CAST(${ident} AS DATE), '%Y-%m-%d') AS d, count(*) AS c ${from} WHERE ${ident} IS NOT NULL GROUP BY 1 ORDER BY 1 LIMIT ${DAY_LIMIT + 1}`);
      const totals = await input.engine.query(`SELECT count(*) AS n, count(*) FILTER (WHERE ${ident} IS NULL) AS b ${from}`);
      const days = list.rows.filter((r) => /^\d{4}-\d{2}-\d{2}$/.test(String(r[0]))).map((r) => ({ day: String(r[0]), count: Number(r[1]) }));
      return { days: days.slice(0, DAY_LIMIT), blanks: Number(totals.rows[0]?.[1] ?? 0), rows: Number(totals.rows[0]?.[0] ?? 0), limitHit: list.rows.length > DAY_LIMIT, source: "table" };
    }
  }
  const column = input.df.columns.find((c) => c.name === input.column);
  const counts = new Map<string, number>();
  let blanks = 0;
  for (const value of column?.values ?? []) {
    const day = dayOfCell(value, input.columnIsDateTime);
    const iso = day === null ? null : isoOfDay(day);
    if (iso === null) blanks++;
    else counts.set(iso, (counts.get(iso) ?? 0) + 1);
  }
  const days = [...counts.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([day, count]) => ({ day, count }));
  return { days: days.slice(0, DAY_LIMIT), blanks, rows: input.df.rowCount, limitHit: days.length > DAY_LIMIT, source: "preview" };
}

export interface DateTreeNode {
  /** "2024", "2024-03" or "2024-03-05": also what a ticked branch is saved as. */
  key: string;
  kind: "year" | "month" | "day";
  count: number;
  children: DateTreeNode[];
}

export function buildDateTree(days: readonly DayCount[]): DateTreeNode[] {
  const years: DateTreeNode[] = [];
  for (const { day, count } of days) {
    const yearKey = day.slice(0, 4);
    const monthKey = day.slice(0, 7);
    let year = years[years.length - 1];
    if (!year || year.key !== yearKey) {
      year = { key: yearKey, kind: "year", count: 0, children: [] };
      years.push(year);
    }
    let month = year.children[year.children.length - 1];
    if (!month || month.key !== monthKey) {
      month = { key: monthKey, kind: "month", count: 0, children: [] };
      year.children.push(month);
    }
    month.children.push({ key: day, kind: "day", count, children: [] });
    month.count += count;
    year.count += count;
  }
  return years;
}

/** The days under a node. */
export function daysOf(node: DateTreeNode): string[] {
  return node.kind === "day" ? [node.key] : node.children.flatMap(daysOf);
}

/** The shortest list of years, months and days that names exactly the days ticked: a year with every one of its days ticked is the year, else a month with all of its days is
 *  the month, else the days. */
export function prefixesForTicked(tree: readonly DateTreeNode[], ticked: ReadonlySet<string>): string[] {
  const out: string[] = [];
  for (const year of tree) {
    const yearDays = daysOf(year);
    if (yearDays.every((d) => ticked.has(d))) {
      out.push(year.key);
      continue;
    }
    for (const month of year.children) {
      const monthDays = daysOf(month);
      if (monthDays.every((d) => ticked.has(d))) out.push(month.key);
      else for (const d of monthDays) if (ticked.has(d)) out.push(d);
    }
  }
  return out;
}
