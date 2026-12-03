// dashboard/titleText.ts
// A title or axis title can quote a number worked out from the data the visual shows: "Sales {=SUM([sales])} across {=DISTINCTCOUNT([region])} regions" reads
// "Sales 6,315 across 5 regions", and follows every filter, slicer and selection. {name} still quotes a parameter. This is the part that finds and fills the {=…} pieces.

/** The formulas a text quotes, in order. */
export function measureTokens(text: string | undefined): string[] {
  if (!text) return [];
  return [...text.matchAll(/\{=([^{}]+)\}/g)].map((m) => m[1].trim());
}

/** A number as a title writes it: whole numbers with thousands separators, others to at most two decimals. */
export function formatTitleNumber(value: number): string {
  if (!Number.isFinite(value)) return "";
  return Number.isInteger(value) ? value.toLocaleString("en-US") : value.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

/** The text with each {=formula} replaced by what `evaluate` gives for it (nothing when it cannot be worked out). */
export function fillMeasureTokens(text: string | undefined, evaluate: (formula: string) => number | string | null): string | undefined {
  if (!text || !text.includes("{=")) return text;
  return text.replace(/\{=([^{}]+)\}/g, (_, formula: string) => {
    const value = evaluate(formula.trim());
    return value === null || value === undefined ? "" : typeof value === "number" ? formatTitleNumber(value) : String(value);
  });
}
