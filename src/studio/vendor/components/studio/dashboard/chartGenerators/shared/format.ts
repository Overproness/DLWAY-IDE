// dashboard/chartGenerators/shared/format.ts
// Axis/value formatting overrides — Power BI's "Display units" + number-format
// controls. Builds a replacement `const fmt = ...` line for theme.ts's default
// fmtSnippet when a chart's MarksConfig sets a non-default unit/format.
export type DisplayUnit = "auto" | "none" | "K" | "M" | "B";
export type NumberFormatKind = "number" | "currency";

export function buildFmtSnippet(displayUnit: DisplayUnit = "auto", numberFormat: NumberFormatKind = "number"): string {
  const wrap = (expr: string) => (numberFormat === "currency" ? `"$" + (${expr})` : expr);
  const body = (() => {
    switch (displayUnit) {
      case "none":
        return `d3.format(",.0f")(v)`;
      case "K":
        return `d3.format(",.1f")(v/1e3) + "K"`;
      case "M":
        return `d3.format(",.1f")(v/1e6) + "M"`;
      case "B":
        return `d3.format(",.1f")(v/1e9) + "B"`;
      case "auto":
      default:
        return `(Math.abs(v) >= 1e9 ? d3.format(",.1f")(v/1e9) + "B" : Math.abs(v) >= 1e6 ? d3.format(",.1f")(v/1e6) + "M" : Math.abs(v) >= 1e3 ? d3.format(",.1f")(v/1e3) + "K" : d3.format(",")(v))`;
    }
  })();
  return `const fmt = (v) => ${wrap(body)};`;
}

export function isDefaultFormat(displayUnit: DisplayUnit | undefined, numberFormat: NumberFormatKind | undefined): boolean {
  return (!displayUnit || displayUnit === "auto") && (!numberFormat || numberFormat === "number");
}
