// lib/assist/insights.ts
// Findings made by rules over rows, not by a language model: the insights a scan of a dataset reports (a dominant value, an outlier, a trend, two measures that move together), the drivers behind
// one value, the field that splits a measure best, the points of a series that stand out (and the periods that are missing), a forecast said in words, and a digest of how metrics moved.
// Every finding states the numbers it rests on, so it can be checked against the data.
import { correlationMatrix } from "@/lib/formula/correlation";
import { detectMetricAnomalies } from "@/lib/dataHub/quality/score";
import { forecastSheet } from "@/lib/stats/forecast";

type Row = Record<string, unknown>;

export interface InsightField {
  id: string;
  name: string;
  kind: "dimension" | "measure" | "date";
  grain?: "year" | "quarter" | "month" | "week" | "day";
}

const num = (v: unknown): number => (typeof v === "number" ? v : v === null || v === undefined || v === "" ? Number.NaN : Number(v));
const finite = (v: number): boolean => Number.isFinite(v);
const sum = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0);
const mean = (xs: readonly number[]): number => (xs.length === 0 ? 0 : sum(xs) / xs.length);
const quantile = (sorted: readonly number[], q: number): number => {
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  return sorted[lo + 1] === undefined ? sorted[lo] : sorted[lo] + (pos - lo) * (sorted[lo + 1] - sorted[lo]);
};
export const formatInsightNumber = (v: number): string => (Math.abs(v) >= 1000 ? Math.round(v).toLocaleString("en-US") : String(Math.round(v * 100) / 100));
const pct = (x: number): string => `${Math.round(x * 1000) / 10}%`;

/** The sum of a measure for each value of a dimension, in order of first appearance. */
export function sumsBy(rows: readonly Row[], dimension: string, measure: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const r of rows) {
    const v = num(r[measure]);
    if (!finite(v)) continue;
    const k = String(r[dimension] ?? "(blank)");
    out.set(k, (out.get(k) ?? 0) + v);
  }
  return out;
}

const isIdLike = (f: InsightField): boolean => /(^|[_\s-])(id|key|code|no|number)$/i.test(f.id) || /(^|[_\s-])(id|key|code)$/i.test(f.name);

// ── quick insights ─────────────────────────────────────────────────────────────────────────────

export interface Insight {
  kind: "majority" | "outlier" | "trend" | "correlation";
  /** What the finding is, with the numbers it rests on. */
  text: string;
  /** 0–1: how strong it is; the insights are in this order. */
  score: number;
  fields: string[];
}

