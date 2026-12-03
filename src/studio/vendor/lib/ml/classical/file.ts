// Making a saved classical model from what a training script reported, and checking one that is read back. The file is plain JSON (see ./types.ts).

import { CLASSICAL_FORMAT, CLASSICAL_FORMAT_VERSION, type ClassicalAlgorithm, type ClassicalEncoding, type ClassicalModelFile } from "./types";
import { SCORABLE_ALGORITHMS } from "./score";

export type BuildClassicalModel = { ok: true; file: ClassicalModelFile; /** Something worth saying about the saved model (its size, for a model that keeps its training rows). */ note?: string } | { ok: false; message: string };

/** A k-nearest-neighbours model keeps every training row inside the file, so it grows with the data. Above this size it is not saved, with the reason. */
export const KNN_MODEL_CAP_BYTES = 50 * 1024 * 1024;

function megabytes(bytes: number): string {
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${Number((bytes / (1024 * 1024)).toPrecision(3))} MB`;
}

/** The size a k-nearest-neighbours model will take when saved, as JSON. */
export function knnModelBytes(model: { rows?: unknown; labels?: unknown }): number {
  return JSON.stringify(model.rows ?? []).length + JSON.stringify(model.labels ?? []).length;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function validEncoding(value: unknown): value is ClassicalEncoding {
  if (!isObject(value)) return false;
  if (value.mode !== "numeric" && value.mode !== "mixed") return false;
  if (!Array.isArray(value.headers) || !value.headers.every((h) => typeof h === "string")) return false;
  if (value.mode === "mixed" && !(Array.isArray(value.isNumeric) && value.isNumeric.length === value.headers.length)) return false;
  return true;
}

/** The saved model for a script's report: `payload` is what the script passed to dlway.reportMetrics. */
export function buildClassicalModelFile(payload: unknown, meta: { name: string; targetColumn: string; trainRows: number; /** Replaces the size cap of a model that keeps its training rows (for tests). */ capBytes?: number }): BuildClassicalModel {
  if (!isObject(payload)) return { ok: false, message: "The script reported no results." };
  const algorithm = payload.algorithm as ClassicalAlgorithm;
  if (typeof algorithm !== "string" || !SCORABLE_ALGORITHMS.has(algorithm)) return { ok: false, message: `"${String(payload.algorithm)}" is not a model DLWAY can save.` };
  if (!isObject(payload.model)) return { ok: false, message: "The script did not hand back its fitted model, so there is nothing to save. Regenerate the training code and run it again." };
  const { encoding, ...fitted } = payload.model as Record<string, unknown>;
  if (!validEncoding(encoding)) return { ok: false, message: "The script did not say how it read the columns, so the model could not be saved." };
  const task = payload.kind === "regression" ? "regression" : "classification";
  const classes = Array.isArray(fitted.classes) ? fitted.classes.map(String) : undefined;
  if (task === "classification" && (!classes || classes.length < 2)) return { ok: false, message: "The classification script did not report its classes." };
  // A k-nearest-neighbours model contains its training rows: say how big that is, and refuse one too big to keep.
  let note: string | undefined;
  if (algorithm === "knn") {
    const bytes = knnModelBytes(fitted as { rows?: unknown; labels?: unknown });
    const rows = Array.isArray(fitted.rows) ? fitted.rows.length : meta.trainRows;
    const cap = meta.capBytes ?? KNN_MODEL_CAP_BYTES;
    if (bytes > cap) {
      return {
        ok: false,
        message: `A k-nearest-neighbours model keeps every one of its training rows inside the model, so this one would be ${megabytes(bytes)} (${rows.toLocaleString()} rows), above the ${megabytes(cap)} a saved model may take. Train it on fewer rows (a smaller train share in the split, or a sample of the data), or choose a model that does not keep its data, such as a random forest.`,
      };
    }
    note = `The model keeps its ${rows.toLocaleString()} training rows, so it takes ${megabytes(bytes)} (up to ${megabytes(cap)} can be saved).`;
  }
  const importance = Array.isArray(payload.featureImportance)
    ? (payload.featureImportance as unknown[]).filter((r): r is { feature: string; importance: number } => isObject(r) && typeof r.feature === "string" && typeof r.importance === "number")
    : undefined;
  return {
    ok: true,
    ...(note ? { note } : {}),
    file: {
      format: CLASSICAL_FORMAT,
      formatVersion: CLASSICAL_FORMAT_VERSION,
      algorithm,
      task,
      // No timestamp in the file: the same seed on the same rows gives a byte-identical model, so it has the same content hash.
      name: meta.name,
      seed: typeof payload.seed === "number" ? payload.seed : 0,
      targetColumn: meta.targetColumn,
      ...(classes ? { classes } : {}),
      encoding,
      trainRows: meta.trainRows,
      ...(importance && importance.length > 0 ? { featureImportance: importance } : {}),
      model: fitted,
    },
  };
}

/** Whether something read back from storage is a classical model this version can use. */
export function isClassicalModelFile(value: unknown): value is ClassicalModelFile {
  if (!isObject(value)) return false;
  if (value.format !== CLASSICAL_FORMAT || value.formatVersion !== CLASSICAL_FORMAT_VERSION) return false;
  if (typeof value.algorithm !== "string" || !SCORABLE_ALGORITHMS.has(value.algorithm as ClassicalAlgorithm)) return false;
  if (value.task !== "classification" && value.task !== "regression") return false;
  return validEncoding(value.encoding) && isObject(value.model) && typeof value.targetColumn === "string";
}
