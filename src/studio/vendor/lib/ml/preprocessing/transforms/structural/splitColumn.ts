import type { Transform, DataFrame, TransformResult, Column, CellValue } from "../../types";
import { registerTransform } from "../../registry";

type SplitMode = "delimiter" | "regex" | "fixedPositions" | "everyN" | "boundary";

/** Where a boundary split cuts: between a lower-case letter or digit and a capital (camelCase → camel, Case), after an acronym (HTMLParser → HTML, Parser), and/or between a digit and a letter (Pro14 → Pro, 14). */
const CASE_CUT = "(?<=[\\p{Ll}\\p{Nd}])(?=\\p{Lu})|(?<=\\p{Lu})(?=\\p{Lu}\\p{Ll})";
const DIGIT_CUT = "(?<=\\p{Nd})(?=\\p{L})|(?<=\\p{L})(?=\\p{Nd})";
export type BoundaryKind = "case" | "digit-letter" | "both";
export function boundaryPattern(kind: BoundaryKind | undefined): RegExp {
  const parts = kind === "case" ? [CASE_CUT] : kind === "digit-letter" ? [DIGIT_CUT] : [CASE_CUT, DIGIT_CUT];
  return new RegExp(parts.join("|"), "u");
}

interface Params {
  column: string;
  mode: SplitMode;
  delimiter?: string;
  /** With a delimiter: cut at every one (the default), or only at the first or the last, which gives two pieces. */
  occurrence?: "each" | "first" | "last";
  /** Cut every this many characters (mode everyN); the last piece may be shorter. */
  size?: number;
  /** The pieces go into new columns (the default), or each becomes a row of its own, the other cells repeating, in the first result column. */
  into?: "columns" | "rows";
  regex?: string;
  /** For mode boundary: cut where the case changes, where digits meet letters, or both. */
  boundary?: BoundaryKind;
  /** Cut points for fixedPositions, e.g. [3, 7] slices into [0,3), [3,7), [7,end). The form lets a person type them as "3, 7". */
  positions?: number[] | string;
  resultColumnNames: string[];
}
type State = object;

/** The cut points, from a list or from text such as "3, 7" or "3 7": whole numbers above 0, in order, each once. */
export function parsePositions(positions: number[] | string | undefined): number[] {
  const raw = Array.isArray(positions) ? positions : String(positions ?? "").split(/[\s,;]+/);
  const numbers = raw.map((p) => Number(p)).filter((n) => Number.isInteger(n) && n > 0);
  return [...new Set(numbers)].sort((a, b) => a - b);
}

/** The character count of a "every N characters" split: a whole number of at least 1. */
export function chunkSize(size: unknown): number {
  const n = Math.floor(Number(size));
  return Number.isFinite(n) && n >= 1 ? n : 0;
}

function splitValue(value: string, params: Params): string[] {
  if (params.mode === "delimiter") {
    const delimiter = params.delimiter ?? ",";
    // At the first or the last delimiter only: two pieces (one when it is not there). An empty delimiter has no first or last, so it cuts everywhere.
    if (delimiter !== "" && (params.occurrence === "first" || params.occurrence === "last")) {
      const at = params.occurrence === "first" ? value.indexOf(delimiter) : value.lastIndexOf(delimiter);
      return at < 0 ? [value] : [value.slice(0, at), value.slice(at + delimiter.length)];
    }
    return value.split(delimiter);
  }
  if (params.mode === "everyN") {
    const size = chunkSize(params.size);
    if (size === 0) return [value];
    const parts: string[] = [];
    for (let i = 0; i < value.length; i += size) parts.push(value.slice(i, i + size));
    return parts.length === 0 ? [""] : parts;
  }
  if (params.mode === "boundary") return value.split(boundaryPattern(params.boundary));
  if (params.mode === "regex") {
    try {
      const match = new RegExp(params.regex ?? "").exec(value);
      return match ? match.slice(1) : [];
    } catch {
      return [];
    }
  }
  // fixedPositions
  const cuts = [0, ...parsePositions(params.positions), value.length];
  const parts: string[] = [];
  for (let i = 0; i < cuts.length - 1; i++) parts.push(value.slice(cuts[i], cuts[i + 1]));
  return parts;
}