/** Scans the rows for what stands out in a measure: a value that is most of the total, rows far outside the rest, a steady rise or fall over time, other measures it moves with. */
export function quickInsights(rows: readonly Row[], fields: readonly InsightField[], options: { measure: string; labelField?: string; limit?: number }): Insight[] {
  const measure = fields.find((f) => f.id === options.measure);
  if (!measure || rows.length === 0) return [];
  const out: Insight[] = [];
  const total = sum(rows.map((r) => num(r[measure.id])).filter(finite));
  // a value that is most of the total
  for (const d of fields.filter((f) => f.kind === "dimension" && !isIdLike(f) && !f.grain)) {
    const sums = [...sumsBy(rows, d.id, measure.id).entries()].sort((a, b) => b[1] - a[1]);
    if (sums.length < 2 || sums.length > 30 || total <= 0) continue;
    const [top, second] = sums;
    const share = top[1] / total;
    if (share >= 0.5 && top[1] >= 1.5 * second[1]) out.push({ kind: "majority", text: `"${top[0]}" leads ${measure.name} by ${d.name} with ${formatInsightNumber(top[1])} (${pct(share)} of the total).`, score: share, fields: [d.id, measure.id] });
  }
  // rows far outside the rest (Tukey's fences: three quarters of the spread beyond the quartiles, 1.5 times)
  const values = rows.map((r) => num(r[measure.id])).filter(finite).sort((a, b) => a - b);
  if (values.length >= 8) {
    const q1 = quantile(values, 0.25), q3 = quantile(values, 0.75), iqr = q3 - q1;
    const fence = q3 + 1.5 * iqr;
    const label = options.labelField ?? fields.find((f) => f.kind === "dimension" && isIdLike(f))?.id;
    const typical = quantile(values, 0.5);
    for (const r of rows) {
      const v = num(r[measure.id]);
      if (!finite(v) || v <= fence || iqr === 0) continue;
      out.push({ kind: "outlier", text: `${label ? `${label} ${String(r[label])}` : "A row"} has an unusually large ${measure.name} of ${formatInsightNumber(v)}; the typical row has ${formatInsightNumber(typical)}.`, score: Math.min(1, (v - fence) / (Math.max(...values) - fence || 1) * 0.5 + 0.5), fields: [measure.id] });
    }
  }
  // a steady rise or fall over time
  const time = fields.find((f) => f.grain === "month") ?? fields.find((f) => f.grain === "quarter") ?? fields.find((f) => f.grain === "year") ?? fields.find((f) => f.kind === "date");
  if (time) {
    const byTime = [...sumsBy(rows, time.id, measure.id).entries()].sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true }));
    if (byTime.length >= 4) {
      const ys = byTime.map((e) => e[1]);
      const xs = ys.map((_, i) => i);
      const mx = mean(xs), my = mean(ys);
      const sxy = sum(xs.map((x, i) => (x - mx) * (ys[i] - my))), sxx = sum(xs.map((x) => (x - mx) ** 2)), syy = sum(ys.map((y) => (y - my) ** 2));
      const r2 = syy === 0 ? 0 : (sxy * sxy) / (sxx * syy);
      const slope = sxy / sxx;
      if (r2 >= 0.6) out.push({ kind: "trend", text: `${measure.name} is going ${slope > 0 ? "up" : "down"} over ${time.name}: ${formatInsightNumber(Math.abs(slope))} ${slope > 0 ? "more" : "less"} each period (the line fits with R² ${Math.round(r2 * 100) / 100}).`, score: r2, fields: [time.id, measure.id] });
    }
  }
  // measures that move with it
  const others = fields.filter((f) => f.kind === "measure" && f.id !== measure.id);
  if (others.length > 0 && rows.length >= 8) {
    const ids = [measure.id, ...others.map((f) => f.id)];
    const m = correlationMatrix(rows as Row[], ids);
    others.forEach((o, i) => {
      const r = m.r[0][i + 1];
      if (r !== null && r !== undefined && Math.abs(r) >= 0.8) out.push({ kind: "correlation", text: `${measure.name} and ${o.name} ${r > 0 ? "rise and fall together" : "move in opposite directions"} (r = ${Math.round(r * 100) / 100}).`, score: Math.abs(r), fields: [measure.id, o.id] });
    });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, options.limit ?? 10);
}

// ── drivers of one value ─────────────────────────────────────────────────────────────────────────

export interface Driver {
  field: string;
  member: string;
  /** What the member adds up to within the value. */
  amount: number;
  /** The share of the value that is: amount / value. */
  shareOfValue: number;
  /** How far above (or below) what the same member adds up to in an average other value. */
  versusOthers: number;
  /** Other members that cover the same rows (the order O1005 is also the laptop and the customer C004). */
  alsoExplainedBy: { field: string; member: string }[];
}

export interface ValueExplanation {
  field: string;
  value: string;
  total: number;
  /** What an average other value adds up to. */
  baseline: number;
  direction: "above" | "below";
  drivers: Driver[];
  text: string;
}

