// dashboard/fieldGrouping.ts
// Grouping a field in a pivot, as Excel's Group Field does: a date by years, quarters, months, weeks, days or hours; a number into bins of a size; any field's items by hand into named groups
// (East and West together as "Americas"). A visual with a grouped field reads the field under a name of its own (the field's id and its grouping, one string) and the rows are given that column
// before anything is counted, so every chart type, the totals, a Top N and the rows a mark opens all see the groups. A mark picked in the visual becomes a filter on the field itself with the
// grouping in it, so the other visuals narrow to the rows of the group.
import { dayNumber } from "./chartGenerators/shared/dates";
import type { DashboardWidget, DateGrain, Field, FieldGrouping, ShelfRole } from "./types";

export type { DateGrain, FieldGrouping, ItemGroup } from "./types";

export const GRAINS: { id: DateGrain; label: string; example: string }[] = [
  { id: "year", label: "Years", example: "2024" },
  { id: "quarter", label: "Quarters", example: "2024 Q1" },
  { id: "month", label: "Months", example: "2024-03" },
  { id: "week", label: "Weeks", example: "2024-W10" },
  { id: "day", label: "Days", example: "2024-03-05" },
  { id: "hour", label: "Hours", example: "2024-03-05 14:00" },
  { id: "weekday", label: "Day of the week", example: "Tue" },
  { id: "month-of-year", label: "Month of the year", example: "Mar" },
  { id: "quarter-of-year", label: "Quarter of the year", example: "Q1" },
];

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const pad = (n: number, width = 2): string => String(n).padStart(width, "0");

/** The moment a cell holds, in milliseconds: a number of milliseconds or seconds, an ISO date or date and time (read as UTC, as the data holds them), or any text a date can be read from. */
function momentOf(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  if (typeof raw === "number") {
    if (!Number.isFinite(raw)) return null;
    return Math.abs(raw) >= 1e11 ? raw : Math.abs(raw) >= 1e8 ? raw * 1000 : null;
  }
  const text = String(raw).trim();
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(text);
  if (iso) return Date.UTC(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]), Number(iso[4] ?? 0), Number(iso[5] ?? 0), Number(iso[6] ?? 0));
  const day = dayNumber(text);
  return day === null ? null : day * 864e5;
}

/** The ISO week a day falls in: the week with that year's first Thursday is week 1, and a week belongs to the year its Thursday is in. */
function isoWeek(date: Date): { year: number; week: number } {
  const thursday = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  thursday.setUTCDate(thursday.getUTCDate() + 3 - ((thursday.getUTCDay() + 6) % 7));
  const firstThursday = new Date(Date.UTC(thursday.getUTCFullYear(), 0, 4));
  const week = 1 + Math.round(((thursday.getTime() - firstThursday.getTime()) / 864e5 - 3 + ((firstThursday.getUTCDay() + 6) % 7)) / 7);
  return { year: thursday.getUTCFullYear(), week };
}

/** The label of the part of a date a grain names, or null when the cell is not a date. */
export function grainLabel(raw: unknown, grain: DateGrain): string | null {
  const ms = momentOf(raw);
  if (ms === null) return null;
  const d = new Date(ms);
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth();
  switch (grain) {
    case "year": return String(year);
    case "quarter": return `${year} Q${Math.floor(month / 3) + 1}`;
    case "month": return `${year}-${pad(month + 1)}`;
    case "week": {
      const w = isoWeek(d);
      return `${w.year}-W${pad(w.week)}`;
    }
    case "day": return `${year}-${pad(month + 1)}-${pad(d.getUTCDate())}`;
    case "hour": return `${year}-${pad(month + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:00`;
    case "weekday": return WEEKDAYS[(d.getUTCDay() + 6) % 7];
    case "month-of-year": return MONTHS[month];
    case "quarter-of-year": return `Q${Math.floor(month / 3) + 1}`;
  }
}

const trimNumber = (n: number): string => String(Math.round(n * 1e9) / 1e9);

/** A number's bin: "100-199" for whole numbers counted in whole steps, "0.5 to <1" otherwise. */
export function binLabel(raw: unknown, size: number, start = 0): string | null {
  if (raw === null || raw === undefined || raw === "" || typeof raw === "boolean") return null;
  const n = typeof raw === "number" ? raw : Number(String(raw).replace(/,/g, ""));
  if (!Number.isFinite(n) || !(size > 0)) return null;
  const lo = start + Math.floor((n - start) / size + 1e-12) * size;
  const hi = lo + size;
  return Number.isInteger(lo) && Number.isInteger(hi) ? `${trimNumber(lo)}-${trimNumber(hi - 1)}` : `${trimNumber(lo)} to <${trimNumber(hi)}`;
}

export const isGrouped = (g: FieldGrouping | undefined | null): g is FieldGrouping => !!g && (!!g.grain || (g.binSize ?? 0) > 0 || (g.groups?.length ?? 0) > 0);

