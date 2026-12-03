import type { Transform, DataFrame, TransformResult } from "../../types";
import { registerTransform } from "../../registry";

interface Params { column: string; direction: "to-int" | "to-string"; newColumnName?: string; }
interface State { direction: string; newColumnName: string | null; }

function ipToInt(ip: string): number | null {
  const parts = ip.trim().split(".");
  if (parts.length !== 4) return null;
  const nums = parts.map(Number);
  if (nums.some(n => isNaN(n) || n < 0 || n > 255)) return null;
  return ((nums[0] << 24) | (nums[1] << 16) | (nums[2] << 8) | nums[3]) >>> 0;
}

function intToIp(n: number): string {
  return `${(n >>> 24) & 255}.${(n >>> 16) & 255}.${(n >>> 8) & 255}.${n & 255}`;
}

const ipConvert: Transform<Params, State> = {
  id: "ip-convert",
  name: "IP Address Conversion",
  category: "specialized",
  priority: 6,
  description: "Convert IPv4 addresses between dotted-decimal strings and unsigned 32-bit integers.",
  workerRequired: false,
  trainingOnly: false,
  paramsSchema: {
    properties: {
      column: { type: "columns", label: "IP address column", required: true, columnRole: "input", acceptedColumnTypes: ["string"], minColumns: 1, maxColumns: 1 },
      direction: { type: "select", label: "Conversion direction", enum: ["to-int", "to-string"], default: "to-int" },
      newColumnName: { type: "string", label: "Output column name (empty = overwrite)" },
    },
    required: ["column", "direction"],
  },

  fit(_df: DataFrame, params: Params): State {
    return { direction: params.direction ?? "to-int", newColumnName: params.newColumnName ?? null };
  },

  transform(df: DataFrame, params: Params, state: State): TransformResult {
    const col = df.columns.find(c => c.name === params.column);
    if (!col) return { df, diagnostics: [`Column "${params.column}" not found`] };

    let nullCount = 0;
    const values = col.values.map(v => {
      if (v == null) return null;
      if (state.direction === "to-int") {
        const n = ipToInt(String(v));
        if (n === null) { nullCount++; return null; }
        return n;
      } else {
        const n = typeof v === "number" ? v : parseInt(String(v), 10);
        if (isNaN(n)) { nullCount++; return null; }
        return intToIp(n >>> 0);
      }
    });

    const outName = state.newColumnName ?? params.column;
    const outType = state.direction === "to-int" ? "float64" as const : "string" as const;
    const newCols = state.newColumnName
      ? [...df.columns, { name: outName, type: outType, values }]
      : df.columns.map(c => c.name === params.column ? { ...c, type: outType, values } : c);

    return {
      df: { ...df, columns: newCols },
      diagnostics: [`ip-convert (${state.direction}): ${nullCount} parse failures → null`],
    };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
};

registerTransform(ipConvert);
export { ipConvert };