/** Why one value (March) is high or low: the members of the other fields that add most to it compared with what they add in an average other value, strongest first. */
export function explainValue(rows: readonly Row[], fields: readonly InsightField[], options: { measure: string; field: string; value: string; limit?: number }): ValueExplanation | null {
  const measure = fields.find((f) => f.id === options.measure);
  if (!measure) return null;
  const inValue = rows.filter((r) => String(r[options.field] ?? "(blank)") === options.value);
  const others = rows.filter((r) => String(r[options.field] ?? "(blank)") !== options.value);
  if (inValue.length === 0) return null;
  const otherValues = new Set(others.map((r) => String(r[options.field] ?? "(blank)")));
  const k = Math.max(1, otherValues.size);
  const total = sum(inValue.map((r) => num(r[measure.id])).filter(finite));
  const baseline = sum(others.map((r) => num(r[measure.id])).filter(finite)) / k;
  const direction: "above" | "below" = total >= baseline ? "above" : "below";
  const candidates: { field: string; member: string; amount: number; versusOthers: number; key: string }[] = [];
  for (const d of fields.filter((f) => f.kind === "dimension" && f.id !== options.field && f.id !== measure.id)) {
    const here = new Map<string, { amount: number; ids: number[] }>();
    inValue.forEach((r, i) => {
      const v = num(r[measure.id]);
      if (!finite(v)) return;
      const m = String(r[d.id] ?? "(blank)");
      const e = here.get(m) ?? { amount: 0, ids: [] };
      e.amount += v;
      e.ids.push(i);
      here.set(m, e);
    });
    const elsewhere = sumsBy(others, d.id, measure.id);
    for (const [member, e] of here) candidates.push({ field: d.id, member, amount: e.amount, versusOthers: e.amount - (elsewhere.get(member) ?? 0) / k, key: e.ids.join(",") });
  }
  const sign = direction === "above" ? 1 : -1;
  candidates.sort((a, b) => sign * (b.versusOthers - a.versusOthers));
  // members that cover exactly the same rows are one driver; the first (the most specific field to be read) names it
  const drivers: Driver[] = [];
  const byRows = new Map<string, Driver>();
  for (const c of candidates) {
    const seen = byRows.get(c.key);
    if (seen) {
      seen.alsoExplainedBy.push({ field: c.field, member: c.member });
      continue;
    }
    const driver: Driver = { field: c.field, member: c.member, amount: c.amount, shareOfValue: total === 0 ? 0 : c.amount / total, versusOthers: c.versusOthers, alsoExplainedBy: [] };
    byRows.set(c.key, driver);
    drivers.push(driver);
  }
  const top = drivers.slice(0, options.limit ?? 5);
  const first = top[0];
  const name = (id: string) => fields.find((f) => f.id === id)?.name ?? id;
  const text = first
    ? `${name(options.field)} ${options.value} has ${measure.name} of ${formatInsightNumber(total)}, ${direction} the ${formatInsightNumber(baseline)} of an average other ${name(options.field)}. The biggest driver is ${name(first.field)} ${first.member}: ${formatInsightNumber(first.amount)}, ${pct(first.shareOfValue)} of it.`
    : `${name(options.field)} ${options.value} has ${measure.name} of ${formatInsightNumber(total)}.`;
  return { field: options.field, value: options.value, total, baseline, direction, drivers: top, text };
}

// ── the field that splits a measure best ─────────────────────────────────────────────────────────

export interface SplitScore {
  field: string;
  /** Adjusted R²: the share of the variation of the measure, row by row, that the field explains, discounted for how many groups it uses. */
  explained: number;
  groups: number;
}

/** How well each field splits the measure: the variation between its groups against all the variation, adjusted for the number of groups so a field that gives every row its own group explains nothing. */
export function scoreSplits(rows: readonly Row[], measure: string, dimensions: readonly string[]): SplitScore[] {
  const ys = rows.map((r) => num(r[measure])).filter(finite);
  const n = ys.length;
  if (n < 3) return [];
  const my = mean(ys);
  const sst = sum(ys.map((y) => (y - my) ** 2));
  const out: SplitScore[] = [];
  for (const d of dimensions) {
    const groups = new Map<string, number[]>();
    for (const r of rows) {
      const y = num(r[measure]);
      if (!finite(y)) continue;
      const k = String(r[d] ?? "(blank)");
      groups.set(k, [...(groups.get(k) ?? []), y]);
    }
    const k = groups.size;
    if (k < 2 || k >= n || sst === 0) continue;
    const sse = sum([...groups.values()].map((g) => { const m = mean(g); return sum(g.map((y) => (y - m) ** 2)); }));
    const adjusted = 1 - (sse / (n - k)) / (sst / (n - 1));
    out.push({ field: d, explained: Math.round(adjusted * 1e6) / 1e6, groups: k });
  }
  return out.sort((a, b) => b.explained - a.explained);
}

export interface TreeLevel {
  field: string;
  /** The members, largest first, with what they add up to and their share of the level. */
  members: { name: string; value: number; share: number }[];
  /** The member followed to the next level. */
  followed: string;
  scores: SplitScore[];
}

