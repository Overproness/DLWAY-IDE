// Machine-learning tools as Transform steps: Cluster rows (k-means, hierarchical, DBSCAN, Gaussian mixture), Cluster quality (the elbow, silhouette, Calinski–Harabasz and Davies–Bouldin for a range of k), Detect anomalies (isolation
// forest, local outlier factor, Mahalanobis distance) and Association rules (market-basket analysis). KNIME's k-Means / Hierarchical Clustering / DBSCAN / Gaussian Mixture / Silhouette Coefficient / Isolation Forest / LOF /
// Association Rule Learner, Alteryx's K-Centroids and Market Basket Rules, Tableau's Cluster.

import type { CellValue, Column, ColumnType, DataFrame, Transform, TransformResult } from "../../types";
import { registerTransform } from "../../registry";
import {
  calinskiHarabasz,
  cutTree,
  daviesBouldin,
  dbscan,
  gaussianMixture,
  hierarchical,
  kmeans,
  mixtureLabel,
  nearestCentroid,
  silhouette,
  type Linkage,
  type Merge,
  type Point,
} from "../../../clustering";
import { bestMatchingUnit, trainSom, uMatrix } from "../../../som";
import { dendrogramLayout } from "../../../dendrogram";
import { fitAutoencoder, fitOneClassSvm, oneClassScores, reconstructionErrors, type Autoencoder, type OneClassSvm } from "../../../oneClass";
import { prefixSpan } from "../../../sequencePatterns";
import { fitIsolationForest, fitMahalanobis, isolationScores, localOutlierFactor, mahalanobisDistances, type IsolationForest, type MahalanobisModel } from "../../../anomaly";
import { associationRules } from "../../../associationRules";

type Params = Record<string, unknown>;

const names = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x !== "") : typeof v === "string" && v !== "" ? [v] : []);
const text = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : v === undefined || v === null ? fallback : String(v));
const numberOr = (v: unknown, fallback: number): number => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : fallback);
/** How many k-means starts to try: 20 unless set (a step saved before the setting existed has none), from 1 to 100. */
const restartsOf = (v: unknown): number => Math.min(100, Math.max(1, Math.trunc(numberOr(v, 20))));
const isNumeric = (c: Column): boolean => c.type === "float64" || c.type === "int64";

/** The columns a method reads: the picked ones, or every number column. */
function inputColumns(df: DataFrame, picked: string[], exclude: string[] = []): Column[] {
  const cols = picked.length ? picked.map((n) => df.columns.find((c) => c.name === n)) : df.columns.filter((c) => isNumeric(c) && !exclude.includes(c.name));
  if (cols.some((c) => !c)) throw new Error(`There is no column "${picked.find((n) => !df.columns.some((c) => c.name === n))}".`);
  const list = cols as Column[];
  if (list.length === 0) throw new Error("There are no number columns to use. Pick the columns.");
  return list;
}

const cellNumber = (v: CellValue): number | null => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null);

interface Matrix {
  /** The row numbers that have a number in every column. */
  rows: number[];
  points: number[][];
}

function matrixOf(df: DataFrame, columns: Column[]): Matrix {
  const rows: number[] = [];
  const points: number[][] = [];
  for (let i = 0; i < df.rowCount; i++) {
    const p = columns.map((c) => cellNumber(c.values[i]));
    if (p.every((v) => v !== null)) {
      rows.push(i);
      points.push(p as number[]);
    }
  }
  return { rows, points };
}

interface Scaling {
  means: number[];
  stds: number[];
}

function scalingOf(points: readonly Point[], standardize: boolean, dims: number): Scaling {
  if (!standardize) return { means: new Array(dims).fill(0), stds: new Array(dims).fill(1) };
  const n = points.length;
  const means = Array.from({ length: dims }, (_, j) => points.reduce((s, p) => s + p[j], 0) / n);
  const stds = Array.from({ length: dims }, (_, j) => {
    const sd = Math.sqrt(points.reduce((s, p) => s + (p[j] - means[j]) ** 2, 0) / Math.max(1, n - 1));
    return sd > 0 ? sd : 1;
  });
  return { means, stds };
}

const scaled = (p: Point, s: Scaling): number[] => p.map((v, j) => (v - s.means[j]) / s.stds[j]);

/** A small seeded sample of row numbers, for the scores that compare every pair of rows. */
function sampleOf(n: number, cap: number): number[] {
  if (n <= cap) return Array.from({ length: n }, (_, i) => i);
  const step = n / cap;
  return Array.from({ length: cap }, (_, i) => Math.floor(i * step));
}

function qualityNote(points: readonly Point[], labels: readonly number[]): string {
  const at = sampleOf(points.length, 3000);
  const p = at.map((i) => points[i]);
  const l = at.map((i) => labels[i]);
  const parts: string[] = [];
  const sil = silhouette(p, l);
  const db = daviesBouldin(points, labels);
  const ch = calinskiHarabasz(points, labels);
  if (sil !== null) parts.push(`silhouette ${sil.toFixed(3)}`);
  if (db !== null) parts.push(`Davies–Bouldin ${db.toFixed(3)}`);
  if (ch !== null) parts.push(`Calinski–Harabasz ${ch.toFixed(1)}`);
  return parts.join(", ");
}

// ---- Cluster rows -----------------------------------------------------------------------------------------------------------------------

type Algorithm = "kmeans" | "hierarchical" | "dbscan" | "gmm" | "som";

