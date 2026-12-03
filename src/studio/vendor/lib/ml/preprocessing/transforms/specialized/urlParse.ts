import type { Transform, DataFrame, TransformResult } from "../../types";
import { registerTransform } from "../../registry";

interface Params { column: string; extract: string[]; }
interface State { extract: string[]; }

const URL_COMPONENTS = ["hostname", "pathname", "protocol", "port", "search", "hash", "origin"] as const;

function extractComponent(url: URL, key: string): string | null {
  if (key.startsWith("param:")) {
    const paramKey = key.slice(6);
    return url.searchParams.get(paramKey);
  }
  switch (key) {
    case "hostname": return url.hostname || null;
    case "pathname": return url.pathname || null;
    case "protocol": return url.protocol.replace(/:$/, "") || null;
    case "port": return url.port || null;
    case "search": return url.search || null;
    case "hash": return url.hash || null;
    case "origin": return url.origin || null;
    default: return null;
  }
}

const urlParse: Transform<Params, State> = {
  id: "url-parse",
  name: "URL Parameter Parsing",
  category: "specialized",
  priority: 6,
  description: "Extract hostname, pathname, protocol, port, search params, or specific query parameters from URL columns.",
  workerRequired: false,
  trainingOnly: false,
  paramsSchema: {
    properties: {
      column: { type: "columns", label: "URL column", required: true, columnRole: "input", acceptedColumnTypes: ["string"], minColumns: 1, maxColumns: 1 },
      extract: { type: "multiselect", label: "Components to extract (use 'param:key' for query params)", enum: [...URL_COMPONENTS, "param:id", "param:ref"], default: ["hostname", "pathname"] },
    },
    required: ["column", "extract"],
  },

  fit(_df: DataFrame, params: Params): State {
    return { extract: params.extract ?? ["hostname"] };
  },

  transform(df: DataFrame, params: Params, state: State): TransformResult {
    const col = df.columns.find(c => c.name === params.column);
    if (!col) return { df, diagnostics: [`Column "${params.column}" not found`] };

    let parseErrors = 0;
    const extractedCols: Record<string, (string | null)[]> = {};
    for (const key of state.extract) extractedCols[key] = [];

    for (const v of col.values) {
      let parsed: URL | null = null;
      if (v != null) {
        try { parsed = new URL(String(v)); }
        catch { parseErrors++; }
      }
      for (const key of state.extract) {
        extractedCols[key].push(parsed ? extractComponent(parsed, key) : null);
      }
    }

    const colKey = params.column.replace(/[^a-z0-9_]/gi, "_");
    const newCols = [...df.columns, ...state.extract.map(key => ({
      name: `${colKey}_${key.replace(":", "_")}`,
      type: "string" as const,
      values: extractedCols[key],
    }))];

    return {
      df: { ...df, columns: newCols },
      diagnostics: [`url-parse: extracted [${state.extract.join(", ")}]; ${parseErrors} parse errors`],
    };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
};

registerTransform(urlParse);
export { urlParse };
