// Chart types drawn on the shared cartesian frame (axes, grid, reference lines): lollipop, dumbbell and the stock charts (candlestick, OHLC).
import { cartesianFrameSnippet, legendSnippet } from "../shared/cartesian";
import { applySortOrder } from "../shared/dataOps";
import { TEXT_DIM, GRID_DASH } from "../shared/theme";
import type { ChartDataRow, VisualChartConfig } from "../types";
import { exportSnippet, frameOptions, interactionSnippet, needs, numbers } from "./common";

export const UP_COLOR = "#10b981";
export const DOWN_COLOR = "#ef4444";

// ── lollipop ────────────────────────────────────────────────────────────────────

export function buildLollipopCode(data: ChartDataRow[], cfg: VisualChartConfig): string {
  const keys = cfg.measureKeys.slice(0, 4);
  if (keys.length === 0) return needs("A lollipop chart needs a category on Columns and a measure.");
  data = applySortOrder(data, keys[0], cfg.sortOrder, cfg.customSortValues);
  const values = numbers(data, keys);
  const lo = Math.min(0, ...values), hi = Math.max(0, ...values) || 1;
  const pad = (hi - lo) * 0.12 || 1;
  const op = (cfg.opacity ?? 90) / 100;
  const frame = cartesianFrameSnippet(data, keys, cfg.palette, frameOptions(cfg, { orientation: "vertical", catScaleType: "band", bandPadding: 0.3, valueDomain: [lo, hi + pad] }));
  return `
${frame}
${interactionSnippet(cfg)}
const sub = d3.scaleBand().domain(keys).range([0, catScale.bandwidth()]).padding(0.1);
const zeroY = valScale(0);
const items = data.flatMap(d => keys.map((k, i) => ({ name: d.name, key: k, i, v: +d[k] || 0, x: catScale(d.name) + sub(k) + sub.bandwidth() / 2 })));
const headR = Math.max(3.5, Math.min(9, sub.bandwidth() / 3));
seriesG.selectAll(".lollipop-stem").data(items).join("line").attr("class", "lollipop-stem")
  .attr("x1", d => d.x).attr("x2", d => d.x).attr("y1", zeroY).attr("y2", d => valScale(d.v))
  .attr("stroke", d => COLORS[d.i % COLORS.length]).attr("stroke-width", 2).attr("opacity", ${op});
const heads = seriesG.selectAll(".lollipop-head").data(items).join("circle").attr("class", "lollipop-head interactive-mark")
  .attr("cx", d => d.x).attr("cy", d => valScale(d.v)).attr("r", headR)
  .attr("fill", d => COLORS[d.i % COLORS.length]).attr("opacity", ${op});
hover(heads, d => tipHtml(d.name, [[d.key, fmt(d.v)]]));
select(heads, d => d.name);
${cfg.showLabels ? `seriesG.selectAll(".lollipop-label").data(items).join("text").attr("class", "lollipop-label")
  .attr("x", d => d.x).attr("y", d => valScale(d.v) + (d.v >= 0 ? -headR - 4 : headR + 11)).attr("text-anchor", "middle")
  .style("font-size", (fontSize - 1) + "px").style("fill", "${TEXT_DIM}").text(d => fmt(d.v));` : ""}
${legendSnippet("keys", keys.length > 1 && (cfg.showLegend ?? true))}
${exportSnippet("lollipop-chart.svg", `"name", ...keys`, "data.map(d => [d.name, ...keys.map(k => d[k])])")}
svg_.attr("role", "img").attr("aria-label", "Lollipop chart of " + keys.map(measureName).join(", ") + " across " + data.length + " categories");
`.trim();
}

// ── dumbbell ────────────────────────────────────────────────────────────────────