interface ClusterState {
  algorithm: Algorithm;
  columns: string[];
  scaling: Scaling;
  /** k-means: the centroids. Hierarchical: the centre of each cluster. Both in the scaled units. */
  centroids?: number[][];
  /** DBSCAN: the core points with their cluster, and eps. */
  core?: { points: number[][]; labels: number[]; eps: number };
  mixture?: { weights: number[]; means: number[][]; variances: number[][] };
  /** Hierarchical: how the rows were joined (the merge table of the rows fitted). */
  merges?: Merge[];
  /** Self-organizing map: the grid of nodes (the weights are the centroids). */
  grid?: { width: number; height: number; quantizationError: number; topographicError: number };
}

interface ClusterFit {
  state: ClusterState;
  /** The cluster of each complete row, from the algorithm itself. */
  labels: number[];
  rows: number[];
  scaledPoints: number[][];
  distances?: number[];
  inertia?: number;
}

function fitClusters(df: DataFrame, params: Params): ClusterFit {
  const algorithm = text(params.algorithm, "kmeans") as Algorithm;
  const columns = inputColumns(df, names(params.columns), names(params.labelColumn));
  const { rows, points } = matrixOf(df, columns);
  if (points.length === 0) throw new Error("No row has a number in every column picked.");
  const scaling = scalingOf(points, params.standardize !== false, columns.length);
  const scaledPoints = points.map((p) => scaled(p, scaling));
  const seed = numberOr(params.seed, 42);
  const k = Math.max(1, Math.trunc(numberOr(params.k, 3)));
  const state: ClusterState = { algorithm, columns: columns.map((c) => c.name), scaling };
  let labels: number[];
  let distances: number[] | undefined;
  let inertia: number | undefined;
  if (algorithm === "kmeans") {
    const r = kmeans(scaledPoints, k, { seed, restarts: restartsOf(params.restarts) });
    labels = r.labels;
    state.centroids = r.centroids;
    inertia = r.inertia;
    distances = scaledPoints.map((p, i) => Math.sqrt(p.reduce((s, v, j) => s + (v - r.centroids[labels[i]][j]) ** 2, 0)));
  } else if (algorithm === "hierarchical") {
    const merges = hierarchical(scaledPoints, text(params.linkage, "ward") as Linkage);
    state.merges = merges;
    labels = cutTree(merges, scaledPoints.length, k);
    const ids = [...new Set(labels)].sort((a, b) => a - b);
    state.centroids = ids.map((id) => {
      const members = scaledPoints.filter((_, i) => labels[i] === id);
      return columns.map((_, j) => members.reduce((s, p) => s + p[j], 0) / members.length);
    });
  } else if (algorithm === "dbscan") {
    const eps = numberOr(params.eps, 0.5);
    const r = dbscan(scaledPoints, eps, Math.max(1, Math.trunc(numberOr(params.minPoints, 5))));
    labels = r.labels;
    const coreIdx = r.core.map((c, i) => (c ? i : -1)).filter((i) => i >= 0);
    const keep = coreIdx.length > 5000 ? sampleOf(coreIdx.length, 5000).map((i) => coreIdx[i]) : coreIdx;
    state.core = { points: keep.map((i) => scaledPoints[i]), labels: keep.map((i) => labels[i]), eps };
  } else if (algorithm === "gmm") {
    const r = gaussianMixture(scaledPoints, k, { seed });
    labels = r.labels;
    state.mixture = { weights: r.weights, means: r.means, variances: r.variances };
  } else if (algorithm === "som") {
    const width = Math.max(1, Math.trunc(numberOr(params.mapWidth, 4)));
    const height = Math.max(1, Math.trunc(numberOr(params.mapHeight, 4)));
    // A large table trains the map on a sample of its rows; every row is then placed on the map.
    const training = scaledPoints.length > 5000 ? sampleOf(scaledPoints.length, 5000).map((i) => scaledPoints[i]) : scaledPoints;
    const r = trainSom(training, { width, height, epochs: Math.trunc(numberOr(params.epochs, 40)), learningRate: numberOr(params.learningRate, 0.5), seed });
    state.centroids = r.weights;
    state.grid = { width, height, quantizationError: r.quantizationError, topographicError: r.topographicError };
    labels = scaledPoints.map((p) => bestMatchingUnit(r, p));
    distances = scaledPoints.map((p, i) => Math.sqrt(p.reduce((s, v, j) => s + (v - r.weights[labels[i]][j]) ** 2, 0)));
  } else throw new Error(`Unknown method "${algorithm}".`);
  return { state, labels, rows, scaledPoints, distances, inertia };
}

function predictClusters(state: ClusterState, point: number[]): number {
  if (state.centroids) return nearestCentroid(point, state.centroids);
  if (state.mixture) return mixtureLabel(point, state.mixture);
  if (state.core) {
    let best = -1;
    let bestD = Infinity;
    state.core.points.forEach((c, i) => {
      const d = c.reduce((s, v, j) => s + (v - point[j]) ** 2, 0);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    });
    return best >= 0 && Math.sqrt(bestD) <= state.core.eps ? state.core.labels[best] : -1;
  }
  return -1;
}

function withClusterColumns(df: DataFrame, params: Params, rows: number[], labels: number[], distances: number[] | undefined, grid?: ClusterState["grid"]): DataFrame {
  const labelName = text(params.labelColumn, "cluster") || "cluster";
  const out: (number | null)[] = new Array(df.rowCount).fill(null);
  rows.forEach((r, i) => (out[r] = labels[i]));
  let columns: Column[] = df.columns.filter((c) => c.name !== labelName);
  columns.push({ name: labelName, type: "int64" as ColumnType, values: out });
  if (grid) {
    // Where on the map each row sits.
    const gx = `${labelName}_x`;
    const gy = `${labelName}_y`;
    columns = columns.filter((c) => c.name !== gx && c.name !== gy);
    columns.push({ name: gx, type: "int64" as ColumnType, values: out.map((l) => (l === null ? null : l % grid.width)) }, { name: gy, type: "int64" as ColumnType, values: out.map((l) => (l === null ? null : Math.floor(l / grid.width))) });
  }
  if (distances && params.addDistance !== false) {
    const d: (number | null)[] = new Array(df.rowCount).fill(null);
    rows.forEach((r, i) => (d[r] = distances[i]));
    const dName = `${labelName}_distance`;
    return { ...df, columns: [...columns.filter((c) => c.name !== dName), { name: dName, type: "float64" as ColumnType, values: d }] };
  }
  return { ...df, columns };
}

