// Project Rows: squash many number columns into two or three, to plot the rows or to use as features. PCA is its own step (Transform window → PCA); this one has the other four a data-mining
// tool offers: LDA (the directions that separate the classes of a target), MDS (keeps the distances between rows), t-SNE and UMAP (keep each row's neighbourhood). The mathematics is in lib/ml/projection.ts.
// Fitted on the train rows when the table has been split. LDA and the other methods place a row they did not see from their nearest training rows (LDA is exact: a straight projection).

import type { Column, DataFrame, Transform, TransformResult } from "../../types";
import { registerTransform } from "../../registry";
import { seededRandom } from "../../../../stats/optimize";
import { ldaFit, ldaProject, mds, placeRows, tsne, umap, type DistanceKind, type LdaModel, type Rows } from "../../../projection";

type Params = Record<string, unknown>;
type Method = "lda" | "mds" | "tsne" | "umap";
const METHODS: Method[] = ["lda", "mds", "tsne", "umap"];

interface State {
  method: Method;
  columns: string[];
  means: number[];
  scales: number[];
  components: number;
  lda?: LdaModel;
  trainX?: Rows;
  trainEmbedding?: Rows;
  /** How well it fits: LDA's share of the between-class variance, MDS's stress, t-SNE's divergence. */
  fit: string;
  /** The rows it learned from, when that was a sample of the table. */
  sampled?: { used: number; of: number };
}

const text = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : v === undefined || v === null ? fallback : String(v));
const num = (v: unknown, fallback: number): number => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : fallback);
const names = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x !== "") : typeof v === "string" && v !== "" ? [v] : []);
const isNumeric = (c: Column): boolean => c.type === "float64" || c.type === "int64";
const present = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null);

/** The most rows each method learns from; a larger table is sampled for the fit (the other rows are placed from it). */
const ROW_CAP: Record<Exclude<Method, "lda">, number> = { mds: 1500, tsne: 1000, umap: 4000 };

function columnsOf(df: DataFrame, params: Params, targetName: string): Column[] {
  const picked = names(params.columns);
  return df.columns.filter((c) => c.name !== targetName && isNumeric(c) && (picked.length === 0 || picked.includes(c.name)));
}

/** The rows as standardized numbers; a missing cell becomes the column mean (0 once centred). */
function standardRows(df: DataFrame, cols: Column[], means: number[], scales: number[]): Rows {
  return Array.from({ length: df.rowCount }, (_, i) => cols.map((c, j) => {
    const v = present(c.values[i]);
    return v === null ? 0 : (v - means[j]) / scales[j];
  }));
}

const outputName = (method: Method, k: number): string => `${method}_${k + 1}`;