/** The name of the group a cell falls in. A cell that cannot be grouped the way asked (text in a date grouping) keeps its own text. */
export function groupedValue(raw: unknown, grouping: FieldGrouping): string {
  if (raw === null || raw === undefined || raw === "") return "";
  let label = String(raw);
  if (grouping.grain) label = grainLabel(raw, grouping.grain) ?? label;
  else if ((grouping.binSize ?? 0) > 0) label = binLabel(raw, grouping.binSize!, grouping.binStart ?? 0) ?? label;
  if (grouping.groups?.length) {
    const group = grouping.groups.find((g) => g.members.some((m) => String(m) === label || String(m) === String(raw)));
    if (group) return group.name;
    if (grouping.rest) return grouping.rest;
  }
  return label;
}

const SEPARATOR = "::group::";

/** The name a grouped field is read under: its own id and its grouping, so two visuals that group the same field differently never share a column. */
export const groupedFieldId = (fieldId: string, grouping: FieldGrouping): string => `${fieldId}${SEPARATOR}${JSON.stringify(grouping)}`;

export function parseGroupedFieldId(id: string): { field: string; grouping: FieldGrouping } | null {
  const at = id.indexOf(SEPARATOR);
  if (at < 0) return null;
  try {
    return { field: id.slice(0, at), grouping: JSON.parse(id.slice(at + SEPARATOR.length)) as FieldGrouping };
  } catch {
    return null;
  }
}

/** The grouping in words: "by months", "in bins of 100", "3 groups". */
export function describeGrouping(g: FieldGrouping | undefined): string {
  if (!isGrouped(g)) return "not grouped";
  const parts: string[] = [];
  if (g.grain) parts.push(`by ${GRAINS.find((x) => x.id === g.grain)?.label.toLowerCase() ?? g.grain}`);
  if ((g.binSize ?? 0) > 0) parts.push(`in bins of ${g.binSize}`);
  if (g.groups?.length) parts.push(`${g.groups.length} group${g.groups.length === 1 ? "" : "s"}`);
  return parts.join(", ");
}

const ROLES: ShelfRole[] = ["columns", "rows", "color", "size", "shape", "detail", "tooltip", "playAxis"];

export interface GroupedWidget {
  widget: DashboardWidget;
  /** The columns the rows need before they are counted: the grouped name of each, from the field it groups. */
  derived: { id: string; field: string; grouping: FieldGrouping }[];
}

/** A widget whose grouped fields are read under their grouped names. Fields without a grouping are untouched; a widget with none is returned as it is. */
export function groupedWidget(widget: DashboardWidget): GroupedWidget {
  const derived: GroupedWidget["derived"] = [];
  let any = false;
  const rewrite = (f: Field): Field => {
    if (f.type !== "dimension" || !isGrouped(f.grouping)) return f;
    any = true;
    const id = groupedFieldId(f.id, f.grouping);
    if (!derived.some((d) => d.id === id)) derived.push({ id, field: f.id, grouping: f.grouping });
    return { ...f, id, name: `${f.name} (${describeGrouping(f.grouping)})` };
  };
  const shelves = Object.fromEntries(ROLES.map((role) => [role, widget.shelves[role].map(rewrite)])) as unknown as DashboardWidget["shelves"];
  return any ? { widget: { ...widget, shelves }, derived } : { widget, derived };
}

/** The rows with the grouped columns added (the rows are copied only when there is something to add). */
export function withGroupedColumns(records: readonly Record<string, unknown>[], derived: GroupedWidget["derived"]): Record<string, unknown>[] {
  if (derived.length === 0) return records as Record<string, unknown>[];
  return records.map((row) => {
    const copy = { ...row };
    for (const d of derived) copy[d.id] = groupedValue(row[d.field], d.grouping);
    return copy;
  });
}

/** Where a group goes in a list: the chronological order for the parts of a date, the order the groups were made in for groups made by hand, and the order of the numbers for bins. */
export function groupOrder(grouping: FieldGrouping): (name: string) => number | string {
  const names = (grouping.groups ?? []).map((g) => g.name);
  if (grouping.grain === "weekday") return (n) => WEEKDAYS.indexOf(n) >= 0 ? WEEKDAYS.indexOf(n) : 99;
  if (grouping.grain === "month-of-year") return (n) => MONTHS.indexOf(n) >= 0 ? MONTHS.indexOf(n) : 99;
  if (names.length > 0 && !grouping.grain && !(grouping.binSize ?? 0)) return (n) => (names.indexOf(n) >= 0 ? names.indexOf(n) : 1000);
  if ((grouping.binSize ?? 0) > 0) return (n) => {
    const first = /^-?\d+(?:\.\d+)?/.exec(n);
    return first ? Number(first[0]) : Number.MAX_SAFE_INTEGER;
  };
  return (n) => n;
}

/** The categories of a visual in the order their grouping gives (groups and unlisted items keep the order the rows brought them in when the order is a tie). */
export function orderGrouped<T extends { name: string }>(rows: readonly T[], grouping: FieldGrouping): T[] {
  const key = groupOrder(grouping);
  return rows
    .map((row, index) => ({ row, index, k: key(String(row.name)) }))
    .sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : a.index - b.index))
    .map((x) => x.row);
}
