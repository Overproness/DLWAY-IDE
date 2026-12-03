import type { Transform, DataFrame, TransformResult } from "../../types";
import { registerTransform } from "../../registry";
import { resolveFormatSpec, type ColumnFormatKind, type ColumnFormatSpec, type PercentageStored } from "../../columnFormat";

interface Params {
  column: string;
  formatKind: ColumnFormatKind;
  currencySymbol: string;
  currencyPosition?: "before" | "after";
  decimalPlaces: number;
  thousandsSeparator: boolean;
  negativeStyle?: "minus" | "parentheses";
  percentageStored?: PercentageStored;
  /** Older recipes only: true meant "the column already holds 42 for 42%". */
  percentageAlreadyScaled?: boolean;
  units?: "none" | "auto" | "K" | "M" | "B";
  prefix?: string;
  suffix?: string;
  dateFormat: string;
  timeFormat: string;
  trueLabel?: string;
  falseLabel?: string;
  /** Text and true/false columns: show the cell as a link, a picture or a check box instead of its text. */
  displayAs?: "text" | "link" | "image" | "checkbox";
  linkLabel?: string;
  imageHeight?: number;
}
type State = object;

/** The format a Format step describes, before any data-dependent choice ("auto" percentage) is made. "Plain" is no format at all. */
export function formatSpecFromParams(params: Partial<Params>): ColumnFormatSpec | null {
  const kind = params.formatKind ?? "number";
  if (kind === "text") {
    // Plain text is no format at all, unless the cell is to be shown as a link or a picture
    if (params.displayAs !== "link" && params.displayAs !== "image") return null;
    return { kind: "text", display: params.displayAs, ...(params.displayAs === "link" && params.linkLabel ? { linkLabel: params.linkLabel } : {}), ...(params.displayAs === "image" && params.imageHeight ? { imageHeight: params.imageHeight } : {}) };
  }
  // A recipe saved before "stored as" existed: an explicit "already ×100" is kept, anything else is now decided from the data, which
  // is never worse than the old fixed "fraction" (a column of 26.5 showed as 2650%).
  const percentageStored: PercentageStored = params.percentageStored ?? (params.percentageAlreadyScaled ? "percent" : "auto");
  const spec: ColumnFormatSpec = { kind };
  if (kind === "currency") {
    spec.currencySymbol = params.currencySymbol ?? "$";
    if (params.currencyPosition) spec.currencyPosition = params.currencyPosition;
  }
  if (kind === "number" || kind === "currency" || kind === "percentage" || kind === "scientific") {
    spec.decimalPlaces = params.decimalPlaces ?? (kind === "percentage" ? 1 : kind === "scientific" ? 2 : kind === "currency" ? 2 : 0);
  }
  if (kind === "number" || kind === "currency" || kind === "percentage") {
    spec.thousandsSeparator = params.thousandsSeparator ?? true;
    if (params.negativeStyle) spec.negativeStyle = params.negativeStyle;
  }
  if ((kind === "number" || kind === "currency") && params.units && params.units !== "none") spec.units = params.units;
  if (kind === "percentage") {
    spec.percentageStored = percentageStored;
    spec.percentageAlreadyScaled = percentageStored === "percent";
  }
  if (kind === "number" || kind === "currency" || kind === "percentage" || kind === "scientific") {
    if (params.prefix) spec.prefix = params.prefix;
    if (params.suffix) spec.suffix = params.suffix;
  }
  if (kind === "date" || kind === "datetime") spec.dateFormat = params.dateFormat ?? "MM/DD/YYYY";
  if (kind === "time" || kind === "datetime") spec.timeFormat = params.timeFormat ?? "HH:mm";
  if (kind === "boolean") {
    spec.booleanLabels = [params.trueLabel || "Yes", params.falseLabel || "No"];
    if (params.displayAs === "checkbox") spec.display = "checkbox";
  }
  return spec;
}