const tableOf = (cols: { name: string; type: ColumnType; values: CellValue[] }[]): DataFrame => ({ rowCount: cols[0]?.values.length ?? 0, columns: cols });

/** What a clustering says about itself, as a table: the merges of a hierarchical one, the strokes of its dendrogram, the leaf order, or the nodes of a map. */
function clusterReport(state: ClusterState, output: string, rows: number[], labels: number[]): DataFrame {
  if (output === "nodes") {
    if (!state.grid) throw new Error("Only a self-organizing map has nodes.");
    const { width, height } = state.grid;
    const weights = state.centroids as number[][];
    const counts = new Array<number>(weights.length).fill(0);
    labels.forEach((l) => (counts[l] = (counts[l] ?? 0) + 1));
    const u = uMatrix({ width, height, weights });
    const own = state.columns.map((name, j) => ({ name, type: "float64" as ColumnType, values: weights.map((w) => w[j] * state.scaling.stds[j] + state.scaling.means[j]) }));
    return tableOf([
      { name: "node", type: "int64", values: weights.map((_, i) => i) },
      { name: "x", type: "int64", values: weights.map((_, i) => i % width) },
      { name: "y", type: "int64", values: weights.map((_, i) => Math.floor(i / width)) },
      { name: "rows", type: "int64", values: counts },
      { name: "u_matrix", type: "float64", values: u },
      ...own,
    ]);
  }
  if (!state.merges) throw new Error("Only a hierarchical clustering has merges: pick Hierarchical as the method.");
  const n = labels.length;
  if (output === "merges") {
    return tableOf([
      { name: "step", type: "int64", values: state.merges.map((_, i) => i + 1) },
      { name: "cluster_a", type: "int64", values: state.merges.map((m) => m.a) },
      { name: "cluster_b", type: "int64", values: state.merges.map((m) => m.b) },
      { name: "distance", type: "float64", values: state.merges.map((m) => m.distance) },
      { name: "size", type: "int64", values: state.merges.map((m) => m.size) },
    ]);
  }
  const layout = dendrogramLayout(state.merges, n);
  if (output === "leaf-order") {
    return tableOf([
      { name: "row", type: "int64", values: layout.order.map((leaf) => rows[leaf] + 1) },
      { name: "position", type: "int64", values: layout.order.map((_, i) => i) },
      { name: "cluster", type: "int64", values: layout.order.map((leaf) => labels[leaf]) },
    ]);
  }
  return tableOf([
    { name: "merge", type: "int64", values: layout.segments.map((s) => s.merge + 1) },
    { name: "x1", type: "float64", values: layout.segments.map((s) => s.x1) },
    { name: "y1", type: "float64", values: layout.segments.map((s) => s.y1) },
    { name: "x2", type: "float64", values: layout.segments.map((s) => s.x2) },
    { name: "y2", type: "float64", values: layout.segments.map((s) => s.y2) },
  ]);
}

