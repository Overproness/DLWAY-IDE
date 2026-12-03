// dashboard/chartGenerators/shared/conditionalFormat.ts
// Cell background rules for table/matrix/highlight-table — Power BI's
// "Conditional formatting" on a Values-well field. Every rule leaves
// missing/blank cells unformatted (Lab 10's "missing data should not be
// formatted"). Emits a `colorForCell(key, value)` JS function the caller
// applies to each `<td>`'s background.
// Literal (not the CSS-var-backed PANEL_BG from theme.ts) — this feeds
// d3.interpolateRgbBasis, which parses literal CSS color syntax and can't
// resolve var() references. Only used as the gradient's near-threshold
// starting stop, so it doesn't need to track the app theme precisely.
const GRADIENT_START = "#1e293b";

export type ConditionalFormatRule = "none" | "sign" | "gradient" | "threshold" | "threshold-gradient" | "percentile";

/** "fixed" uses the manually-entered `thresholds` value(s); any other basis
 *  computes the cutoff from that COLUMN's own values at render time (Excel's
 *  "above/below average" generalized to sum/min/max/median) — useful when
 *  columns are on different scales (e.g. a matrix pivoted by Year) since a
 *  single fixed number wouldn't mean the same thing in every column. */
export type ThresholdBasis = "fixed" | "avg" | "sum" | "min" | "max" | "median";

const D3_AGG_FN: Record<Exclude<ThresholdBasis, "fixed">, string> = {
  avg: "d3.mean",
  sum: "d3.sum",
  min: "d3.min",
  max: "d3.max",
  median: "d3.median",
};

/** Which cells an aggregate basis (or the gradient's "hi" reference) is
 *  computed over:
 *  - "table" — every cell in the Values field, table-wide (e.g. "above the
 *    average Life Expectancy across the whole table") — the usual meaning
 *    of "highlight by the average of the field I dropped in Values".
 *  - "column" — just that column's own values across every row (Excel's
 *    "above column average").
 *  - "row" — just that row's own values across every column (e.g. "above
 *    this row's own average" on a matrix pivoted by Year, comparing a
 *    continent's 2007 value to its own average across all years rather
 *    than every continent's 2007 value). */
export type ThresholdScope = "table" | "column" | "row";

/** What happens to a cell that is exactly on the cutoff of the "threshold" rule: "at-least" (the default) colours it with the cells above, "above" only colours cells strictly over the cutoff. */
export type ThresholdCompare = "at-least" | "above";

export interface ConditionalFormatConfig {
  rule: ConditionalFormatRule;
  /** "threshold" only: whether a cell equal to the cutoff counts as over it. Default "at-least" (>=). */
  thresholdCompare?: ThresholdCompare;
  /** "threshold"/"threshold-gradient": ascending cutoffs, used when
   *  thresholdBasis is "fixed" (or unset). "threshold" buckets N cutoffs
   *  into N+1 flat colors; "threshold-gradient" uses only the first cutoff
   *  as the gradient's starting point. */
  thresholds?: number[];
  /** When set to an aggregate (not "fixed"/unset), the cutoff is computed
   *  from the column's or row's own values (see thresholdScope) instead of
   *  `thresholds`. */
  thresholdBasis?: ThresholdBasis;
  /** Which cells thresholdBasis aggregates over, and (for threshold-gradient)
   *  which cells the gradient's max reference is drawn from. Default "table"
   *  — the whole Values field, not scoped to an individual row/column. */
  thresholdScope?: ThresholdScope;
  /** Bucket/gradient-stop colors — meaning depends on rule (see each branch below). */
  colors?: string[];
}

