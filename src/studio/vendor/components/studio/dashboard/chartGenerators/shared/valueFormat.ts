// dashboard/chartGenerators/shared/valueFormat.ts
// One number format for every visual: the same description the data grids use (lib/ml/preprocessing/columnFormat.ts), turned into the small
// self-contained `fmt` function the generated chart code runs in its sandboxed frame. Every chart type builds its labels, axes, tooltips and
// totals through a `fmt` defined by the shared snippet in theme.ts; applyValueFormat swaps that definition for this one, so no chart type needs
// its own formatting code and the card, the table and the 38 charts all honour the same setting.
import { resolveFormatSpec, type ColumnFormatSpec } from "@/lib/ml/preprocessing/columnFormat";
import { fmtSnippet } from "./theme";
import { buildFmtSnippet, isDefaultFormat, type DisplayUnit, type NumberFormatKind } from "./format";

/** The kinds of format that make sense for a chart's numbers. */
export const VALUE_FORMAT_KINDS = ["number", "currency", "percentage", "scientific"] as const;

/** The format an older chart carried as separate Units and Currency choices, as one spec. Null when it was the default. */
export function legacyValueFormat(displayUnit?: DisplayUnit, numberFormat?: NumberFormatKind): ColumnFormatSpec | null {
  if (isDefaultFormat(displayUnit, numberFormat)) return null;
  return { kind: numberFormat === "currency" ? "currency" : "number", units: displayUnit ?? "auto", ...(numberFormat === "currency" ? { currencySymbol: "$" } : {}) };
}

/** Whether a spec changes anything about how numbers are drawn. */
export function isValueFormatActive(spec: ColumnFormatSpec | null | undefined): spec is ColumnFormatSpec {
  return !!spec && (VALUE_FORMAT_KINDS as readonly string[]).includes(spec.kind);
}

/** Settles what a spec leaves open from the numbers a chart is drawing: a percentage's "stored as 0.42 or as 42". */
export function resolveValueFormat(spec: ColumnFormatSpec, data: readonly Record<string, unknown>[], measureKeys: readonly string[]): ColumnFormatSpec {
  if (spec.kind !== "percentage") return spec;
  const values: unknown[] = [];
  for (const row of data) for (const key of measureKeys) values.push(row[key]);
  return resolveFormatSpec(spec, values);
}

/** `const fmt = ...;` for the chart's frame: self-contained, no d3, same rules as formatCellValue for number, currency, percentage and scientific.
 *  When no number of decimals is given it chooses one that suits a chart: whole numbers stay whole, scaled numbers (1.2K) get one decimal. */
export function buildValueFormatSnippet(spec: ColumnFormatSpec): string {
  return `const fmt = (function () {
  var S = ${JSON.stringify(spec)};
  function group(int) { var out = ""; for (var i = 0; i < int.length; i++) { if (i > 0 && (int.length - i) % 3 === 0) out += ","; out += int.charAt(i); } return out; }
  function digits(n, d, thousands) {
    var fixed = Math.abs(n).toFixed(d), parts = fixed.split(".");
    var text = (thousands ? group(parts[0]) : parts[0]) + (parts[1] ? "." + parts[1] : "");
    // a locale writes the separators the way the viewer's own browser does
    if (S.locale) { try { text = new Intl.NumberFormat(S.locale === "auto" ? undefined : S.locale, { minimumFractionDigits: d, maximumFractionDigits: d, useGrouping: thousands }).format(Math.abs(n)); } catch (e) { /* keep the plain form */ } }
    return { neg: n < 0 && /[1-9]/.test(fixed), text: text };
  }
  function scale(n, u) {
    var pick = u === "auto" ? (Math.abs(n) >= 1e9 ? "B" : Math.abs(n) >= 1e6 ? "M" : Math.abs(n) >= 1e3 ? "K" : "none") : (u || "none");
    if (pick === "K") return { value: n / 1e3, suffix: "K" };
    if (pick === "M") return { value: n / 1e6, suffix: "M" };
    if (pick === "B") return { value: n / 1e9, suffix: "B" };
    return { value: n, suffix: "" };
  }
  function sign(neg, body) { return !neg ? body : S.negativeStyle === "parentheses" ? "(" + body + ")" : "-" + body; }
  function affix(body) { return (S.prefix || "") + body + (S.suffix || ""); }
  function places(fallback) { return S.decimalPlaces === undefined || S.decimalPlaces === null ? fallback : S.decimalPlaces; }
  var thousands = S.thousandsSeparator !== false;
  return function (v) {
    if (v == null || v === "") return "";
    var n = +v;
    if (typeof v === "boolean" || isNaN(n)) return String(v);
    if (S.kind === "currency") {
      var c = scale(n, S.units), cd = digits(c.value, places(c.suffix ? 1 : 2), thousands), symbol = S.currencySymbol === undefined ? "$" : S.currencySymbol;
      return sign(cd.neg, affix(S.currencyPosition === "after" ? cd.text + c.suffix + " " + symbol : symbol + cd.text + c.suffix));
    }
    if (S.kind === "percentage") {
      var stored = S.percentageStored === "percent" || (S.percentageStored !== "fraction" && !!S.percentageAlreadyScaled);
      var pd = digits(stored ? n : n * 100, places(1), thousands);
      return sign(pd.neg, affix(pd.text + "%"));
    }
    if (S.kind === "scientific") {
      var parts = n.toExponential(places(2)).split("e"), exponent = parts[1];
      return affix(parts[0] + "E" + (exponent.charAt(0) === "-" ? "-" : "+") + exponent.replace(/^[+-]/, "").padStart(2, "0"));
    }
    var s = scale(n, S.units), nd = digits(s.value, places(s.suffix ? 1 : n % 1 === 0 ? 0 : 2), thousands);
    return sign(nd.neg, affix(nd.text + s.suffix));
  };
})();`;
}

/** Puts a format into generated chart code by replacing the shared `fmt` definition. The code is left alone when no format is active or when the
 *  chart does not use the shared definition. */
export function applyValueFormat(code: string, spec: ColumnFormatSpec | null | undefined, legacy?: { displayUnit?: DisplayUnit; numberFormat?: NumberFormatKind }): string {
  if (!isValueFormatActive(spec)) return code;
  const replacement = buildValueFormatSnippet(spec);
  const candidates = [fmtSnippet, buildFmtSnippet(legacy?.displayUnit, legacy?.numberFormat)];
  for (const candidate of candidates) {
    const at = code.indexOf(candidate);
    if (at !== -1) return code.slice(0, at) + replacement + code.slice(at + candidate.length);
  }
  return code;
}