const clusterRows: Transform<Params, ClusterState> = {
  id: "cluster-rows",
  name: "Cluster Rows",
  category: "featureEngineering",
  priority: 8,
  description: "Group similar rows: k-means, hierarchical (Ward, single, complete, average), DBSCAN (noise rows get −1) or a Gaussian mixture. Adds the cluster of each row and how far it is from the centre.",
  workerRequired: false,
  trainingOnly: false,
  fitsOnTrainRows: true,
  paramsSchema: {
    properties: {
      algorithm: {
        type: "select",
        label: "Method",
        enum: ["kmeans", "hierarchical", "dbscan", "gmm", "som"],
        default: "kmeans",
        options: [
          { value: "kmeans", label: "k-means", hint: "A fixed number of round groups around centres" },
          { value: "som", label: "Self-organizing map", hint: "A grid of nodes laid over the data; rows that are alike land on nodes that are close on the grid" },
          { value: "hierarchical", label: "Hierarchical", hint: "Joins the closest rows step by step; cut at a number of clusters" },
          { value: "dbscan", label: "DBSCAN", hint: "Groups of dense rows; rows in no dense group are noise (−1)" },
          { value: "gmm", label: "Gaussian mixture", hint: "Overlapping groups, each a bell shape" },
        ],
      },
      columns: { type: "multiselect", label: "Columns (empty = all number columns)", default: [], columnRole: "input", acceptedColumnTypes: ["float64", "int64"] },
      k: { type: "number", label: "Number of clusters", minimum: 1, default: 3, visibleWhen: { field: "algorithm", in: ["kmeans", "hierarchical", "gmm"] } },
      linkage: { type: "select", label: "Join by", enum: ["ward", "average", "complete", "single"], default: "ward", options: [{ value: "ward", label: "Ward (smallest increase in spread)" }, { value: "average", label: "Average distance" }, { value: "complete", label: "Largest distance" }, { value: "single", label: "Smallest distance" }], visibleWhen: { field: "algorithm", in: ["hierarchical"] } },
      eps: { type: "number", label: "Neighbourhood radius (in standard deviations when the columns are standardized)", minimum: 0, default: 0.5, visibleWhen: { field: "algorithm", in: ["dbscan"] } },
      minPoints: { type: "number", label: "Rows a dense group needs near a row", minimum: 1, default: 5, visibleWhen: { field: "algorithm", in: ["dbscan"] } },
      mapWidth: { type: "number", label: "Map width (nodes)", minimum: 1, maximum: 30, default: 4, visibleWhen: { field: "algorithm", in: ["som"] } },
      mapHeight: { type: "number", label: "Map height (nodes)", minimum: 1, maximum: 30, default: 4, visibleWhen: { field: "algorithm", in: ["som"] } },
      epochs: { type: "number", label: "Passes over the rows", minimum: 1, maximum: 500, default: 40, visibleWhen: { field: "algorithm", in: ["som"] }, advanced: true },
      learningRate: { type: "number", label: "Starting learning rate", minimum: 0.01, maximum: 1, default: 0.5, visibleWhen: { field: "algorithm", in: ["som"] }, advanced: true },
      standardize: { type: "boolean", label: "Standardize the columns first (so a large column does not decide everything)", default: true },
      seed: { type: "number", label: "Seed", default: 42, visibleWhen: { field: "algorithm", in: ["kmeans", "gmm", "som"] } },
      restarts: { type: "number", label: "Starts (k-means keeps the best of them)", minimum: 1, maximum: 100, default: 20, description: "Each start picks new centres with k-means++. More starts find a better grouping more reliably; 1 is a single start, the way a plain k-means run works.", visibleWhen: { field: "algorithm", in: ["kmeans"] }, advanced: true },
      output: {
        type: "select",
        label: "Result",
        enum: ["rows", "merges", "dendrogram", "leaf-order", "nodes"],
        default: "rows",
        options: [{ value: "rows", label: "The table with each row's cluster" }, { value: "merges", label: "The merge table (hierarchical)", hint: "Which two clusters joined at each step, at what distance (SciPy's linkage matrix)" }, { value: "dendrogram", label: "The dendrogram's strokes (hierarchical)", hint: "Line segments to draw the tree: chart x1, y1 to x2, y2" }, { value: "leaf-order", label: "The leaf order (hierarchical)", hint: "The rows from left to right along the bottom of the dendrogram" }, { value: "nodes", label: "The nodes of the map (self-organizing map)", hint: "Each node's place, rows and u-matrix distance" }],
        advanced: true,
      },
      labelColumn: { type: "string", label: "Name of the cluster column", default: "cluster", allowNewColumn: true },
      addDistance: { type: "boolean", label: "Add the distance from the cluster centre (k-means)", default: true, visibleWhen: { field: "algorithm", in: ["kmeans"] } },
    },
  },
  validateParams: (p) => (text(p.algorithm, "kmeans") === "dbscan" && !(numberOr(p.eps, 0.5) > 0) ? "The radius must be above 0." : null),
  fit: (df, params) => fitClusters(df, params).state,
  transform(df, params, state): TransformResult {
    const columns = state.columns.map((n) => df.columns.find((c) => c.name === n));
    if (columns.some((c) => !c)) throw new Error(`There is no column "${state.columns[columns.findIndex((c) => !c)]}".`);
    const { rows, points } = matrixOf(df, columns as Column[]);
    const labels = points.map((p) => predictClusters(state, scaled(p, state.scaling)));
    const distances = state.centroids && (state.algorithm === "kmeans" || state.algorithm === "som") ? points.map((p, i) => Math.sqrt(scaled(p, state.scaling).reduce((s, v, j) => s + (v - (state.centroids as number[][])[labels[i]][j]) ** 2, 0))) : undefined;
    if (text(params.output, "rows") !== "rows") return { df: clusterReport(state, text(params.output), rows, labels), diagnostics: [`${state.algorithm}: ${text(params.output)}`] };
    return { df: withClusterColumns(df, params, rows, labels, distances, state.grid), diagnostics: [`${state.algorithm}: ${new Set(labels.filter((l) => l >= 0)).size} clusters${labels.includes(-1) ? `, ${labels.filter((l) => l < 0).length} noise rows` : ""}`] };
  },
  fitTransform(df, params) {
    const fit = fitClusters(df, params);
    const sizes = new Map<number, number>();
    fit.labels.forEach((l) => sizes.set(l, (sizes.get(l) ?? 0) + 1));
    const clusterCount = [...sizes.keys()].filter((l) => l >= 0).length;
    const diagnostics = [
      `${fit.state.algorithm}: ${clusterCount} clusters of ${fit.labels.length.toLocaleString()} rows${fit.labels.length < df.rowCount ? ` (${(df.rowCount - fit.labels.length).toLocaleString()} rows with an empty cell are left out)` : ""}`,
      `sizes ${[...sizes].sort((a, b) => a[0] - b[0]).map(([l, n]) => `${l < 0 ? "noise" : l}: ${n}`).join(", ")}`,
    ];
    const note = qualityNote(fit.scaledPoints, fit.labels);
    if (note) diagnostics.push(note);
    if (fit.inertia !== undefined) diagnostics.push(`within-cluster sum of squares ${fit.inertia.toFixed(3)}`);
    if (fit.state.grid) diagnostics.push(`quantization error ${fit.state.grid.quantizationError.toFixed(3)}, topographic error ${(fit.state.grid.topographicError * 100).toFixed(1)}%`);
    if (text(params.output, "rows") !== "rows") return { result: { df: clusterReport(fit.state, text(params.output), fit.rows, fit.labels), diagnostics }, state: fit.state };
    return { result: { df: withClusterColumns(df, params, fit.rows, fit.labels, fit.distances, fit.state.grid), diagnostics }, state: fit.state };
  },
  describeFit: (state) => `${state.algorithm} on ${state.columns.join(", ")}`,
};

