// What a Data type change WOULD do to a column, worked out before it is applied, so the form can say "11 values can't be converted: ' ', 'n/a'"
// next to the choice instead of after it. The count comes from the real castType transform run on the rows in hand, not a second copy of its
// rules, so it can't disagree with what Apply does.

import { castType, type CastTargetType } from "./transforms/structural/castType";
import { parseBooleanLike } from "./booleanWords";
import type { Column, ColumnType } from "./types";

export interface CastAnalysis {
  /** Cells that have a value (an empty cell stays empty whatever the target). */
  withValue: number;
  /** Cells whose value can't be turned into the target type. */
  failCount: number;
  /** A few different values that can't be converted, as the person would see them. */
  examples: string[];
  /** For a change to true / false: each different value and how it will be read, most common first. */
  booleanReadings?: { value: string; count: number; reading: boolean | null }[];
}

const MAX_EXAMPLES = 4;
const MAX_READINGS = 8;

/** The plain-language name of a column type, for people who don't know what float64 means. */
export function typeLabel(type: ColumnType | CastTargetType | undefined): string {
  switch (type) {
    case "float64":
      return "Decimal number";
    case "int64":
      return "Whole number";
    case "string":
    case "text":
      return "Text";
    case "boolean":
      return "True / False";
    case "datetime":
      return "Date and time";
    case "date":
      return "Date";
    case "time":
      return "Time";
    case "duration":
      return "Duration (seconds)";
    case "currency":
      return "Currency";
    case "percentage":
      return "Percentage";
    case "binary":
      return "Binary (bytes)";
    case "datetimezone":
      return "Date and time with time zone";
    case "mediaRef":
      return "File reference";
    case "json":
      return "JSON";
    case "geometry":
      return "Geometry";
    default:
      return "Unknown";
  }
}

const present = (v: unknown): boolean => v !== null && v !== undefined && !(typeof v === "string" && v.trim() === "");

export function analyseCast(column: Column, target: CastTargetType): CastAnalysis {
  const frame = { rowCount: column.values.length, columns: [{ name: column.name, type: column.type, values: column.values }] };
  const { result } = castType.fitTransform(frame, { columns: { [column.name]: { targetType: target, onFailure: "null" } } });
  const converted = result.df.columns[0].values;
  let withValue = 0;
  let failCount = 0;
  const failing = new Set<string>();
  for (let i = 0; i < column.values.length; i++) {
    if (!present(column.values[i])) continue;
    withValue++;
    if (converted[i] === null) {
      failCount++;
      if (failing.size < MAX_EXAMPLES) failing.add(String(column.values[i]));
    }
  }
  const analysis: CastAnalysis = { withValue, failCount, examples: [...failing] };
  if (target === "boolean") {
    const counts = new Map<string, number>();
    for (const v of column.values) if (present(v)) counts.set(String(v), (counts.get(String(v)) ?? 0) + 1);
    analysis.booleanReadings = [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, MAX_READINGS)
      .map(([value, count]) => ({ value, count, reading: parseBooleanLike(value) }));
  }
  return analysis;
}
