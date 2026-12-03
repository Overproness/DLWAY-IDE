// Backfill: running a pipeline once for each window of a past period, oldest first — for the days, weeks or months a pipeline
// missed, or a new pipeline that should fill in its history, or for ranges of a number such as an id. Each window is a normal
// run whose "from" and "to" parameters are that window's two ends, so the pipeline decides what a window means (typically a
// step's filter reads them).
//
// Windows are half-open — the first end is in, the last is not — so consecutive windows meet without overlapping. Dates are
// whole calendar dates counted in UTC, so the same request gives the same windows on any machine.

/** The most windows one backfill may start. */
export const MAX_BACKFILL_WINDOWS = 60;

export type WindowUnit = "day" | "week" | "month";

export interface BackfillWindow {
  /** First date of the window, YYYY-MM-DD (included). */
  from: string;
  /** Date the window ends before, YYYY-MM-DD (not included). */
  to: string;
}

export interface WindowRequest {
  /** First date to cover, YYYY-MM-DD. */
  start: string;
  /** The date to stop before, YYYY-MM-DD: the last window ends here at the latest. */
  end: string;
  /** Length of a window: this many days, weeks or months. */
  every: number;
  unit: WindowUnit;
}

export type WindowPlan = { ok: true; windows: BackfillWindow[] } | { ok: false; message: string };

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 86_400_000;

/** A calendar date as UTC milliseconds, or null when the text isn't a real date (2026-02-30 is not). */
function parseDate(text: string): number | null {
  const match = ISO_DATE.exec(text.trim());
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const ms = Date.UTC(year, month - 1, day);
  const back = new Date(ms);
  return back.getUTCFullYear() === year && back.getUTCMonth() === month - 1 && back.getUTCDate() === day ? ms : null;
}

function formatDate(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getUTCFullYear()).padStart(4, "0")}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}

/** The anchor moved forward by whole months, keeping its day of the month — or the month's last day when it has no such day
 *  (Jan 31 + 1 month = Feb 28). Counted from the anchor each time, so a short month never shifts the later ones. */
function addMonths(anchor: number, months: number): number {
  const d = new Date(anchor);
  const target = d.getUTCFullYear() * 12 + d.getUTCMonth() + months;
  const year = Math.floor(target / 12);
  const month = target - year * 12;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return Date.UTC(year, month, Math.min(d.getUTCDate(), lastDay));
}

export interface NumberWindow {
  /** First value of the window (included). */
  from: number;
  /** Value the window ends before (not included). */
  to: number;
}

export type NumberWindowPlan = { ok: true; windows: NumberWindow[] } | { ok: false; message: string };

/** The windows of a number range — ids 0 to 1,000 in windows of 250 — from the start, the last one cut off at the end. */
export function planNumberWindows(request: { start: number; end: number; every: number }): NumberWindowPlan {
  const { start, end, every } = request;
  if (!Number.isFinite(start)) return { ok: false, message: "The first value isn't a number." };
  if (!Number.isFinite(end)) return { ok: false, message: "The value to stop before isn't a number." };
  if (start >= end) return { ok: false, message: "The first value must be below the value to stop before." };
  if (!Number.isFinite(every) || every <= 0) return { ok: false, message: "A window must be longer than 0." };
  // Counted from the start each time, so a fraction never drifts; rounded to the digits a double can hold, so 0.1 × 3 reads 0.3.
  const at = (k: number) => Number((start + k * every).toPrecision(12));
  const windows: NumberWindow[] = [];
  for (let k = 0; at(k) < end; k++) {
    if (windows.length >= MAX_BACKFILL_WINDOWS) return { ok: false, message: `That range is more than ${MAX_BACKFILL_WINDOWS} windows; a backfill can start at most ${MAX_BACKFILL_WINDOWS}. Use a longer window or a shorter range.` };
    windows.push({ from: at(k), to: Math.min(at(k + 1), end) });
  }
  return { ok: true, windows };
}

/** The windows of a period: from the start, one window of the given length after another, the last cut off at the end. */
export function planWindows(request: WindowRequest): WindowPlan {
  const start = parseDate(request.start);
  const end = parseDate(request.end);
  if (start === null) return { ok: false, message: "The start isn't a date (write it as YYYY-MM-DD)." };
  if (end === null) return { ok: false, message: "The end isn't a date (write it as YYYY-MM-DD)." };
  if (start >= end) return { ok: false, message: "The start must be before the end." };
  if (!Number.isInteger(request.every) || request.every < 1 || request.every > 366) return { ok: false, message: "A window must be a whole number of days, weeks or months, from 1 to 366." };

  const boundary = (k: number): number => {
    if (request.unit === "month") return addMonths(start, k * request.every);
    return start + k * request.every * (request.unit === "week" ? 7 : 1) * DAY_MS;
  };

  const windows: BackfillWindow[] = [];
  for (let k = 0; boundary(k) < end; k++) {
    if (windows.length >= MAX_BACKFILL_WINDOWS) return { ok: false, message: `That period is more than ${MAX_BACKFILL_WINDOWS} windows; a backfill can start at most ${MAX_BACKFILL_WINDOWS}. Use a longer window or a shorter period.` };
    windows.push({ from: formatDate(boundary(k)), to: formatDate(Math.min(boundary(k + 1), end)) });
  }
  return { ok: true, windows };
}
