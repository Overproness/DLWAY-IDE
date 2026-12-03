// dashboard/chartGenerators/shared/cellRuleSnippet.ts
// The cell rules (dashboard/cellRules.ts) as code for a table or matrix frame: the style of each cell worked out when the chart code is made, and a function that puts it on a cell — colours, bold, a
// data bar behind the number, an icon beside it.
import { evaluateCellRules, type CellRule, type CellStyle } from "../../cellRules";
import type { ChartDataRow } from "../types";

/** The style of the cells that have one, by row (its key, else its name) and column. */
export function ruleStylesFor(data: readonly ChartDataRow[], keys: readonly string[], rules: readonly CellRule[] | undefined, includeName: boolean, now: Date = new Date()): Record<string, Record<string, CellStyle>> {
  if (!rules || rules.length === 0 || data.length === 0) return {};
  const columns = [...(includeName ? [{ name: "name", values: data.map((d) => d.name) as (string | number)[] }] : []), ...keys.map((k) => ({ name: k, values: data.map((d) => d[k]) as (string | number)[] }))];
  const styles = evaluateCellRules(rules, { columns }, now);
  const out: Record<string, Record<string, CellStyle>> = {};
  data.forEach((d, r) => {
    const id = String((d as Record<string, unknown>).__key ?? d.name);
    columns.forEach((c, i) => {
      const s = styles[r][i];
      if (s.background || s.color || s.bold || s.bar || s.icon) (out[id] ??= {})[c.name] = s;
    });
  });
  return out;
}

export function cellRuleSnippet(styles: Record<string, Record<string, CellStyle>>): string {
  return `
const ruleStyles = ${JSON.stringify(styles)};
function applyRuleStyle(td, rowId, column) {
  const s = ruleStyles[rowId] && ruleStyles[rowId][column];
  if (!s) return;
  if (s.background) { td.style.background = s.background; td.setAttribute("data-rule-background", s.background); }
  if (s.color) td.style.color = s.color;
  if (s.bold) td.style.fontWeight = "700";
  if (s.bar) {
    const b = s.bar;
    const from = (b.from * 100).toFixed(1), to = (b.to * 100).toFixed(1);
    td.style.backgroundImage = b.gradient
      ? "linear-gradient(to right, transparent " + from + "%, " + b.color + "33 " + from + "%, " + b.color + " " + to + "%, transparent " + to + "%)"
      : "linear-gradient(to right, transparent " + from + "%, " + b.color + " " + from + "%, " + b.color + " " + to + "%, transparent " + to + "%)";
    td.setAttribute("data-bar", b.negative ? "negative" : "positive");
    td.setAttribute("data-bar-from", from);
    td.setAttribute("data-bar-to", to);

    if (b.hideValue) td.textContent = "";
  }
  if (s.icon) {
    const icon = document.createElement("span");
    icon.className = "rule-icon";
    icon.textContent = s.icon.glyph;
    icon.style.color = s.icon.color;
    icon.style.marginRight = s.icon.only ? "0" : "4px";
    if (s.icon.only) td.textContent = "";
    td.insertBefore(icon, td.firstChild);
  }
}`.trim();
}