// PowerBI/Excel-style column formatting (currency, %, date, time, thousands separators, etc.) —
// display-only, does NOT rewrite the column's values. See columnFormat.ts for why: mutating
// values into formatted strings would silently break every downstream numeric transform
// (aggregate, scale, outlier detection, ...) that expects a real number. The spec is stashed in
// DataFrame.metadata.columnFormats while the recipe runs, and saved on the new dataset version when it is
// applied (lib/dataHub/transform/columnFormats.ts), so every grid and dashboard shows it.
const formatColumn: Transform<Params, State> = {
  id: "format-column",
  name: "Format Column",
  category: "structural",
  priority: 5,
  description: "Apply a display format (currency, percentage, date, time, number) to a column without changing its underlying values.",
  workerRequired: false,
  trainingOnly: false,
  paramsSchema: {
    properties: {
      column: { type: "columns", label: "Column", required: true, columnRole: "input", minColumns: 1, maxColumns: 1 },
      formatKind: {
        type: "select",
        label: "Format",
        default: "number",
        enum: ["number", "currency", "percentage", "scientific", "date", "time", "datetime", "boolean", "text"],
        options: [
          { value: "number", label: "Number", hint: "1,234.50" },
          { value: "currency", label: "Currency", hint: "$1,234.50" },
          { value: "percentage", label: "Percentage", hint: "26.5%" },
          { value: "scientific", label: "Scientific", hint: "1.23E+04" },
          { value: "date", label: "Date", hint: "Jan 5, 2024" },
          { value: "time", label: "Time", hint: "13:45" },
          { value: "datetime", label: "Date and time", hint: "Jan 5, 2024 13:45" },
          { value: "boolean", label: "True / False", hint: "Yes / No" },
          { value: "text", label: "Plain (no format)", hint: "show the value as it is" },
        ],
      },
      currencySymbol: {
        type: "string",
        label: "Currency symbol",
        default: "$",
        description: "Pick a common one or type your own.",
        suggestions: [
          { value: "$", label: "$ US dollar" },
          { value: "€", label: "€ Euro" },
          { value: "£", label: "£ British pound" },
          { value: "¥", label: "¥ Yen / yuan" },
          { value: "₹", label: "₹ Indian rupee" },
          { value: "₨", label: "₨ Pakistani rupee" },
          { value: "د.إ", label: "د.إ UAE dirham" },
          { value: "﷼", label: "﷼ Saudi riyal" },
          { value: "₩", label: "₩ Korean won" },
          { value: "₺", label: "₺ Turkish lira" },
          { value: "R$", label: "R$ Brazilian real" },
          { value: "CHF", label: "CHF Swiss franc" },
          { value: "C$", label: "C$ Canadian dollar" },
          { value: "A$", label: "A$ Australian dollar" },
        ],
        visibleWhen: { field: "formatKind", in: ["currency"] },
      },
      currencyPosition: {
        type: "select",
        label: "Symbol position",
        default: "before",
        enum: ["before", "after"],
        options: [
          { value: "before", label: "Before the number", hint: "$1,234" },
          { value: "after", label: "After the number", hint: "1,234 $" },
        ],
        visibleWhen: { field: "formatKind", in: ["currency"] },
      },
      decimalPlaces: {
        type: "number",
        label: "Decimal places",
        minimum: 0,
        maximum: 10,
        default: 2,
        visibleWhen: { field: "formatKind", in: ["number", "currency", "percentage", "scientific"] },
      },
      thousandsSeparator: {
        type: "boolean",
        label: "Thousands separator",
        default: true,
        description: "1,000 instead of 1000.",
        visibleWhen: { field: "formatKind", in: ["number", "currency", "percentage"] },
      },
      negativeStyle: {
        type: "select",
        label: "Negative numbers",
        default: "minus",
        enum: ["minus", "parentheses"],
        options: [
          { value: "minus", label: "With a minus sign", hint: "-1,234" },
          { value: "parentheses", label: "In brackets", hint: "(1,234)" },
        ],
        advanced: true,
        visibleWhen: { field: "formatKind", in: ["number", "currency", "percentage"] },
      },
      percentageStored: {
        type: "select",
        label: "The column stores 26.5% as",
        default: "auto",
        enum: ["auto", "fraction", "percent"],
        options: [
          { value: "auto", label: "Decide from the data", hint: "values up to 1 are fractions, bigger values are already percentages" },
          { value: "fraction", label: "0.265", hint: "multiplied by 100 to show" },
          { value: "percent", label: "26.5", hint: "shown as it is, with a % sign" },
        ],
        visibleWhen: { field: "formatKind", in: ["percentage"] },
      },
      units: {
        type: "select",
        label: "Show large numbers in",
        default: "none",
        enum: ["none", "auto", "K", "M", "B"],
        options: [
          { value: "none", label: "Full numbers", hint: "1,250,000" },
          { value: "auto", label: "Whatever fits the size", hint: "1.25M, 980K, 3.2B" },
          { value: "K", label: "Thousands (K)", hint: "1,250,000 shows as 1,250K" },
          { value: "M", label: "Millions (M)", hint: "1,250,000 shows as 1.25M" },
          { value: "B", label: "Billions (B)", hint: "1,250,000,000 shows as 1.25B" },
        ],
        advanced: true,
        visibleWhen: { field: "formatKind", in: ["number", "currency"] },
      },
      prefix: { type: "string", label: "Text before", default: "", advanced: true, visibleWhen: { field: "formatKind", in: ["number", "currency", "percentage", "scientific"] } },
      suffix: { type: "string", label: "Text after", default: "", description: "For example \" months\".", advanced: true, visibleWhen: { field: "formatKind", in: ["number", "currency", "percentage", "scientific"] } },
      // Free text (not a fixed enum) so any custom pattern is usable, not just the presets —
      // built from YYYY/MMMM/MMM/MM/DD/D (date) and HH/hh/mm/ss/A (time) tokens, see columnFormat.ts.
      dateFormat: {
        type: "string",
        label: "Date format",
        default: "MM/DD/YYYY",
        description: "Pick a pattern or type your own: YYYY year, MMM month name, MM month number, DD day.",
        suggestions: [
          { value: "MM/DD/YYYY", label: "01/05/2024" },
          { value: "DD/MM/YYYY", label: "05/01/2024" },
          { value: "YYYY-MM-DD", label: "2024-01-05" },
          { value: "MMM D, YYYY", label: "Jan 5, 2024" },
          { value: "D MMM YYYY", label: "5 Jan 2024" },
          { value: "MMMM D, YYYY", label: "January 5, 2024" },
        ],
        visibleWhen: { field: "formatKind", in: ["date", "datetime"] },
      },
      timeFormat: {
        type: "string",
        label: "Time format",
        default: "HH:mm",
        suggestions: [
          { value: "HH:mm", label: "13:45" },
          { value: "HH:mm:ss", label: "13:45:10" },
          { value: "hh:mm A", label: "01:45 PM" },
          { value: "hh:mm:ss A", label: "01:45:10 PM" },
        ],
        visibleWhen: { field: "formatKind", in: ["time", "datetime"] },
      },
      trueLabel: { type: "string", label: "Show true as", default: "Yes", visibleWhen: { field: "formatKind", in: ["boolean"] } },
      falseLabel: { type: "string", label: "Show false as", default: "No", visibleWhen: { field: "formatKind", in: ["boolean"] } },
      displayAs: {
        type: "select",
        label: "Show the cell as",
        default: "text",
        enum: ["text", "link", "image", "checkbox"],
        options: [
          { value: "text", label: "Its text", hint: "the value as it is" },
          { value: "link", label: "A link", hint: "the value is a web address; click to open it" },
          { value: "image", label: "A picture", hint: "the value is the address of an image" },
          { value: "checkbox", label: "A check box", hint: "for true / false values" },
        ],
        description: "Links open in a new tab; only web, mail and phone addresses are links.",
        visibleWhen: { field: "formatKind", in: ["text", "boolean"] },
      },
      linkLabel: { type: "string", label: "Words shown for the link", default: "", description: "Leave empty to show the address.", advanced: true, visibleWhen: { field: "displayAs", in: ["link"] } },
      imageHeight: { type: "number", label: "Picture height (px)", minimum: 16, maximum: 200, default: 24, advanced: true, visibleWhen: { field: "displayAs", in: ["image"] } },
    },
    required: ["column", "formatKind"],
  },

  validateParams(params: Params): string | null {
    if (!params.column) return "Pick a column.";
    return null;
  },

  fit(): State {
    return {};
  },

  transform(df: DataFrame, params: Params): TransformResult {
    const prevFormats = (df.metadata?.columnFormats as Record<string, ColumnFormatSpec> | undefined) ?? {};
    const column = df.columns.find((c) => c.name === params.column);
    if (!column) return { df, diagnostics: [`Column "${params.column}" not found`] };
    const next = { ...prevFormats };
    const described = formatSpecFromParams(params);
    if (!described) {
      delete next[params.column];
      return { df: { ...df, metadata: { ...df.metadata, columnFormats: next } }, diagnostics: [`Removed the format from "${params.column}"`] };
    }
    // Decided here, on this column's values, so the saved spec is one concrete thing and reads the same everywhere.
    const spec = resolveFormatSpec(described, column.values);
    next[params.column] = spec;
    const note = spec.kind === "percentage" && params.percentageStored !== "fraction" && params.percentageStored !== "percent" ? ` (values read as ${spec.percentageAlreadyScaled ? "percentages, like 26.5" : "fractions, like 0.265"})` : "";
    return {
      df: { ...df, metadata: { ...df.metadata, columnFormats: next } },
      diagnostics: [`Applied "${params.formatKind}" format to "${params.column}"${note} (display only, values unchanged)`],
    };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },

  describeFit() {
    return "Display-only, re-applies its format spec every run";
  },
};

registerTransform(formatColumn);
export { formatColumn };