export function buildDumbbellCode(data: ChartDataRow[], cfg: VisualChartConfig): string {
  const keys = cfg.measureKeys.slice(0, 2);
  if (keys.length < 2) return needs("A dumbbell chart needs a category on Columns and two measures (the two ends).");
  data = applySortOrder(data, keys[1], cfg.sortOrder, cfg.customSortValues);
  const values = numbers(data, keys);
  const lo = Math.min(...values), hi = Math.max(...values);
  const pad = (hi - lo) * 0.1 || 1;
  const op = (cfg.opacity ?? 90) / 100;
  const frame = cartesianFrameSnippet(data, keys, cfg.palette, frameOptions(cfg, { orientation: "horizontal", catScaleType: "band", bandPadding: 0.5, valueDomain: [Math.min(0, lo - pad), hi + pad] }));
  return `
${frame}
${interactionSnippet(cfg)}
const rows = data.map(d => ({ name: d.name, a: +d[keys[0]] || 0, b: +d[keys[1]] || 0, y: catScale(d.name) + catScale.bandwidth() / 2 }));
seriesG.selectAll(".dumbbell-bar").data(rows).join("line").attr("class", "dumbbell-bar")
  .attr("x1", d => valScale(d.a)).attr("x2", d => valScale(d.b)).attr("y1", d => d.y).attr("y2", d => d.y)
  .attr("stroke", "${GRID_DASH}").attr("stroke-width", 3).attr("stroke-linecap", "round");
const r = Math.max(3.5, Math.min(8, catScale.bandwidth() / 3));
const endA = seriesG.selectAll(".dumbbell-a").data(rows).join("circle").attr("class", "dumbbell-end dumbbell-a interactive-mark")
  .attr("cx", d => valScale(d.a)).attr("cy", d => d.y).attr("r", r).attr("fill", COLORS[0]).attr("opacity", ${op});
const endB = seriesG.selectAll(".dumbbell-b").data(rows).join("circle").attr("class", "dumbbell-end dumbbell-b interactive-mark")
  .attr("cx", d => valScale(d.b)).attr("cy", d => d.y).attr("r", r).attr("fill", COLORS[1]).attr("opacity", ${op});
const tipOf = d => tipHtml(d.name, [[keys[0], fmt(d.a)], [keys[1], fmt(d.b)], ["Change", (d.b - d.a >= 0 ? "+" : "") + fmt(d.b - d.a)]]);
hover(endA, tipOf); hover(endB, tipOf);
select(endA, d => d.name); select(endB, d => d.name);
${cfg.showLabels ? `seriesG.selectAll(".dumbbell-label").data(rows).join("text").attr("class", "dumbbell-label")
  .attr("x", d => Math.max(valScale(d.a), valScale(d.b)) + r + 5).attr("y", d => d.y).attr("dy", "0.32em")
  .style("font-size", (fontSize - 1) + "px").style("fill", "${TEXT_DIM}").text(d => (d.b - d.a >= 0 ? "+" : "") + fmt(d.b - d.a));` : ""}
${legendSnippet("keys", cfg.showLegend ?? true)}
${exportSnippet("dumbbell-chart.svg", `"name", ...keys`, "data.map(d => [d.name, ...keys.map(k => d[k])])")}
svg_.attr("role", "img").attr("aria-label", "Dumbbell chart of " + measureName(keys[0]) + " against " + measureName(keys[1]) + " across " + data.length + " categories");
`.trim();
}

// ── stock: candlestick and OHLC ───────────────────────────────────────────────────

/** The four prices of each row, in the order the measures were dropped: open, high, low, close — or high, low, close when there is no open
 *  (each day then opens where the one before closed). */
export function stockPrices(data: readonly ChartDataRow[], keys: readonly string[]): { name: string; open: number; high: number; low: number; close: number }[] {
  const four = keys.length >= 4;
  let previousClose: number | null = null;
  return data.map((d) => {
    const [open, high, low, close] = four
      ? [Number(d[keys[0]]), Number(d[keys[1]]), Number(d[keys[2]]), Number(d[keys[3]])]
      : [previousClose ?? Number(d[keys[2]]), Number(d[keys[0]]), Number(d[keys[1]]), Number(d[keys[2]])];
    previousClose = close;
    const top = Math.max(high, open, close), bottom = Math.min(low, open, close);
    return { name: String(d.name), open, high: top, low: bottom, close };
  });
}