export function conditionalFormatSnippet(
  config: ConditionalFormatConfig | undefined,
  dataVar = "data",
  keysVar = "keys",
): string {
  const rule = config?.rule ?? "none";
  // The test a "threshold" cell must pass against its cutoff: at least (>=, the default) or strictly above (>).
  const over = config?.thresholdCompare === "above" ? ">" : ">=";

  if (rule === "none") {
    return `const colorForCell = (k, v) => "";`;
  }

  if (rule === "sign") {
    const [neg, pos] = config?.colors ?? ["#b91c1c", "#15803d"];
    return `
const colorForCell = (k, v) => {
  if (v === null || v === undefined || v === "") return "";
  const n = +v;
  if (isNaN(n) || n === 0) return "";
  return n > 0 ? "${pos}" : "${neg}";
};`.trim();
  }

  if (rule === "gradient") {
    // Explicit low->high stops (default red->white->green), NOT the chart's categorical/
    // sequential palette — those aren't guaranteed to run low-to-high in a meaningful order,
    // so falling back to COLORS here silently broke the "lowest=red, highest=green" ask.
    const colorsExpr =
      config?.colors && config.colors.length >= 2 ? JSON.stringify(config.colors) : `["#b91c1c", "#f4f4f5", "#15803d"]`;
    return `
const __cfExtent = {};
${keysVar}.forEach(k => { __cfExtent[k] = d3.extent(${dataVar}, d => +d[k] || 0); });
const __cfGradient = d3.interpolateRgbBasis(${colorsExpr});
const colorForCell = (k, v) => {
  if (v === null || v === undefined || v === "") return "";
  const [lo, hi] = __cfExtent[k] || [0, 1];
  const t = hi > lo ? ((+v || 0) - lo) / (hi - lo) : 0.5;
  return __cfGradient(t);
};`.trim();
  }

  if (rule === "threshold") {
    const basis = config?.thresholdBasis ?? "fixed";
    const scope = config?.thresholdScope ?? "table";
    const colors = config?.colors ?? ["#b91c1c", "#d97706", "#15803d"];
    if (basis === "fixed") {
      const thresholds = config?.thresholds ?? [0];
      return `
const __cfThresholds = ${JSON.stringify(thresholds)};
const __cfColors = ${JSON.stringify(colors)};
const colorForCell = (k, v) => {
  if (v === null || v === undefined || v === "") return "";
  const n = +v;
  if (isNaN(n)) return "";
  let bucket = 0;
  for (let i = 0; i < __cfThresholds.length; i++) { if (n ${over} __cfThresholds[i]) bucket = i + 1; }
  return __cfColors[Math.min(bucket, __cfColors.length - 1)];
};`.trim();
    }
    if (scope === "table") {
      // Whole-field aggregate — one cutoff (the average/sum/min/max/median
      // of every cell in the Values field) applied uniformly across the
      // entire table, e.g. "above the average Life Expectancy overall".
      return `
const __cfAllVals = ${dataVar}.flatMap(d => ${keysVar}.map(k => +d[k] || 0));
const __cfThreshold = ${D3_AGG_FN[basis]}(__cfAllVals) || 0;
const __cfColors = ${JSON.stringify(colors)};
const colorForCell = (k, v) => {
  if (v === null || v === undefined || v === "") return "";
  const n = +v;
  if (isNaN(n)) return "";
  return n ${over} __cfThreshold ? __cfColors[Math.min(1, __cfColors.length - 1)] : __cfColors[0];
};`.trim();
    }
    if (scope === "row") {
      // Row-aggregate basis — each row's own cutoff (its average/sum/min/
      // max/median across every column) splits that row into two buckets.
      return `
const __cfColors = ${JSON.stringify(colors)};
const colorForCell = (k, v, row) => {
  if (v === null || v === undefined || v === "" || !row) return "";
  const n = +v;
  if (isNaN(n)) return "";
  const __cfThreshold = ${D3_AGG_FN[basis]}(${keysVar}.map(kk => +row[kk] || 0)) || 0;
  return n ${over} __cfThreshold ? __cfColors[Math.min(1, __cfColors.length - 1)] : __cfColors[0];
};`.trim();
    }
    // Column-aggregate basis — each column's own cutoff (its average/sum/
    // min/max/median) splits that column into two buckets: below and
    // at-or-above. colors[0] = below, colors[1] (or last) = at-or-above.
    return `
const __cfThresholds = {};
${keysVar}.forEach(k => { __cfThresholds[k] = ${D3_AGG_FN[basis]}(${dataVar}, d => +d[k] || 0) || 0; });
const __cfColors = ${JSON.stringify(colors)};
const colorForCell = (k, v) => {
  if (v === null || v === undefined || v === "") return "";
  const n = +v;
  if (isNaN(n)) return "";
  return n ${over} __cfThresholds[k] ? __cfColors[Math.min(1, __cfColors.length - 1)] : __cfColors[0];
};`.trim();
  }

  if (rule === "threshold-gradient") {
    const basis = config?.thresholdBasis ?? "fixed";
    const scope = config?.thresholdScope ?? "table";
    const colorsExpr =
      config?.colors && config.colors.length >= 2 ? JSON.stringify(config.colors) : `["${GRADIENT_START}", COLORS[0]]`;
    if (scope === "table") {
      // One cutoff and one gradient max, both drawn from every cell in the
      // Values field — e.g. "above the average Life Expectancy overall,
      // shaded darker the further above average a cell is".
      const thresholdExpr =
        basis === "fixed" ? String(config?.thresholds?.[0] ?? 0) : `${D3_AGG_FN[basis]}(__cfAllVals) || 0`;
      return `
const __cfAllVals = ${dataVar}.flatMap(d => ${keysVar}.map(k => +d[k] || 0));
const __cfThreshold = ${thresholdExpr};
const __cfHi = Math.max(...__cfAllVals);
const __cfGradient = d3.interpolateRgbBasis(${colorsExpr});
const colorForCell = (k, v) => {
  if (v === null || v === undefined || v === "") return "";
  const n = +v;
  if (isNaN(n) || n <= __cfThreshold) return "";
  const t = __cfHi > __cfThreshold ? (n - __cfThreshold) / (__cfHi - __cfThreshold) : 1;
  return __cfGradient(Math.max(0, Math.min(1, t)));
};`.trim();
    }
    if (scope === "row") {
      // Both the cutoff and the gradient's "hi" reference come from this
      // row's own values (across every column) instead of the column's.
      const thresholdExpr =
        basis === "fixed" ? String(config?.thresholds?.[0] ?? 0) : `${D3_AGG_FN[basis]}(__cfRowVals) || 0`;
      return `
const __cfGradient = d3.interpolateRgbBasis(${colorsExpr});
const colorForCell = (k, v, row) => {
  if (v === null || v === undefined || v === "" || !row) return "";
  const n = +v;
  const __cfRowVals = ${keysVar}.map(kk => +row[kk] || 0);
  const __cfThreshold = ${thresholdExpr};
  if (isNaN(n) || n <= __cfThreshold) return "";
  const hi = Math.max(...__cfRowVals);
  const t = hi > __cfThreshold ? (n - __cfThreshold) / (hi - __cfThreshold) : 1;
  return __cfGradient(Math.max(0, Math.min(1, t)));
};`.trim();
    }
    // Column scope (default) — always resolved per-key so both bases share
    // one code path; "fixed" just assigns the same manually-entered number
    // to every column.
    const thresholdSetup =
      basis === "fixed"
        ? `const __cfThresholds = {}; ${keysVar}.forEach(k => { __cfThresholds[k] = ${config?.thresholds?.[0] ?? 0}; });`
        : `const __cfThresholds = {}; ${keysVar}.forEach(k => { __cfThresholds[k] = ${D3_AGG_FN[basis]}(${dataVar}, d => +d[k] || 0) || 0; });`;
    return `
${thresholdSetup}
const __cfExtent = {};
${keysVar}.forEach(k => { __cfExtent[k] = d3.extent(${dataVar}, d => +d[k] || 0); });
const __cfGradient = d3.interpolateRgbBasis(${colorsExpr});
const colorForCell = (k, v) => {
  if (v === null || v === undefined || v === "") return "";
  const n = +v;
  const __cfThreshold = __cfThresholds[k] ?? 0;
  if (isNaN(n) || n <= __cfThreshold) return "";
  const hi = (__cfExtent[k] || [0, 1])[1];
  const t = hi > __cfThreshold ? (n - __cfThreshold) / (hi - __cfThreshold) : 1;
  return __cfGradient(Math.max(0, Math.min(1, t)));
};`.trim();
  }

  // percentile — 25th/75th split into low/mid/high buckets
  const colors = config?.colors ?? ["#b91c1c", "#d97706", "#15803d"];
  return `
const __cfAllVals = ${keysVar}.flatMap(k => ${dataVar}.map(d => +d[k]).filter(v => !isNaN(v))).sort((a,b)=>a-b);
const __cfPct = (p) => {
  if (__cfAllVals.length === 0) return 0;
  const idx = (__cfAllVals.length - 1) * p;
  const lo = Math.floor(idx), hi = Math.ceil(idx);
  return lo === hi ? __cfAllVals[lo] : __cfAllVals[lo] + (__cfAllVals[hi] - __cfAllVals[lo]) * (idx - lo);
};
const __cfP25 = __cfPct(0.25), __cfP75 = __cfPct(0.75);
const __cfColors = ${JSON.stringify(colors)};
const colorForCell = (k, v) => {
  if (v === null || v === undefined || v === "") return "";
  const n = +v;
  if (isNaN(n)) return "";
  if (n < __cfP25) return __cfColors[0];
  if (n > __cfP75) return __cfColors[2];
  return __cfColors[1];
};`.trim();
}
