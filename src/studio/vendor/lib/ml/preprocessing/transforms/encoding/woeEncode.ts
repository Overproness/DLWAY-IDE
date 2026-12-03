import type { Transform, DataFrame, TransformResult } from "../../types";
import { registerTransform } from "../../registry";

interface Params { columns?: string[]; epsilon: number; }
interface State { woeMap: Record<string, Record<string, number>>; globalWoe: number; }

const woeEncode: Transform<Params, State> = {
  id: "woe-encode",
  name: "Weight of Evidence (WoE) Encoding",
  category: "encoding",
  priority: 7,
  description: "Map categories to WoE for binary classification (risk modeling). Requires binary pipeline.targetColumn.",
  workerRequired: false,
  trainingOnly: false,
  fitsOnTrainRows: true,
  paramsSchema: {
    properties: {
      columns: { type: "multiselect", label: "Columns (empty = all text and true/false columns)", default: [], columnRole: "input", acceptedColumnTypes: ["string", "boolean"] },
      epsilon: { type: "number", label: "Epsilon (prevents log(0))", minimum: 0.001, default: 0.5 },
    },
  },

  fit(df: DataFrame, params: Params): State {
    const targetColName = (params as unknown as Record<string, unknown>)["_targetColumn"] as string | undefined;
    const targetCol = targetColName ? df.columns.find(c => c.name === targetColName) : null;
    if (!targetCol) return { woeMap: {}, globalWoe: 0 };
    const eps = params.epsilon ?? 0.5;
    const targets = params.columns?.length
      ? df.columns.filter(c => params.columns!.includes(c.name))
      : df.columns.filter(c => (c.type === "string" || c.type === "boolean") && c.name !== targetColName);
    const totalEvents = targetCol.values.filter(v => Number(v) === 1).length;
    const totalNonEvents = targetCol.values.filter(v => Number(v) === 0).length;
    const globalWoe = Math.log((totalEvents / (totalEvents + totalNonEvents) + eps) / (totalNonEvents / (totalEvents + totalNonEvents) + eps));
    const woeMap: Record<string, Record<string, number>> = {};
    for (const col of targets) {
      const groups = new Map<string, { events: number; nonEvents: number }>();
      for (let i = 0; i < df.rowCount; i++) {
        const cat = col.values[i] == null ? "__null__" : String(col.values[i]);
        const t = Number(targetCol.values[i]);
        if (!groups.has(cat)) groups.set(cat, { events: 0, nonEvents: 0 });
        if (t === 1) groups.get(cat)!.events++;
        else if (t === 0) groups.get(cat)!.nonEvents++;
      }
      const enc: Record<string, number> = {};
      for (const [cat, { events, nonEvents }] of groups) {
        const pEvent = (events / totalEvents + eps) / (1 + eps);
        const pNonEvent = (nonEvents / totalNonEvents + eps) / (1 + eps);
        enc[cat] = Math.log(pEvent / pNonEvent);
      }
      woeMap[col.name] = enc;
    }
    return { woeMap, globalWoe };
  },

  transform(df: DataFrame, _params: Params, state: State): TransformResult {
    const columns = df.columns.map(col => {
      const enc = state.woeMap[col.name];
      if (!enc) return col;
      const values = col.values.map(v => {
        if (v == null) return enc["__null__"] ?? state.globalWoe;
        return enc[String(v)] ?? state.globalWoe;
      });
      return { ...col, type: "float64" as const, values };
    });
    return {
      df: { ...df, columns },
      diagnostics: [`WoE encoded ${Object.keys(state.woeMap).length} columns`],
    };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
};

registerTransform(woeEncode);
export { woeEncode };