const splitColumn: Transform<Params, State> = {
  id: "split-column",
  name: "Split Column",
  category: "structural",
  priority: 7,
  description: "Split a column into multiple columns by delimiter, regex capture groups, or fixed character positions.",
  workerRequired: false,
  trainingOnly: false,
  paramsSchema: {
    properties: {
      column: { type: "columns", label: "Column", required: true, columnRole: "input", minColumns: 1, maxColumns: 1 },
      mode: {
        type: "select",
        label: "Split by",
        enum: ["delimiter", "everyN", "fixedPositions", "regex", "boundary"],
        options: [
          { value: "delimiter", label: "A delimiter", hint: "A comma, a space or another character between the pieces" },
          { value: "everyN", label: "Every so many characters", hint: "Pieces of 3 characters each, say" },
          { value: "regex", label: "A pattern (regex)", hint: "Each group in brackets becomes a column" },
          { value: "fixedPositions", label: "Character positions", hint: "Cut after the 3rd and 7th character" },
          { value: "boundary", label: "A change of case or of digits and letters", hint: "Pro14 becomes Pro and 14; camelCase becomes camel and Case" },
        ],
        default: "delimiter",
      },
      delimiter: { type: "string", label: "Delimiter", default: ",", visibleWhen: { field: "mode", in: ["delimiter"] }, suggestions: [{ value: ",", label: "Comma" }, { value: ";", label: "Semicolon" }, { value: " ", label: "Space" }, { value: "	", label: "Tab" }, { value: ":", label: "Colon" }, { value: "|", label: "Pipe" }, { value: "-", label: "Dash" }, { value: "/", label: "Slash" }] },
      occurrence: {
        type: "select",
        label: "Cut at",
        enum: ["each", "first", "last"],
        options: [
          { value: "each", label: "Every delimiter", hint: "As many pieces as there are delimiters, plus one" },
          { value: "first", label: "The first delimiter only", hint: "Two pieces: before it and everything after it" },
          { value: "last", label: "The last delimiter only", hint: "Two pieces: everything before it and what follows it" },
        ],
        default: "each",
        visibleWhen: { field: "mode", in: ["delimiter"] },
      },
      boundary: {
        type: "select",
        label: "Cut where",
        enum: ["both", "case", "digit-letter"],
        options: [
          { value: "both", label: "The case changes, or digits meet letters" },
          { value: "case", label: "A small letter meets a capital", hint: "camelCase → camel, Case" },
          { value: "digit-letter", label: "A digit meets a letter", hint: "Pro14 → Pro, 14" },
        ],
        default: "both",
        visibleWhen: { field: "mode", in: ["boundary"] },
      },
      size: { type: "number", label: "Characters in each piece", default: 3, visibleWhen: { field: "mode", in: ["everyN"] } },
      regex: { type: "string", label: "Regex (use capture groups)", default: "", visibleWhen: { field: "mode", in: ["regex"] } },
      positions: { type: "string", label: "Cut after these characters", description: "Type the character counts, such as 3, 7: that gives the first 3 characters, the next 4, and the rest.", visibleWhen: { field: "mode", in: ["fixedPositions"] } },
      into: {
        type: "select",
        label: "Put the pieces",
        enum: ["columns", "rows"],
        options: [
          { value: "columns", label: "In new columns", hint: "One column for each piece" },
          { value: "rows", label: "In new rows", hint: "One row for each piece, the other cells repeated; only the first name below is used" },
        ],
        default: "columns",
      },
      resultColumnNames: { type: "multiselect", label: "Result column names", default: [], allowNewColumn: true, typedNames: true, description: "Type a name for each new column, then press Enter. When the pieces go into rows, only the first name is used." },
    },
    required: ["column", "mode", "resultColumnNames"],
  },

  validateParams(params: Params): string | null {
    if (!params.column) return "Pick a column.";
    if (!params.resultColumnNames?.length) return "Name at least one result column.";
    if (params.mode === "fixedPositions" && parsePositions(params.positions).length === 0) return "Type where to cut, such as 3, 7.";
    if (params.mode === "regex" && !params.regex) return "Type the pattern to split by.";
    if (params.mode === "everyN" && chunkSize(params.size) === 0) return "Type how many characters each piece has, such as 3.";
    return null;
  },

  fit(): State {
    return {};
  },

  transform(df: DataFrame, params: Params): TransformResult {
    const source = df.columns.find((c) => c.name === params.column);
    if (!source) return { df, diagnostics: [`Column "${params.column}" not found`] };
    const names = params.resultColumnNames ?? [];
    if (params.into === "rows") {
      // Each piece is a row of its own; the other cells repeat. A cell with nothing to split (empty, or no match) stays as one row with an empty piece.
      const name = names[0];
      if (!name) return { df, diagnostics: ["Name the column the pieces go into."] };
      const from: number[] = [];
      const pieces: CellValue[] = [];
      source.values.forEach((raw, row) => {
        const parts = raw == null ? [] : splitValue(String(raw), params);
        if (parts.length === 0) {
          from.push(row);
          pieces.push(null);
        } else {
          for (const part of parts) {
            from.push(row);
            pieces.push(part);
          }
        }
      });
      const repeated = df.columns.map((c) => ({ ...c, values: from.map((row) => c.values[row]) }));
      return {
        df: { ...df, rowCount: from.length, columns: [...repeated.filter((c) => c.name !== name), { name, type: "string" as const, values: pieces }] },
        diagnostics: [`Split "${params.column}" into rows: ${df.rowCount} row(s) became ${from.length}`],
      };
    }
    const newCols: Column[] = names.map((n) => ({ name: n, type: "string", values: [] as CellValue[] }));
    for (const raw of source.values) {
      const parts = raw == null ? [] : splitValue(String(raw), params);
      names.forEach((_, i) => newCols[i].values.push(parts[i] ?? null));
    }
    return { df: { ...df, columns: [...df.columns, ...newCols] }, diagnostics: [`Split "${params.column}" into ${names.length} column(s)`] };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
};

registerTransform(splitColumn);
export { splitColumn };