export function buildStockCode(data: ChartDataRow[], cfg: VisualChartConfig, style: "candles" | "ohlc"): string {
  const keys = cfg.measureKeys;
  if (keys.length < 3) return needs("A stock chart needs a date on Columns and Open, High, Low and Close measures (or High, Low and Close).");
  const prices = stockPrices(data, keys);
  const lows = prices.map((p) => p.low).filter(Number.isFinite), highs = prices.map((p) => p.high).filter(Number.isFinite);
  const lo = Math.min(...lows), hi = Math.max(...highs);
  const pad = (hi - lo) * 0.08 || 1;
  const labels = keys.length >= 4 ? ["Open", "High", "Low", "Close"] : ["High", "Low", "Close"];
  const frame = cartesianFrameSnippet(prices as unknown as ChartDataRow[], ["close"], cfg.palette, frameOptions(cfg, { orientation: "vertical", catScaleType: "band", bandPadding: 0.3, valueDomain: [lo - pad, hi + pad], minCategoryPx: 14 }));
  return `
${frame}
${interactionSnippet(cfg)}
const prices = data;
const bw = catScale.bandwidth();
const cx = d => catScale(d.name) + bw / 2;
const colorOf = d => d.close >= d.open ? "${UP_COLOR}" : "${DOWN_COLOR}";
seriesG.selectAll(".wick").data(prices).join("line").attr("class", "wick")
  .attr("x1", cx).attr("x2", cx).attr("y1", d => valScale(d.high)).attr("y2", d => valScale(d.low))
  .attr("stroke", colorOf).attr("stroke-width", 1.5);
${style === "candles" ? `
const candles = seriesG.selectAll(".candle").data(prices).join("rect").attr("class", "candle interactive-mark")
  .attr("data-direction", d => d.close >= d.open ? "up" : "down")
  .attr("x", d => catScale(d.name)).attr("width", bw)
  .attr("y", d => Math.min(valScale(d.open), valScale(d.close)))
  .attr("height", d => Math.max(1, Math.abs(valScale(d.open) - valScale(d.close))))
  .attr("fill", colorOf).attr("fill-opacity", d => d.close >= d.open ? 0.45 : 1).attr("stroke", colorOf);
` : `
seriesG.selectAll(".tick-open").data(prices).join("line").attr("class", "tick-open")
  .attr("x1", d => catScale(d.name)).attr("x2", cx).attr("y1", d => valScale(d.open)).attr("y2", d => valScale(d.open))
  .attr("stroke", colorOf).attr("stroke-width", 1.5);
seriesG.selectAll(".tick-close").data(prices).join("line").attr("class", "tick-close")
  .attr("x1", cx).attr("x2", d => catScale(d.name) + bw).attr("y1", d => valScale(d.close)).attr("y2", d => valScale(d.close))
  .attr("stroke", colorOf).attr("stroke-width", 1.5);
const candles = seriesG.selectAll(".ohlc-hit").data(prices).join("rect").attr("class", "ohlc-hit interactive-mark")
  .attr("data-direction", d => d.close >= d.open ? "up" : "down")
  .attr("x", d => catScale(d.name)).attr("width", bw).attr("y", d => valScale(d.high)).attr("height", d => Math.max(2, valScale(d.low) - valScale(d.high)))
  .attr("fill", "transparent");
`}
hover(candles, d => tipHtml(d.name, [["Open", fmt(d.open)], ["High", fmt(d.high)], ["Low", fmt(d.low)], ["Close", fmt(d.close)], ["Change", (d.close - d.open >= 0 ? "+" : "") + fmt(d.close - d.open)]]));
select(candles, d => d.name, true);
${exportSnippet(style === "candles" ? "candlestick-chart.svg" : "ohlc-chart.svg", `"name", "open", "high", "low", "close"`, "prices.map(d => [d.name, d.open, d.high, d.low, d.close])")}
svg_.attr("role", "img").attr("aria-label", "${style === "candles" ? "Candlestick" : "OHLC"} chart of ${labels.join(", ")} across " + prices.length + " periods");
`.trim();
}
