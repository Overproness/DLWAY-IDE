import type { Transform, DataFrame, TransformResult } from "../../types";
import { registerTransform } from "../../registry";

interface Params {
  columns?: string[];
  algorithm: "soundex" | "metaphone";
  mode: "add-column" | "cluster";
}
interface State { codeMap: Record<string, Record<string, string>>; mode: string; algorithm: string; }

/** Soundex encoding — converts string to 4-character phonetic code. */
function soundex(s: string): string {
  if (!s) return "0000";
  const upper = s.toUpperCase().replace(/[^A-Z]/g, "");
  if (!upper) return "0000";
  const first = upper[0];
  const codeMap: Record<string, string> = {
    B: "1", F: "1", P: "1", V: "1",
    C: "2", G: "2", J: "2", K: "2", Q: "2", S: "2", X: "2", Z: "2",
    D: "3", T: "3",
    L: "4",
    M: "5", N: "5",
    R: "6",
  };
  let code = first;
  let prev = codeMap[first] ?? "0";
  for (let i = 1; i < upper.length && code.length < 4; i++) {
    const c = upper[i];
    const digit = codeMap[c] ?? "0";
    if (digit !== "0" && digit !== prev) { code += digit; }
    if (c !== "H" && c !== "W") prev = digit;
  }
  return (code + "000").slice(0, 4);
}

const phoneticFingerprint: Transform<Params, State> = {
  id: "phonetic-fingerprint",
  name: "String Phonetic Fingerprinting",
  category: "cleaning",
  priority: 7,
  description: "Group strings by phonetic code (Soundex) to normalize pronunciation variations.",
  workerRequired: false,
  trainingOnly: false,
  paramsSchema: {
    properties: {
      columns: { type: "multiselect", label: "String columns", default: [], columnRole: "input", acceptedColumnTypes: ["string"] },
      algorithm: { type: "select", label: "Algorithm", enum: ["soundex", "metaphone"], default: "soundex" },
      mode: { type: "select", label: "Mode", enum: ["add-column", "cluster"], default: "add-column" },
    },
    required: ["algorithm", "mode"],
  },

  fit(df: DataFrame, params: Params): State {
    const targets = params.columns?.length
      ? df.columns.filter(c => params.columns!.includes(c.name))
      : df.columns.filter(c => c.type === "string");
    const codeMap: Record<string, Record<string, string>> = {};
    if (params.mode === "cluster") {
      for (const col of targets) {
        const freq = new Map<string, number>();
        const codeToValues = new Map<string, string[]>();
        for (const v of col.values) {
          if (v == null) continue;
          const s = String(v);
          freq.set(s, (freq.get(s) ?? 0) + 1);
          const code = soundex(s);
          if (!codeToValues.has(code)) codeToValues.set(code, []);
          codeToValues.get(code)!.push(s);
        }
        const map: Record<string, string> = {};
        for (const [, members] of codeToValues) {
          if (members.length <= 1) continue;
          // Most frequent member is canonical
          const canonical = members.reduce((a, b) => (freq.get(a) ?? 0) >= (freq.get(b) ?? 0) ? a : b);
          for (const m of members) { if (m !== canonical) map[m] = canonical; }
        }
        if (Object.keys(map).length > 0) codeMap[col.name] = map;
      }
    }
    return { codeMap, mode: params.mode, algorithm: params.algorithm };
  },

  transform(df: DataFrame, params: Params, state: State): TransformResult {
    const targets = params.columns?.length ? new Set(params.columns) : null;
    const diagnostics: string[] = [];
    let replaced = 0;
    const newColumns = [...df.columns];
    const toAdd: typeof df.columns = [];
    for (const col of df.columns) {
      if (col.type !== "string") continue;
      if (targets && !targets.has(col.name)) continue;
      if (state.mode === "add-column") {
        const codes = col.values.map(v => v == null ? null : soundex(String(v)));
        toAdd.push({ name: `${col.name}_soundex`, type: "string", values: codes });
      } else {
        const map = state.codeMap[col.name];
        if (!map) continue;
        const idx = newColumns.findIndex(c => c.name === col.name);
        const values = col.values.map(v => {
          if (v == null) return v;
          const s = String(v);
          if (map[s]) { replaced++; return map[s]; }
          return v;
        });
        newColumns[idx] = { ...col, values };
      }
    }
    if (state.mode === "add-column") diagnostics.push(`Added ${toAdd.length} Soundex column${toAdd.length !== 1 ? "s" : ""}`);
    else diagnostics.push(`Normalized ${replaced} values via phonetic clustering`);
    return { df: { ...df, columns: [...newColumns, ...toAdd] }, diagnostics };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
};

registerTransform(phoneticFingerprint);
export { phoneticFingerprint };
