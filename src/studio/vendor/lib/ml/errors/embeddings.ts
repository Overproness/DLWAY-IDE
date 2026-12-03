// Grouping a model's rows by what it has learned inside (module plan M13 §4: clusters on penultimate-layer embeddings, and a map of them): the output of the layer before
// the model's answer, read by running the model in a worker (lib/pipelines/ml/predictRows.ts embedRows), for the rows the evaluation scored. And a two-dimensional map of
// any such vectors, for looking at them and drawing round some.
//
// The map is the first two principal components of the standardised vectors, not UMAP: it needs no library, gives the same picture every time, and is quick on 20,000 rows.
// It keeps distances along its two axes only, so groups that are apart in many dimensions can overlap on it; the groups themselves are found in all of them.

import { embedRows } from "@/lib/pipelines/ml/predictRows";
import { browserModelPath, isBrowserModelAsset, readBrowserModelArtifact } from "../browserModels";
import { modelReadsImages } from "../modelHeads";
import { getAsset } from "@/lib/project-store";
import type { TfjsWorkerLike } from "@/lib/runtime/tfjsClient";

type Row = Record<string, unknown>;

export interface ModelEmbeddings {
  /** One vector per row asked for, in order. */
  vectors: number[][];
  /** The layer they were read from (its name in the saved model). */
  layer: string;
}

/** Why the model's insides cannot be read for these rows, or null when they can. */
export async function embeddingsUnavailable(projectId: string, modelAssetId: string | null): Promise<string | null> {
  if (!modelAssetId) return "The evaluation does not name its model.";
  const asset = getAsset(modelAssetId, projectId);
  if (!asset) return "The model is gone from this project.";
  if (!isBrowserModelAsset(asset)) return "Only a network trained in this browser can be read inside; a classical model has no layers.";
  const artifact = await readBrowserModelArtifact(projectId, browserModelPath(asset.id));
  if (!artifact) return "The model's stored copy is gone. Train it again.";
  if (modelReadsImages(artifact) || artifact.encoder) return "A model that reads pictures or an encoder's vectors is not read inside here.";
  if (!artifact.featureNames?.length) return "The model does not record which columns it reads.";
  return null;
}

/** The vectors the layer before the model's answer gives for `records` (the rows' values, in the model's own column order). */
export async function modelEmbeddings(input: { projectId: string; modelAssetId: string; records: readonly (Row | null)[]; signal?: AbortSignal; workerFactory?: () => TfjsWorkerLike; onProgress?: (done: number, total: number) => void }): Promise<ModelEmbeddings> {
  const why = await embeddingsUnavailable(input.projectId, input.modelAssetId);
  if (why) throw new Error(why);
  const artifact = (await readBrowserModelArtifact(input.projectId, browserModelPath(input.modelAssetId)))!;
  const features = artifact.featureNames!;
  const rows = input.records.map((record) => features.map((name) => Number(record?.[name]) || 0));
  const { rows: vectors, layer } = await embedRows({ artifact, features: rows, signal: input.signal, workerFactory: input.workerFactory, onProgress: input.onProgress, label: "Reading the model's last hidden layer" });
  return { vectors, layer };
}

/** Each column made mean 0 and spread 1 (a column that does not vary is left at 0). */
function standardise(points: readonly (readonly number[])[]): number[][] {
  const d = points[0]?.length ?? 0;
  const mean = new Array<number>(d).fill(0);
  for (const p of points) for (let j = 0; j < d; j++) mean[j] += p[j] / points.length;
  const sd = new Array<number>(d).fill(0);
  for (const p of points) for (let j = 0; j < d; j++) sd[j] += (p[j] - mean[j]) ** 2 / points.length;
  return points.map((p) => p.map((v, j) => (sd[j] > 0 ? (v - mean[j]) / Math.sqrt(sd[j]) : 0)));
}

/** The first two principal components of the standardised points, by power iteration (seeded, so the same points give the same map). */
export function mapOf(points: readonly (readonly number[])[]): { x: number[]; y: number[]; explained: [number, number] } {
  const n = points.length;
  const z = standardise(points);
  const d = z[0]?.length ?? 0;
  if (n === 0 || d === 0) return { x: new Array(n).fill(0), y: new Array(n).fill(0), explained: [0, 0] };
  const total = z.reduce((sum, p) => sum + p.reduce((s, v) => s + v * v, 0), 0) || 1;
  const components: number[][] = [];
  const values: number[] = [];
  for (let c = 0; c < Math.min(2, d); c++) {
    // A fixed start, not random: v = (1, 0.5, 0.33, …), made orthogonal to the components already found.
    let v = Array.from({ length: d }, (_, j) => 1 / (j + 1));
    let lambda = 0;
    for (let iter = 0; iter < 100; iter++) {
      for (const u of components) {
        const dot = v.reduce((s, vj, j) => s + vj * u[j], 0);
        v = v.map((vj, j) => vj - dot * u[j]);
      }
      // w = Zᵀ Z v, without forming Zᵀ Z.
      const w = new Array<number>(d).fill(0);
      for (const p of z) {
        const proj = p.reduce((s, pj, j) => s + pj * v[j], 0);
        for (let j = 0; j < d; j++) w[j] += proj * p[j];
      }
      for (const u of components) {
        const dot = w.reduce((s, wj, j) => s + wj * u[j], 0);
        for (let j = 0; j < d; j++) w[j] -= dot * u[j];
      }
      const norm = Math.sqrt(w.reduce((s, wj) => s + wj * wj, 0));
      if (norm === 0) break;
      const next = w.map((wj) => wj / norm);
      const moved = next.reduce((s, nj, j) => s + Math.abs(nj - v[j]), 0);
      v = next;
      lambda = norm;
      if (moved < 1e-9) break;
    }
    components.push(v);
    values.push(lambda);
  }
  const project = (u: number[] | undefined) => z.map((p) => (u ? p.reduce((s, pj, j) => s + pj * u[j], 0) : 0));
  return { x: project(components[0]), y: project(components[1]), explained: [values[0] / total || 0, (values[1] ?? 0) / total || 0] };
}

/** Whether a point is inside a polygon (even-odd rule). */
export function insidePolygon(x: number, y: number, polygon: readonly (readonly [number, number])[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i];
    const [xj, yj] = polygon[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