// ---- Cluster quality --------------------------------------------------------------------------------------------------------------------

function stateless(def: { id: string; name: string; description: string; paramsSchema: Transform["paramsSchema"]; validateParams?: (p: Params) => string | null; transform: (df: DataFrame, p: Params) => TransformResult }): void {
  const tool: Transform<Params, Record<string, never>> = {
    id: def.id,
    name: def.name,
    category: "featureEngineering",
    priority: 7,
    description: def.description,
    workerRequired: false,
    trainingOnly: false,
    paramsSchema: def.paramsSchema,
    ...(def.validateParams ? { validateParams: def.validateParams } : {}),
    fit: () => ({}),
    transform: (df, params) => def.transform(df, params),
    fitTransform(df, params) {
      return { result: this.transform(df, params, {}), state: {} };
    },
  };
  registerTransform(tool);
}

stateless({
  id: "cluster-quality",
  name: "Cluster Quality (choose k)",
  description: "For each number of clusters from a lowest to a highest: the within-cluster spread (the elbow), silhouette, Calinski–Harabasz and Davies–Bouldin scores, and the k the silhouette prefers. Replaces the table with that result.",
  paramsSchema: {
    properties: {
      algorithm: { type: "select", label: "Method", enum: ["kmeans", "hierarchical", "gmm"], default: "kmeans", options: [{ value: "kmeans", label: "k-means" }, { value: "hierarchical", label: "Hierarchical (Ward)" }, { value: "gmm", label: "Gaussian mixture (adds BIC and AIC)" }] },
      columns: { type: "multiselect", label: "Columns (empty = all number columns)", default: [], columnRole: "input", acceptedColumnTypes: ["float64", "int64"] },
      kMin: { type: "number", label: "From k =", minimum: 2, default: 2 },
      kMax: { type: "number", label: "To k =", minimum: 2, default: 8 },
      standardize: { type: "boolean", label: "Standardize the columns first", default: true },
      seed: { type: "number", label: "Seed", default: 42 },
      restarts: { type: "number", label: "k-means starts (the best of them is kept)", minimum: 1, maximum: 100, default: 20, visibleWhen: { field: "algorithm", in: ["kmeans"] }, advanced: true },
    },
  },
  validateParams: (p) => (numberOr(p.kMax, 8) < numberOr(p.kMin, 2) ? "The highest k is below the lowest." : null),
  transform(df, p) {
    const algorithm = text(p.algorithm, "kmeans");
    const columns = inputColumns(df, names(p.columns));
    const { points } = matrixOf(df, columns);
    if (points.length < 4) throw new Error("There are too few rows with numbers in every column.");
    const scaling = scalingOf(points, p.standardize !== false, columns.length);
    const x = points.map((q) => scaled(q, scaling));
    const kMin = Math.max(2, Math.trunc(numberOr(p.kMin, 2)));
    const kMax = Math.min(Math.trunc(numberOr(p.kMax, 8)), x.length - 1);
    const seed = numberOr(p.seed, 42);
    const merges = algorithm === "hierarchical" ? hierarchical(x, "ward") : [];
    const rows: Record<string, number | null>[] = [];
    for (let k = kMin; k <= kMax; k++) {
      let labels: number[];
      let inertia: number | null = null;
      let bic: number | null = null;
      let aic: number | null = null;
      if (algorithm === "kmeans") {
        const r = kmeans(x, k, { seed, restarts: restartsOf(p.restarts) });
        labels = r.labels;
        inertia = r.inertia;
      } else if (algorithm === "hierarchical") {
        labels = cutTree(merges, x.length, k);
        inertia = x.reduce((s, q, i) => {
          const members = x.filter((_, j) => labels[j] === labels[i]);
          return s + q.reduce((t, v, d) => t + (v - members.reduce((a, m) => a + m[d], 0) / members.length) ** 2, 0);
        }, 0);
      } else {
        const r = gaussianMixture(x, k, { seed });
        labels = r.labels;
        bic = r.bic;
        aic = r.aic;
      }
      const at = sampleOf(x.length, 3000);
      rows.push({ k, inertia, silhouette: silhouette(at.map((i) => x[i]), at.map((i) => labels[i])), calinski_harabasz: calinskiHarabasz(x, labels), davies_bouldin: daviesBouldin(x, labels), ...(algorithm === "gmm" ? { bic, aic } : {}) });
    }
    const best = rows.reduce<Record<string, number | null> | null>((b, r) => (r.silhouette !== null && (b === null || (r.silhouette as number) > (b.silhouette as number)) ? r : b), null);
    const fields = Object.keys(rows[0] ?? { k: 0 });
    const cols: Column[] = fields.map((name) => ({ name, type: (name === "k" ? "int64" : "float64") as ColumnType, values: rows.map((r) => r[name]) }));
    cols.push({ name: "suggested", type: "boolean" as ColumnType, values: rows.map((r) => best !== null && r.k === best.k) });
    return { df: { rowCount: rows.length, columns: cols }, diagnostics: [best ? `The silhouette is highest at k = ${best.k} (${(best.silhouette as number).toFixed(3)})` : "No k could be scored"] };
  },
});

// ---- Detect anomalies -------------------------------------------------------------------------------------------------------------------

interface AnomalyState {
  method: string;
  columns: string[];
  scaling: Scaling;
  /** The score above which a row is an anomaly: the (1 − contamination) quantile of the scores of the rows it was fitted on. */
  cut: number;
  forest?: IsolationForest;
  mahalanobis?: MahalanobisModel;
  svm?: OneClassSvm;
  autoencoder?: Autoencoder;
  /** LOF: the training rows and what is worked out from them, to score rows that were not in the fit. */
  lof?: { points: number[][]; k: number; kDistance: number[]; lrd: number[] };
}