const projectRows: Transform<Params, State> = {
  id: "project-rows",
  name: "Project Rows",
  category: "featureEngineering",
  priority: 9,
  description: "Squash many number columns into two or three, to plot the rows or use as features: LDA (the directions that separate a target's classes), MDS (keeps the distances between rows), t-SNE and UMAP (keep each row's neighbourhood).",
  workerRequired: false,
  trainingOnly: false,
  fitsOnTrainRows: true,
  paramsSchema: {
    properties: {
      method: {
        type: "select",
        label: "Method",
        enum: METHODS,
        default: "umap",
        options: [
          { value: "umap", label: "UMAP", hint: "Keeps each row's neighbourhood; fast and good for clusters" },
          { value: "tsne", label: "t-SNE", hint: "Keeps each row's neighbourhood, with clusters pulled well apart (up to 1,000 rows are fitted)" },
          { value: "mds", label: "MDS", hint: "Places rows so their distances in the picture match their distances in the data" },
          { value: "lda", label: "LDA", hint: "Linear: the directions along which the target's classes are most separated" },
        ],
      },
      columns: { type: "multiselect", label: "Columns to project (empty = all number columns but the target)", default: [], columnRole: "input", acceptedColumnTypes: ["float64", "int64"] },
      target: { type: "columns", label: "Target column (the classes to separate)", columnRole: "input", minColumns: 0, maxColumns: 1, visibleWhen: { field: "method", in: ["lda"] } },
      components: { type: "number", label: "Columns to make", default: 2, minimum: 1, maximum: 5 },
      distance: { type: "select", label: "Distance between rows", enum: ["euclidean", "manhattan", "cosine", "correlation"], default: "euclidean", visibleWhen: { field: "method", in: ["mds"] } },
      perplexity: { type: "number", label: "Perplexity (about how many neighbours each row has)", default: 30, minimum: 2, maximum: 100, visibleWhen: { field: "method", in: ["tsne"] } },
      neighbours: { type: "number", label: "Neighbours", default: 15, minimum: 2, maximum: 100, visibleWhen: { field: "method", in: ["umap"] } },
      minDist: { type: "number", label: "Closest two rows may sit in the picture", default: 0.1, minimum: 0, maximum: 1, visibleWhen: { field: "method", in: ["umap"] } },
      seed: { type: "number", label: "Seed", default: 1, minimum: 0, advanced: true },
      action: { type: "select", label: "Then", enum: ["add", "replace"], default: "add", options: [{ value: "add", label: "Add the new columns" }, { value: "replace", label: "Replace the columns projected" }] },
    },
    required: ["method"],
  },
  validateParams: (p) => (!METHODS.includes(text(p.method, "umap") as Method) ? "Pick the method." : text(p.method) === "lda" && !text(p.target) && !text(p._targetColumn) ? "Pick the target column whose classes LDA separates." : null),

  fit(df, params): State {
    const method = text(params.method, "umap") as Method;
    if (!METHODS.includes(method)) throw new Error(`Unknown method "${method}".`);
    const targetName = text(params.target) || text(params._targetColumn);
    const target = targetName ? df.columns.find((c) => c.name === targetName) : undefined;
    if (method === "lda" && !target) throw new Error("Pick the target column whose classes LDA separates.");
    const cols = columnsOf(df, params, method === "lda" ? targetName : "");
    if (cols.length < 2) throw new Error("Projecting needs at least two number columns.");
    const rowsOk = Array.from({ length: df.rowCount }, (_, i) => i);
    const means = cols.map((c) => {
      const xs = c.values.map(present).filter((v): v is number => v !== null);
      return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;
    });
    const scales = cols.map((c, j) => {
      const xs = c.values.map(present).filter((v): v is number => v !== null);
      const sd = xs.length > 1 ? Math.sqrt(xs.reduce((s, v) => s + (v - means[j]) ** 2, 0) / (xs.length - 1)) : 0;
      return sd > 0 ? sd : 1;
    });
    const components = Math.max(1, Math.min(5, Math.trunc(num(params.components, 2))));
    const seed = Math.trunc(num(params.seed, 1));
    let usedRows = rowsOk;
    if (method === "lda") usedRows = rowsOk.filter((i) => target!.values[i] !== null && target!.values[i] !== undefined && target!.values[i] !== "");
    let sampled: State["sampled"];
    if (method !== "lda" && usedRows.length > ROW_CAP[method]) {
      const rand = seededRandom(seed);
      const shuffled = [...usedRows];
      for (let i = shuffled.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
      }
      sampled = { used: ROW_CAP[method], of: usedRows.length };
      usedRows = shuffled.slice(0, ROW_CAP[method]).sort((a, b) => a - b);
    }
    if (usedRows.length < 5) throw new Error("Projecting needs at least 5 rows.");
    const all = standardRows(df, cols, means, scales);
    const x = usedRows.map((i) => all[i]);
    const base = { method, columns: cols.map((c) => c.name), means, scales, components, sampled };
    if (method === "lda") {
      const lda = ldaFit(x, usedRows.map((i) => String(target!.values[i])), components);
      return { ...base, components: lda.axes.length, lda, fit: `${lda.ratios.map((r) => `${(r * 100).toFixed(1)}%`).join(", ")} of the between-class variance` };
    }
    if (method === "mds") {
      const r = mds(x, components, text(params.distance, "euclidean") as DistanceKind);
      return { ...base, trainX: x, trainEmbedding: r.embedding, fit: `stress ${r.stress.toFixed(3)}` };
    }
    if (method === "tsne") {
      const r = tsne(x, components, { perplexity: num(params.perplexity, 30), seed });
      return { ...base, trainX: x, trainEmbedding: r.embedding, fit: `divergence ${r.divergence.toFixed(3)}` };
    }
    const r = umap(x, components, { neighbours: Math.trunc(num(params.neighbours, 15)), minDist: num(params.minDist, 0.1), seed });
    return { ...base, trainX: x, trainEmbedding: r.embedding, fit: `${r.epochs} epochs` };
  },

  transform(df, params, state): TransformResult {
    const cols = state.columns.map((n) => df.columns.find((c) => c.name === n));
    if (cols.some((c) => !c)) throw new Error(`The table no longer has all of these columns: ${state.columns.join(", ")}.`);
    const rows = standardRows(df, cols as Column[], state.means, state.scales);
    const embedded = state.lda ? ldaProject(state.lda, rows, new Array<number>(rows[0]?.length ?? 0).fill(0)) : placeRows(state.trainX as Rows, state.trainEmbedding as Rows, rows);
    const made: Column[] = Array.from({ length: state.components }, (_, k) => ({ name: outputName(state.method, k), type: "float64" as const, values: embedded.map((r) => r[k]) }));
    const replace = text(params.action, "add") === "replace";
    const kept = replace ? df.columns.filter((c) => !state.columns.includes(c.name)) : df.columns.filter((c) => !made.some((m) => m.name === c.name));
    return {
      df: { ...df, columns: [...kept, ...made] },
      diagnostics: [`${state.method.toUpperCase()} of ${state.columns.length} columns into ${state.components} (${state.fit})${state.sampled ? `; fitted on a sample of ${state.sampled.used} of ${state.sampled.of} rows, the others placed from it` : ""}`],
    };
  },

  fitTransform(df, params) {
    const state = this.fit(df, params);
    return { result: this.transform(df, params, state), state };
  },
  describeFit: (state) => `${state.method} into ${state.components} from ${state.columns.length} columns`,
};

registerTransform(projectRows);
export { projectRows };
