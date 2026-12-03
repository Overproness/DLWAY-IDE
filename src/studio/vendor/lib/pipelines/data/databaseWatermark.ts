// The position an incremental database read reached, and where the next one starts. The position is the highest value of a growing column (a timestamp,
// a date, an ever-rising number) among the rows read. The next read starts a little BEFORE it — the overlap window — because a row stamped
// 10:00 can land in the table after one stamped 10:05 has already been read; reading again from 09:55 catches it, and the rows read twice are
// the same rows, which the step after (Upsert rows, New rows) is there to merge. Pure, so the arithmetic is tested without a database.

export type WatermarkValue = string | number;

/** The overlap window's size is in minutes for a date or timestamp column, and in the column's own units for a number. */
export const MAX_OVERLAP = 10_000_000;

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIMESTAMP = /^(\d{4}-\d{2}-\d{2})([T ])(\d{2}:\d{2}:\d{2})(\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/;

const pad = (n: number, width = 2) => String(n).padStart(width, "0");

function formatDate(ms: number): string {
  const d = new Date(ms);
  return `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

function formatTime(ms: number, fraction: string | undefined): string {
  const d = new Date(ms);
  const base = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
  if (fraction === undefined) return base;
  // Milliseconds are all a date carries; a timestamp written with microseconds gets them back as zeros — which is earlier, never later, so nothing is skipped.
  const millis = pad(d.getUTCMilliseconds(), 3);
  const digits = fraction.length - 1;
  return `${base}.${digits > 3 ? millis.padEnd(digits, "0") : millis}`;
}

/** A watermark moved back by the overlap window, written the same way the database wrote it. Text that isn't a date or timestamp is returned unchanged. */
export function shiftWatermark(value: WatermarkValue, overlap: number): WatermarkValue {
  if (!(overlap > 0)) return value;
  if (typeof value === "number") return value - overlap;

  const dateOnly = DATE_ONLY.exec(value);
  if (dateOnly) {
    const ms = Date.parse(`${value}T00:00:00Z`);
    if (Number.isNaN(ms)) return value;
    return formatDate(ms - Math.ceil(overlap / 1440) * 86_400_000);
  }

  const stamp = TIMESTAMP.exec(value);
  if (stamp) {
    const [, date, separator, time, fraction, zone] = stamp;
    // A zone on the text is honoured when moving back; text with none is taken as it was written, with no zone arithmetic of its own.
    const ms = Date.parse(`${date}T${time}${fraction ?? ""}${zone ?? "Z"}`);
    if (Number.isNaN(ms)) return value;
    const moved = ms - overlap * 60_000;
    const written = zone && zone !== "Z" ? new Date(moved).toISOString() : `${formatDate(moved)}${separator}${formatTime(moved, fraction)}${zone ?? ""}`;
    return written;
  }
  return value;
}

/** Negative when a comes before b, positive when after: numbers by size, text (dates and timestamps are written so they sort) in order. */
export function compareWatermark(a: WatermarkValue, b: WatermarkValue): number {
  if (typeof a === "number" && typeof b === "number") return a - b;
  const x = String(a);
  const y = String(b);
  return x < y ? -1 : x > y ? 1 : 0;
}

/** The later of two watermark values of one column. */
export function laterWatermark(a: WatermarkValue | undefined, b: WatermarkValue | undefined): WatermarkValue | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return compareWatermark(b, a) > 0 ? b : a;
}

export type WatermarkReading = { ok: true; value: WatermarkValue | undefined; skipped: number } | { ok: false; message: string };

/** The highest value of `column` among the rows read. Empty values don't count (and are counted, so the step can say so). */
export function maxWatermark(records: Record<string, unknown>[], column: string): WatermarkReading {
  if (records.length === 0) return { ok: true, value: undefined, skipped: 0 };
  if (!(column in records[0])) return { ok: false, message: `The rows read have no column “${column}” to read new rows by.` };
  let best: WatermarkValue | undefined;
  let skipped = 0;
  for (const record of records) {
    const value = record[column];
    if (value === null || value === undefined || value === "") {
      skipped += 1;
      continue;
    }
    if (typeof value !== "number" && typeof value !== "string") return { ok: false, message: `The column “${column}” holds values that can't mark a position, use a date, a timestamp or a number.` };
    best = laterWatermark(best, value);
  }
  return { ok: true, value: best, skipped };
}