const quantile = (values: readonly number[], q: number): number => {
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 0) return Infinity;
  const pos = q * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
};

const euclid = (a: readonly number[], b: readonly number[]): number => Math.sqrt(a.reduce((s, v, i) => s + (v - b[i]) ** 2, 0));

/** LOF of rows that were not in the fit: their neighbours are the fitted rows. */
function lofNovelty(model: NonNullable<AnomalyState["lof"]>, queries: readonly number[][]): number[] {
  return queries.map((q) => {
    const ds = model.points.map((p, j) => ({ j, d: euclid(q, p) })).sort((a, b) => a.d - b.d || a.j - b.j);
    const kd = ds[Math.min(model.k, ds.length) - 1].d;
    const near = ds.filter((x) => x.d <= kd);
    const reach = near.reduce((s, x) => s + Math.max(model.kDistance[x.j], x.d), 0);
    const lrd = near.length / Math.max(reach, 1e-10);
    return near.reduce((s, x) => s + model.lrd[x.j], 0) / near.length / lrd;
  });
}

function fitAnomalies(df: DataFrame, params: Params): { state: AnomalyState; rows: number[]; scores: number[] } {
  const method = text(params.method, "isolation-forest");
  const columns = inputColumns(df, names(params.columns), [text(params.scoreColumn, "anomaly_score")]);
  const { rows, points } = matrixOf(df, columns);
  if (points.length < 3) throw new Error("There are too few rows with numbers in every column.");
  const scaling = scalingOf(points, params.standardize !== false, columns.length);
  const x = points.map((p) => scaled(p, scaling));
  const contamination = Math.min(0.5, Math.max(0, numberOr(params.contamination, 0.05)));
  const state: AnomalyState = { method, columns: columns.map((c) => c.name), scaling, cut: Infinity };
  let scores: number[];
  if (method === "isolation-forest") {
    state.forest = fitIsolationForest(x, { trees: Math.trunc(numberOr(params.trees, 100)), seed: numberOr(params.seed, 42) });
    scores = isolationScores(state.forest, x);
  } else if (method === "lof") {
    const k = Math.max(1, Math.trunc(numberOr(params.neighbours, 20)));
    scores = localOutlierFactor(x, k);
    // What scoring a new row needs, from the rows it was fitted on (capped).
    const capped = x.length > 5000 ? sampleOf(x.length, 5000).map((i) => x[i]) : x;
    const kEff = Math.min(k, capped.length - 1);
    const kDistance = capped.map((p, i) => capped.map((q, j) => (i === j ? Infinity : euclid(p, q))).sort((a, b) => a - b)[kEff - 1]);
    const lrd = capped.map((p, i) => {
      const near = capped.map((q, j) => ({ j, d: i === j ? Infinity : euclid(p, q) })).filter((m) => m.d <= kDistance[i]);
      return near.length / Math.max(near.reduce((s, m) => s + Math.max(kDistance[m.j], m.d), 0), 1e-10);
    });
    state.lof = { points: capped, k: kEff, kDistance, lrd };
  } else if (method === "mahalanobis") {
    state.mahalanobis = fitMahalanobis(x);
    scores = mahalanobisDistances(state.mahalanobis, x);
  } else if (method === "one-class-svm") {
    // The share to flag is ν, the most rows the boundary may leave outside; a large table fits a sample (the kernel matrix is rows × rows).
    const capped = x.length > 1500 ? sampleOf(x.length, 1500).map((i) => x[i]) : x;
    state.svm = fitOneClassSvm(capped, { nu: Math.max(0.01, contamination), gamma: params.gamma === undefined || params.gamma === "" ? undefined : numberOr(params.gamma, 0) });
    scores = oneClassScores(state.svm, x);
  } else if (method === "autoencoder") {
    const capped = x.length > 5000 ? sampleOf(x.length, 5000).map((i) => x[i]) : x;
    state.autoencoder = fitAutoencoder(capped, { hidden: params.hidden === undefined || params.hidden === "" ? undefined : Math.trunc(numberOr(params.hidden, 2)), epochs: Math.trunc(numberOr(params.epochs, 300)), seed: numberOr(params.seed, 42) });
    scores = reconstructionErrors(state.autoencoder, x);
  } else throw new Error(`Unknown method "${method}".`);
  scores = scores!;
  // A one-class SVM has its own boundary (a score above 0 is outside it); the others flag the most unusual share.
  state.cut = params.threshold !== undefined && params.threshold !== null && params.threshold !== "" ? numberOr(params.threshold, Infinity) : state.svm ? 0 : quantile(scores, 1 - contamination);
  return { state, rows, scores };
}

function anomalyColumns(df: DataFrame, params: Params, rows: number[], scores: number[], cut: number): DataFrame {
  const scoreName = text(params.scoreColumn, "anomaly_score") || "anomaly_score";
  const flagName = `is_${scoreName.replace(/_score$/, "")}`;
  const s: (number | null)[] = new Array(df.rowCount).fill(null);
  const f: (boolean | null)[] = new Array(df.rowCount).fill(null);
  rows.forEach((r, i) => {
    s[r] = scores[i];
    f[r] = scores[i] > cut;
  });
  const keep = df.columns.filter((c) => c.name !== scoreName && c.name !== flagName);
  return { ...df, columns: [...keep, { name: scoreName, type: "float64" as ColumnType, values: s }, { name: flagName, type: "boolean" as ColumnType, values: f }] };
}