/** A decomposition tree where the field of each level is the one that explains most of the measure among those left, and each level follows the largest member. */
export function decompositionTree(rows: readonly Row[], fields: readonly InsightField[], options: { measure: string; levels?: number; maxGroups?: number }): TreeLevel[] {
  const candidates = fields.filter((f) => f.kind === "dimension" && !isIdLike(f)).map((f) => f.id);
  const out: TreeLevel[] = [];
  let current = rows;
  const used = new Set<string>();
  for (let level = 0; level < (options.levels ?? 3); level++) {
    const scores = scoreSplits(current, options.measure, candidates.filter((c) => !used.has(c))).filter((s) => s.groups <= (options.maxGroups ?? 12));
    const best = scores[0];
    if (!best || best.explained <= 0) break;
    const sums = [...sumsBy(current, best.field, options.measure).entries()].sort((a, b) => b[1] - a[1]);
    const total = sum(sums.map((s) => s[1])) || 1;
    out.push({ field: best.field, members: sums.map(([name, value]) => ({ name, value, share: value / total })), followed: sums[0][0], scores });
    used.add(best.field);
    current = current.filter((r) => String(r[best.field] ?? "(blank)") === sums[0][0]);
  }
  return out;
}

// ── a series: the points that stand out, the periods that are missing ──────────────────────────

export interface SeriesPoint {
  name: string;
  value: number | null;
}

export interface SeriesAnomaly {
  kind: "spike" | "dip" | "missing";
  /** The period or label: for a missing period, the one with no data. */
  name: string;
  value: number | null;
  expected: number | null;
  text: string;
}

const monthIndex = (s: string): number | null => {
  const m = /^(\d{4})-(\d{2})$/.exec(s);
  return m ? Number(m[1]) * 12 + Number(m[2]) - 1 : null;
};
const monthName = (i: number): string => `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`;

