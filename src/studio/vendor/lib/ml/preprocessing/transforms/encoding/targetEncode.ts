import type { Transform, DataFrame, TransformResult } from "../../types";
import { registerTransform } from "../../registry";
import { seededRandom } from "../../../../stats/optimize";

interface Params { columns?: string[]; smoothingK: number; folds?: number; seed?: number; }
type Tally = { sum: number; count: number };
/** What a row needs to be encoded from the other folds: the target's sum and count of each category in all of the rows, and in each fold. */
interface OutOfFold {
  folds: number;
  /** The fold of each row the encoder learned from, in order. */
  foldOf: number[];
  globalSum: number;
  globalCount: number;
  foldTotals: Tally[];
  groups: Record<string, Record<string, Tally>>;
  foldGroups: Record<string, Record<string, Tally>[]>;
}
interface State { globalMean: number; encodings: Record<string, Record<string, number>>; oof?: OutOfFold; k?: number; }

const TRAIN_WORDS = new Set(["train", "training"]);

const targetEncode: Transform<Params, State> = {
  id: "target-encode",
  name: "Target / Mean Encoding",
  category: "encoding",
  priority: 9,
  description: "Replace categories with smoothed target mean. Requires pipeline.targetColumn.",
  workerRequired: false,
  trainingOnly: false,
  fitsOnTrainRows: true,
  paramsSchema: {
    properties: {
      columns: { type: "multiselect", label: "Columns to encode (empty = all text and true/false columns)", default: [], columnRole: "input", acceptedColumnTypes: ["string", "boolean"] },
      smoothingK: { type: "number", label: "Smoothing strength (k)", minimum: 0, default: 10 },
      folds: { type: "number", label: "Encode each training row from the other folds (0: from all rows)", description: "With 5, the rows are dealt into 5 folds and each row gets the target mean of its category in the other 4, so its own target never leaks into its own feature.", minimum: 0, maximum: 20, default: 0 },
      seed: { type: "number", label: "Seed for dealing the folds", minimum: 0, default: 1, advanced: true, visibleWhen: { field: "folds", in: [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20] } },
    },
  },

  fit(df: DataFrame, params: Params): State {
    // pipeline.targetColumn is resolved by the pipeline runner injecting it as a param override
    const targetColName = (params as unknown as Record<string, unknown>)["_targetColumn"] as string | undefined;
    const targetCol = targetColName ? df.columns.find(c => c.name === targetColName) : null;
    if (!targetCol) {
      return { globalMean: 0, encodings: {} };
    }
    const targetNums = targetCol.values.filter((v): v is number => v != null && typeof v === "number");
    const globalMean = targetNums.length > 0 ? targetNums.reduce((a, b) => a + b, 0) / targetNums.length : 0;
    const targets = params.columns?.length
      ? df.columns.filter(c => params.columns!.includes(c.name))
      : df.columns.filter(c => (c.type === "string" || c.type === "boolean") && c.name !== targetColName);
    const encodings: Record<string, Record<string, number>> = {};
    const k = params.smoothingK ?? 10;
    const folds = Math.trunc(Number(params.folds) || 0);
    let oof: OutOfFold | undefined;
    if (folds >= 2) {
      const rand = seededRandom(Math.trunc(Number(params.seed) || 1));
      const order = Array.from({ length: df.rowCount }, (_, i) => i);
      for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
      }
      const foldOf = new Array<number>(df.rowCount);
      order.forEach((row, rank) => (foldOf[row] = rank % folds));
      const foldTotals: Tally[] = Array.from({ length: folds }, () => ({ sum: 0, count: 0 }));
      let globalSum = 0;
      let globalCount = 0;
      for (let i = 0; i < df.rowCount; i++) {
        const t = Number(targetCol.values[i]);
        if (Number.isNaN(t)) continue;
        globalSum += t;
        globalCount++;
        foldTotals[foldOf[i]].sum += t;
        foldTotals[foldOf[i]].count++;
      }
      oof = { folds, foldOf, globalSum, globalCount, foldTotals, groups: {}, foldGroups: {} };
    }
    for (const col of targets) {
      const groups = new Map<string, { sum: number; count: number }>();
      for (let i = 0; i < df.rowCount; i++) {
        const cat = col.values[i] == null ? "__null__" : String(col.values[i]);
        const t = Number(targetCol.values[i]);
        if (isNaN(t)) continue;
        if (!groups.has(cat)) groups.set(cat, { sum: 0, count: 0 });
        const g = groups.get(cat)!;
        g.sum += t; g.count++;
        if (oof) {
          const total = (oof.groups[col.name] ??= {});
          (total[cat] ??= { sum: 0, count: 0 }).sum += t;
          total[cat].count++;
          const byFold = (oof.foldGroups[col.name] ??= Array.from({ length: oof.folds }, () => ({})));
          const tally = (byFold[oof.foldOf[i]][cat] ??= { sum: 0, count: 0 });
          tally.sum += t;
          tally.count++;
        }
      }
      const enc: Record<string, number> = {};
      for (const [cat, { sum, count }] of groups) {
        const catMean = sum / count;
        enc[cat] = (count * catMean + k * globalMean) / (count + k);
      }
      encodings[col.name] = enc;
    }
    return { globalMean, encodings, ...(oof ? { oof } : {}), k };
  },

  transform(df: DataFrame, _params: Params, state: State): TransformResult {
    // The rows the encoder learned from get a value made without their own fold; any other row (a validation or test row, or new data) gets the value from all of them.
    let learnedRows: number[] | null = null;
    if (state.oof) {
      const split = df.columns.find(c => c.name === "split");
      const train = split ? df.rowCount > 0 ? split.values.map(v => typeof v === "string" && TRAIN_WORDS.has(v.trim().toLowerCase())) : [] : null;
      const trainCount = train ? train.filter(Boolean).length : 0;
      const rows = train && trainCount > 0 && trainCount < df.rowCount ? train.flatMap((t, i) => (t ? [i] : [])) : Array.from({ length: df.rowCount }, (_, i) => i);
      if (rows.length === state.oof.foldOf.length) learnedRows = rows;
    }
    const foldOfRow = new Map<number, number>();
    learnedRows?.forEach((row, position) => foldOfRow.set(row, state.oof!.foldOf[position]));
    const k = state.k ?? 10;
    const outOfFold = (name: string, cat: string, fold: number): number => {
      const o = state.oof!;
      const all = o.groups[name]?.[cat] ?? { sum: 0, count: 0 };
      const mine = o.foldGroups[name]?.[fold]?.[cat] ?? { sum: 0, count: 0 };
      const count = all.count - mine.count;
      const rest = o.globalCount - o.foldTotals[fold].count;
      const globalMean = rest > 0 ? (o.globalSum - o.foldTotals[fold].sum) / rest : state.globalMean;
      return count > 0 ? (all.sum - mine.sum + k * globalMean) / (count + k) : globalMean;
    };
    const columns = df.columns.map(col => {
      const enc = state.encodings[col.name];
      if (!enc) return col;
      const values = col.values.map((v, i) => {
        const cat = v == null ? "__null__" : String(v);
        const fold = foldOfRow.get(i);
        if (fold !== undefined) return outOfFold(col.name, cat, fold);
        return enc[cat] ?? state.globalMean;
      });
      return { ...col, type: "float64" as const, values };
    });
    return {
      df: { ...df, columns },
      diagnostics: [`Target encoded ${Object.keys(state.encodings).length} columns (global mean: ${state.globalMean.toFixed(4)})${learnedRows ? `; the ${learnedRows.length} training rows are encoded from the other ${state.oof!.folds - 1} of ${state.oof!.folds} folds` : ""}`],
    };
  },

  fitTransform(df: DataFrame, params: Params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
};

registerTransform(targetEncode);
export { targetEncode };