const detectAnomalies: Transform<Params, AnomalyState> = {
  id: "detect-anomalies",
  name: "Detect Anomalies",
  category: "featureEngineering",
  priority: 8,
  description: "Find rows that are unusual across several columns at once: isolation forest, local outlier factor, Mahalanobis distance, a one-class SVM or an autoencoder. Adds a score (higher = more unusual) and a flag for the most unusual share of rows.",
  workerRequired: false,
  trainingOnly: false,
  fitsOnTrainRows: true,
  paramsSchema: {
    properties: {
      method: {
        type: "select",
        label: "Method",
        enum: ["isolation-forest", "lof", "mahalanobis", "one-class-svm", "autoencoder"],
        default: "isolation-forest",
        options: [
          { value: "isolation-forest", label: "Isolation forest", hint: "How quickly random cuts set a row apart (0 to 1, near 1 is odd)" },
          { value: "lof", label: "Local outlier factor", hint: "How much less dense a row's surroundings are than its neighbours' (about 1 is normal)" },
          { value: "mahalanobis", label: "Mahalanobis distance", hint: "Distance from the centre, allowing for how the columns move together" },
          { value: "one-class-svm", label: "One-class SVM", hint: "Learns a boundary around normal rows (RBF kernel); how far outside it a row is is its score" },
          { value: "autoencoder", label: "Autoencoder", hint: "A small network taught to rebuild rows through a narrow middle; the rows it rebuilds worst are the odd ones" },
        ],
      },
      columns: { type: "multiselect", label: "Columns (empty = all number columns)", default: [], columnRole: "input", acceptedColumnTypes: ["float64", "int64"] },
      contamination: { type: "number", label: "Share of rows to flag", minimum: 0, maximum: 0.5, default: 0.05 },
      threshold: { type: "number", label: "Or flag scores above (replaces the share)" },
      neighbours: { type: "number", label: "Neighbours", minimum: 1, default: 20, visibleWhen: { field: "method", in: ["lof"] } },
      trees: { type: "number", label: "Trees", minimum: 10, default: 100, visibleWhen: { field: "method", in: ["isolation-forest"] } },
      standardize: { type: "boolean", label: "Standardize the columns first", default: true },
      seed: { type: "number", label: "Seed", default: 42, visibleWhen: { field: "method", in: ["isolation-forest", "autoencoder"] } },
      gamma: { type: "number", label: "Kernel width γ (empty: 1 / (columns × variance))", minimum: 0, visibleWhen: { field: "method", in: ["one-class-svm"] }, advanced: true },
      hidden: { type: "number", label: "Nodes in the middle layer (empty: half the columns)", minimum: 1, visibleWhen: { field: "method", in: ["autoencoder"] }, advanced: true },
      epochs: { type: "number", label: "Training passes", minimum: 10, maximum: 5000, default: 300, visibleWhen: { field: "method", in: ["autoencoder"] }, advanced: true },
      scoreColumn: { type: "string", label: "Name of the score column", default: "anomaly_score", allowNewColumn: true },
    },
  },
  fit: (df, params) => fitAnomalies(df, params).state,
  transform(df, params, state): TransformResult {
    const columns = state.columns.map((n) => df.columns.find((c) => c.name === n));
    if (columns.some((c) => !c)) throw new Error(`There is no column "${state.columns[columns.findIndex((c) => !c)]}".`);
    const { rows, points } = matrixOf(df, columns as Column[]);
    const x = points.map((p) => scaled(p, state.scaling));
    const scores = state.forest ? isolationScores(state.forest, x) : state.mahalanobis ? mahalanobisDistances(state.mahalanobis, x) : state.lof ? lofNovelty(state.lof, x) : state.svm ? oneClassScores(state.svm, x) : state.autoencoder ? reconstructionErrors(state.autoencoder, x) : [];
    const flagged = scores.filter((s) => s > state.cut).length;
    return { df: anomalyColumns(df, params, rows, scores, state.cut), diagnostics: [`${state.method}: ${flagged} of ${scores.length} rows above ${state.cut.toFixed(3)}`] };
  },
  fitTransform(df, params) {
    const fit = fitAnomalies(df, params);
    const flagged = fit.scores.filter((s) => s > fit.state.cut).length;
    return { result: { df: anomalyColumns(df, params, fit.rows, fit.scores, fit.state.cut), diagnostics: [`${fit.state.method}: ${flagged} of ${fit.scores.length} rows above ${fit.state.cut.toFixed(3)}`] }, state: fit.state };
  },
  describeFit: (state) => `${state.method}, flags above ${state.cut.toFixed(3)}`,
};

// ---- Association rules ------------------------------------------------------------------------------------------------------------------

