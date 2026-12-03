import type { Transform, DataFrame, TransformResult } from "../../types";
import { registerTransform } from "../../registry";

interface Params { style: "snake_case" | "camelCase" | "lowercase"; }
interface State { nameMap: Record<string, string>; }

/** The words of a name. Letters and digits of any language are kept (an accent is not a separator); everything else separates words. With `splitCase` a
 *  change of case also does: "customerID" is customer + ID, "HTTPServer" is HTTP + Server, "Total Charges" and "total_charges" are both total + charges. */
export function wordsOf(name: string, splitCase: boolean): string[] {
  const spaced = splitCase ? name.replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, "$1 $2").replace(/(\p{Lu}+)(\p{Lu}\p{Ll})/gu, "$1 $2") : name;
  return spaced.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

export function sanitizeName(name: string, style: Params["style"]): string {
  if (style === "camelCase") {
    const words = wordsOf(name, true).map((w) => w.toLowerCase());
    return words.map((w, i) => (i === 0 ? w : w.charAt(0).toUpperCase() + w.slice(1))).join("");
  }
  if (style === "lowercase") return wordsOf(name, false).map((w) => w.toLowerCase()).join("_");
  return wordsOf(name, true).map((w) => w.toLowerCase()).join("_");
}

const sanitizeColumnNames: Transform<Params, State> = {
  id: "sanitize-column-names",
  name: "Column Name Sanitization",
  category: "structural",
  priority: 9,
  description: "Convert column headers to a consistent naming convention: snake_case (customerID → customer_id), camelCase (Total Charges → totalCharges) or lowercase.",
  workerRequired: false,
  trainingOnly: false,
  paramsSchema: {
    properties: {
      style: {
        type: "select",
        label: "Naming style",
        enum: ["snake_case", "camelCase", "lowercase"],
        options: [
          { value: "snake_case", label: "Underscores", hint: "Total Charges becomes total_charges" },
          { value: "camelCase", label: "Camel case", hint: "Total Charges becomes totalCharges" },
          { value: "lowercase", label: "Lowercase", hint: "Total Charges becomes total charges" },
        ],
        default: "snake_case",
      },
    },
    required: ["style"],
  },

  fit(df: DataFrame, params: Params): State {
    const taken = new Set<string>();
    const nameMap: Record<string, string> = {};
    for (const col of df.columns) {
      const base = sanitizeName(col.name, params.style) || "col";
      // Two names that clean to the same thing get a number, and a number never lands on a name already given.
      let final = base;
      for (let n = 2; taken.has(final); n++) final = `${base}_${n}`;
      taken.add(final);
      nameMap[col.name] = final;
    }
    return { nameMap };
  },

  transform(df: DataFrame, _params: Params, state: State): TransformResult {
    const renamed = df.columns.map(c => ({ ...c, name: state.nameMap[c.name] ?? c.name }));
    const changed = Object.entries(state.nameMap).filter(([k, v]) => k !== v).length;
    return {
      df: { ...df, columns: renamed },
      diagnostics: [`Renamed ${changed} column${changed !== 1 ? "s" : ""}`],
    };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },

  describeFit(state: State) {
    const n = Object.keys(state.nameMap).length;
    return `Maps ${n} column names`;
  },
};

registerTransform(sanitizeColumnNames);
export { sanitizeColumnNames };
