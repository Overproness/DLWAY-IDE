// Runs the simple baselines of an experiment (M9, §4.7) on the data bound to it, in a worker, and keeps what they measured beside the paper's facts. The split is the
// experiment's own: its split column where it has one, else drawn as the browser runtime draws it (a native run draws its own, which is said).

import { parseDelimited } from "@/lib/dataHub/parse/csv";
import { currentProjectFiles } from "../generation/publish";
import { assertResearchOwner } from "../repository";
import type { GenerationManifest, PaperBaseline, ResearchSpec } from "../types";
import type { BaselineResult } from "./models";

/** The bound rows a baseline reads: the file the configuration names, as it is in the project. */
export function boundRows(files: Record<string, string>, dataPath: unknown): Record<string, unknown>[] {
  const content = typeof dataPath === "string" && dataPath ? files[dataPath] : undefined;
  if (content === undefined) throw new Error("Baselines train on the data bound in the project: bind a dataset in Generate first.");
  if (String(dataPath).endsWith(".csv")) {
    const table = parseDelimited(content, ",", { inferTypes: false });
    return table.rows.map((row) => Object.fromEntries(table.headers.map((key, i) => [key, row[i] ?? null])));
  }
  const rows = JSON.parse(content);
  if (!Array.isArray(rows) || !rows.length) throw new Error("The bound data is not a list of rows.");
  return rows;
}

export async function runBaselines(generation: GenerationManifest, spec: ResearchSpec, signal: AbortSignal, progress: (done: number, total: number, label: string) => void): Promise<PaperBaseline[]> {
  assertResearchOwner(generation.projectId);
  const files = currentProjectFiles(generation.projectId);
  const doc = JSON.parse(files["configs/effective.json"] ?? generation.files["configs/effective.json"]);
  const experiment = spec.experiments.find((e) => e.id === doc.experimentId);
  if (!experiment || doc.specHash !== spec.hash) throw new Error("Generate this experiment from the current specification first.");
  const rows = boundRows({ ...generation.files, ...files }, doc.values.dataPath);
  const nativeSplit = generation.target !== "tfjs" && !doc.values.splitColumn;
  const worker = new Worker(new URL("../workers/run.worker.ts", import.meta.url), { type: "module" });
  try {
    const results = await new Promise<BaselineResult[]>((resolve, reject) => {
      const found: BaselineResult[] = [];
      signal.addEventListener("abort", () => reject(new DOMException("Cancelled", "AbortError")), { once: true });
      worker.onerror = () => reject(new Error("The baseline worker failed."));
      worker.onmessage = (event) => {
        const message = event.data;
        if (message.type === "baseline-started") progress(found.length, message.total, message.label);
        else if (message.type === "baseline") found.push(message.result);
        else if (message.type === "done") resolve(found);
        else reject(new Error(message.message));
      };
      signal.throwIfAborted();
      worker.postMessage({ type: "baselines", document: doc, rows });
    });
    assertResearchOwner(generation.projectId);
    const at = Date.now();
    return results.map((result) => ({
      experimentId: experiment.id,
      specHash: spec.hash,
      model: result.model,
      split: doc.values.evaluationSplit === "validation" ? "validation" : "test",
      metrics: result.metrics,
      rows: result.rows,
      trainRows: result.trainRows,
      note: [result.note, nativeSplit ? "Split drawn by the browser: not the same rows as the native run's random split." : null].filter(Boolean).join(" ") || null,
      at,
    }));
  } finally {
    worker.terminate();
  }
}

/** The kept baselines of an experiment as it is now. */
export const baselinesOf = (baselines: PaperBaseline[] | undefined, specHash: string, experimentId: string) => (baselines ?? []).filter((b) => b.specHash === specHash && b.experimentId === experimentId);