stateless({
  id: "association-rules",
  name: "Association Rules (Market Basket)",
  description: "Which items are bought together: rules like \"A and B → C\" with support, confidence, lift, leverage and conviction, the highest lift first. Or, for event logs, which sequences of events many cases share (\"home → search → cart\"). Replaces the table with the rules, the frequent item sets or the patterns.",
  paramsSchema: {
    properties: {
      mode: {
        type: "select",
        label: "Look for",
        enum: ["baskets", "sequences"],
        default: "baskets",
        options: [{ value: "baskets", label: "Items bought together", hint: "Baskets are unordered sets; rules with lift" }, { value: "sequences", label: "Sequences of events", hint: "Events in order within a case, with gaps allowed (PrefixSpan)" }],
      },
      transactionColumn: { type: "columns", label: "Basket (e.g. order id) or case", columnRole: "input", minColumns: 1, maxColumns: 1 },
      itemColumn: { type: "columns", label: "Item (one row per item in a basket) or event", columnRole: "input", minColumns: 1, maxColumns: 1 },
      orderColumn: { type: "columns", label: "Order of the events within a case (empty: the row order)", columnRole: "input", minColumns: 0, maxColumns: 1, visibleWhen: { field: "mode", in: ["sequences"] } },
      minSupport: { type: "number", label: "Smallest support (share of baskets)", minimum: 0, maximum: 1, default: 0.01 },
      minConfidence: { type: "number", label: "Smallest confidence", minimum: 0, maximum: 1, default: 0 },
      minLift: { type: "number", label: "Smallest lift", minimum: 0, default: 0 },
      maxLength: { type: "number", label: "Most items in a rule (both sides together)", minimum: 2, maximum: 6, default: 3 },
      output: { type: "select", label: "Result", enum: ["rules", "itemsets"], default: "rules", options: [{ value: "rules", label: "The rules" }, { value: "itemsets", label: "The frequent item sets" }] },
    },
    required: ["transactionColumn", "itemColumn"],
  },
  validateParams: (p) => (names(p.transactionColumn).length && names(p.itemColumn).length ? null : "Pick the basket column and the item column."),
  transform(df, p) {
    const basket = df.columns.find((c) => c.name === names(p.transactionColumn)[0]);
    const item = df.columns.find((c) => c.name === names(p.itemColumn)[0]);
    if (!basket || !item) throw new Error("There is no such column.");
    if (text(p.mode, "baskets") === "sequences") {
      const orderName = names(p.orderColumn)[0];
      const order = orderName ? df.columns.find((c) => c.name === orderName) : undefined;
      if (orderName && !order) throw new Error(`There is no column "${orderName}".`);
      const cases = new Map<string, { at: number; key: number | string; event: string }[]>();
      for (let i = 0; i < df.rowCount; i++) {
        const c = basket.values[i];
        const e = item.values[i];
        if (c === null || c === undefined || e === null || e === undefined || e === "") continue;
        const o = order ? order.values[i] : i;
        const list = cases.get(String(c)) ?? [];
        list.push({ at: i, key: o === null || o === undefined ? Number.POSITIVE_INFINITY : (o as number | string), event: String(e) });
        cases.set(String(c), list);
      }
      const sequences = [...cases.values()].map((events) => events.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : a.at - b.at)).map((e) => e.event));
      const patterns = prefixSpan(sequences, { minSupport: numberOr(p.minSupport, 0.01), maxLength: Math.trunc(numberOr(p.maxLength, 4)), limit: 1000 });
      return {
        df: {
          rowCount: patterns.length,
          columns: [
            { name: "pattern", type: "string" as ColumnType, values: patterns.map((q) => q.pattern.join(" → ")) },
            { name: "length", type: "int64" as ColumnType, values: patterns.map((q) => q.pattern.length) },
            { name: "cases", type: "int64" as ColumnType, values: patterns.map((q) => q.count) },
            { name: "support", type: "float64" as ColumnType, values: patterns.map((q) => q.support) },
          ],
        },
        diagnostics: [`${sequences.length.toLocaleString()} cases, ${patterns.length.toLocaleString()} sequential patterns`],
      };
    }
    const baskets = new Map<string, string[]>();
    for (let i = 0; i < df.rowCount; i++) {
      const b = basket.values[i];
      const it = item.values[i];
      if (b === null || b === undefined || it === null || it === undefined || it === "") continue;
      const key = String(b);
      baskets.set(key, [...(baskets.get(key) ?? []), String(it)]);
    }
    const transactions = [...baskets.values()];
    const { rules, itemsets } = associationRules(transactions, { minSupport: numberOr(p.minSupport, 0.01), minConfidence: numberOr(p.minConfidence, 0), minLift: numberOr(p.minLift, 0), maxLength: Math.trunc(numberOr(p.maxLength, 3)) });
    if (text(p.output, "rules") === "itemsets") {
      const sets = [...itemsets].sort((a, b) => b.count - a.count || (a.items.join() < b.items.join() ? -1 : 1));
      return {
        df: {
          rowCount: sets.length,
          columns: [
            { name: "items", type: "string" as ColumnType, values: sets.map((s) => s.items.join(" + ")) },
            { name: "size", type: "int64" as ColumnType, values: sets.map((s) => s.items.length) },
            { name: "count", type: "int64" as ColumnType, values: sets.map((s) => s.count) },
            { name: "support", type: "float64" as ColumnType, values: sets.map((s) => s.support) },
          ],
        },
        diagnostics: [`${transactions.length.toLocaleString()} baskets, ${sets.length.toLocaleString()} frequent item sets`],
      };
    }
    const col = (name: string, type: ColumnType, f: (r: (typeof rules)[number]) => CellValue): Column => ({ name, type, values: rules.map(f) });
    return {
      df: {
        rowCount: rules.length,
        columns: [
          col("antecedent", "string", (r) => r.antecedent.join(" + ")),
          col("consequent", "string", (r) => r.consequent.join(" + ")),
          col("count", "int64", (r) => r.count),
          col("support", "float64", (r) => r.support),
          col("confidence", "float64", (r) => r.confidence),
          col("lift", "float64", (r) => r.lift),
          col("leverage", "float64", (r) => r.leverage),
          col("conviction", "float64", (r) => (Number.isFinite(r.conviction) ? r.conviction : null)),
        ],
      },
      diagnostics: [`${transactions.length.toLocaleString()} baskets, ${itemsets.length.toLocaleString()} frequent item sets, ${rules.length.toLocaleString()} rules`],
    };
  },
});

registerTransform(clusterRows);
registerTransform(detectAnomalies);
export { clusterRows, detectAnomalies };
