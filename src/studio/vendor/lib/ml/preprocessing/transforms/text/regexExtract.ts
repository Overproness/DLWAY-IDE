import type { Transform, DataFrame, TransformResult } from "../../types";
import { registerTransform } from "../../registry";

interface Params {
  column: string;
  pattern: string;
  flags: string;
  groupIndex: number;
  newColumnName: string;
  removeOriginal: boolean;
}
interface State { pattern: string; flags: string; groupIndex: number; newColumnName: string; removeOriginal: boolean; }

/** Flags that make a search pick up where the last one stopped. A step finds the first match in each cell, so they are never wanted, and with the "g"
 *  flag a match would be a list of every match and the group number would pick among those instead of among the pattern's parentheses. */
const withoutStateful = (flags: string) => (flags || "").replace(/[gy]/g, "");

/** How many capture groups (parenthesised parts) a pattern has: the pattern is tried with an extra empty alternative so it always matches. */
export function groupCount(pattern: string, flags = ""): number {
  const m = new RegExp(`${pattern}|`, withoutStateful(flags)).exec("");
  return m ? m.length - 1 : 0;
}

const regexExtract: Transform<Params, State> = {
  id: "regex-extract",
  name: "Regex Parsing and Extraction",
  category: "text",
  priority: 9,
  description: "Extract a capture group (the part in parentheses) from the first match of a regular expression in each cell. Group 0 is the whole match. Numbers are searched as the text they show.",
  workerRequired: false,
  trainingOnly: false,
  paramsSchema: {
    properties: {
      column: { type: "columns", label: "Source column", required: true, columnRole: "input", minColumns: 1, maxColumns: 1 },
      pattern: { type: "string", label: "Regex pattern", required: true, default: "(\\w+)" },
      flags: { type: "string", label: "Flags", default: "i", description: "i ignores case, m lets ^ and $ match at each line, s lets . match a line break." },
      groupIndex: { type: "number", label: "Capture group index (0 = full match)", minimum: 0, default: 1 },
      newColumnName: { type: "string", label: "New column name", default: "extracted" },
      removeOriginal: { type: "boolean", label: "Remove source column", default: false },
    },
    required: ["column", "pattern"],
  },

  fit(_df: DataFrame, params: Params): State {
    // Validate regex at fit time
    new RegExp(params.pattern, withoutStateful(params.flags));
    return {
      pattern: params.pattern,
      flags: withoutStateful(params.flags),
      groupIndex: params.groupIndex ?? 1,
      newColumnName: (params.newColumnName || "extracted").trim() || "extracted",
      removeOriginal: params.removeOriginal ?? false,
    };
  },

  transform(df: DataFrame, params: Params, state: State): TransformResult {
    const col = df.columns.find(c => c.name === params.column);
    if (!col) return { df, diagnostics: [`Column "${params.column}" not found`] };
    const re = new RegExp(state.pattern, state.flags);
    let matched = 0;
    let present = 0;
    const values = col.values.map(v => {
      if (v === null || v === undefined || v === "") return null;
      present++;
      const m = re.exec(typeof v === "string" ? v : String(v));
      if (!m) return null;
      matched++;
      // A group that took no part in the match (an optional one) is empty, not the text "undefined".
      return m[state.groupIndex] ?? null;
    });
    const newCol = { name: state.newColumnName, type: "string" as const, values };
    const without = state.removeOriginal ? df.columns.filter(c => c.name !== params.column) : df.columns;
    // A column already called that (the source itself, say) is replaced where it stands.
    const replacing = without.some((c) => c.name === state.newColumnName);
    const columns = replacing ? without.map((c) => (c.name === state.newColumnName ? newCol : c)) : [...without, newCol];
    return {
      df: { ...df, columns },
      diagnostics: [`Found a match in ${matched} of ${present} filled cell${present === 1 ? "" : "s"}${replacing ? `; replaced the column "${state.newColumnName}"` : ""}`],
    };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },

  validateParams(params: Params): string | null {
    if (!params.pattern) return "Enter a pattern.";
    try {
      const groups = groupCount(params.pattern, params.flags);
      const wanted = params.groupIndex ?? 1;
      if (!Number.isInteger(wanted) || wanted < 0) return "The group number is a whole number, 0 or more.";
      if (wanted > groups) return groups === 0 ? `The pattern has no parentheses to take group ${wanted} from. Use group 0 for the whole match, or put parentheses around the part you want.` : `The pattern has ${groups} group${groups === 1 ? "" : "s"}, so there is no group ${wanted}.`;
      return null;
    } catch (e) {
      return `Invalid regex: ${String(e)}`;
    }
  },
};

registerTransform(regexExtract);
export { regexExtract };