/** The points of a line that stand out from the ones before them, and the months between its first and last that have no point at all (a gap in the line is read as a missing month, not as a fall to nothing). */
export function detectSeriesAnomalies(points: readonly SeriesPoint[], options: { threshold?: number } = {}): SeriesAnomaly[] {
  const out: SeriesAnomaly[] = [];
  const months = points.map((p) => monthIndex(p.name));
  if (months.length > 1 && months.every((m) => m !== null)) {
    const have = new Set(months as number[]);
    const lo = Math.min(...(months as number[])), hi = Math.max(...(months as number[]));
    for (let m = lo; m <= hi; m++) {
      if (!have.has(m)) out.push({ kind: "missing", name: monthName(m), value: null, expected: null, text: `${monthName(m)} has no data: every other month from ${monthName(lo)} to ${monthName(hi)} has.` });
    }
  }
  const present = points.map((p) => ({ ...p, value: p.value === null ? Number.NaN : p.value })).filter((p) => finite(p.value));
  const found = detectMetricAnomalies(present.map((p) => p.value), { threshold: options.threshold, minHistory: 3 });
  for (const a of found) {
    const p = present[a.index];
    const ratio = a.expected === 0 ? null : p.value / a.expected;
    const round1 = (x: number) => Math.round(x * 10) / 10;
    const how = ratio !== null && ratio > 0 ? (a.kind === "spike" ? ` — about ${round1(ratio)} times the usual` : ` — about ${round1(1 / ratio)} times lower than usual`) : "";
    out.push({ kind: a.kind, name: p.name, value: p.value, expected: a.expected, text: `${p.name} is a ${a.kind}: ${formatInsightNumber(p.value)} against about ${formatInsightNumber(a.expected)} expected from the points before it${how}.` });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

// ── a forecast in words ─────────────────────────────────────────────────────────────────────

const nextLabel = (last: string, step: number): string => {
  const m = monthIndex(last);
  return m === null ? `period ${step}` : monthName(m + step);
};

/** A forecast said in a few sentences: where the series is expected to be at the end, the range, the direction, whether a season was found. */
export function forecastNarrative(history: readonly SeriesPoint[], horizon: number, options: { measureName?: string; confidence?: number } = {}): string {
  const ys = history.map((p) => p.value).filter((v): v is number => v !== null && finite(v));
  const name = options.measureName ?? "The value";
  if (ys.length < 4) return `${name} has too few points (${ys.length}) to forecast.`;
  const { fit, period, points } = forecastSheet(ys, horizon, { confidence: options.confidence ?? 0.95, trend: "additive", seasonal: "additive" });
  const last = ys[ys.length - 1];
  const end = points[points.length - 1];
  const label = nextLabel(history[history.length - 1].name, horizon);
  const change = last === 0 ? null : (end.value - last) / Math.abs(last);
  const direction = change === null ? "level" : change > 0.02 ? "up" : change < -0.02 ? "down" : "flat";
  const confidence = Math.round((options.confidence ?? 0.95) * 100);
  return [
    `${name} is forecast to ${direction === "up" ? "rise" : direction === "down" ? "fall" : "stay about the same"} to ${formatInsightNumber(end.value)} by ${label}${change !== null ? ` (${change >= 0 ? "+" : ""}${Math.round(change * 1000) / 10}% on the last value, ${formatInsightNumber(last)})` : ""}.`,
    `The ${confidence}% range for ${label} is ${formatInsightNumber(end.lower)} to ${formatInsightNumber(end.upper)}.`,
    period > 1 ? `A season of ${period} periods was found and is repeated in the forecast.` : "No seasonal pattern was found.",
    `The forecast is built from ${ys.length} points; on those, its typical error is ${formatInsightNumber(fit.rmse)}.`,
  ].join(" ");
}

// ── a digest of how metrics moved ───────────────────────────────────────────────────────────────

export interface DigestMetric {
  name: string;
  current: number;
  previous: number | null;
  /** The earlier values, oldest first, to tell a spike from an ordinary move. */
  history?: readonly number[];
}

export interface DigestItem {
  name: string;
  current: number;
  previous: number | null;
  change: number | null;
  direction: "up" | "down" | "flat" | "new";
  unusual: boolean;
  line: string;
}

export interface Digest {
  subject: string;
  items: DigestItem[];
  text: string;
  /** Something moved in a way that needs a look. */
  needsAttention: boolean;
}

/** A short summary of how each metric moved since the last time, the unusual moves first. A move is unusual when it is out of line with the metric's own history. */
export function composeDigest(title: string, metrics: readonly DigestMetric[], options: { flatBelow?: number } = {}): Digest {
  const flat = options.flatBelow ?? 0.005;
  const items: DigestItem[] = metrics.map((m) => {
    const change = m.previous === null ? null : m.previous === 0 ? (m.current === 0 ? 0 : null) : (m.current - m.previous) / Math.abs(m.previous);
    const direction: DigestItem["direction"] = m.previous === null ? "new" : change === null ? "up" : Math.abs(change) < flat ? "flat" : change > 0 ? "up" : "down";
    const series = [...(m.history ?? []), m.current];
    const unusual = series.length >= 5 && detectMetricAnomalies(series, { minHistory: 3 }).some((a) => a.index === series.length - 1);
    const moved = change === null ? "" : ` (${change >= 0 ? "+" : ""}${Math.round(change * 1000) / 10}%)`;
    const line = direction === "new" ? `${m.name} is ${formatInsightNumber(m.current)} (new).` : direction === "flat" ? `${m.name} is unchanged at ${formatInsightNumber(m.current)}.` : `${m.name} is ${formatInsightNumber(m.current)}, ${direction === "up" ? "up" : "down"} from ${formatInsightNumber(m.previous ?? 0)}${moved}.${unusual ? " That is unusual against its history." : ""}`;
    return { name: m.name, current: m.current, previous: m.previous, change, direction, unusual, line };
  });
  items.sort((a, b) => Number(b.unusual) - Number(a.unusual) || Number(a.direction === "flat") - Number(b.direction === "flat") || Math.abs(b.change ?? 0) - Math.abs(a.change ?? 0));
  const attention = items.filter((i) => i.unusual);
  const subject = attention.length > 0 ? `${title}: ${attention.length} unusual move${attention.length === 1 ? "" : "s"}` : `${title}: ${items.filter((i) => i.direction !== "flat").length} metric${items.filter((i) => i.direction !== "flat").length === 1 ? "" : "s"} moved`;
  return { subject, items, text: items.map((i) => i.line).join("\n"), needsAttention: attention.length > 0 };
}
