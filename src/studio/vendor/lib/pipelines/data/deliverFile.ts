// What a step that pulls a table from outside (a URL, a Kaggle dataset, a database) does once it has it: say "nothing new" when it
// is the same as what the last successful run delivered, or publish it as the next version of the step's dataset — reading a file
// in any format Data Hub reads first, when what it has is a file. Shared by Fetch from URL, Refresh from Kaggle and Refresh from
// database so they behave — and word things — alike.

import "@/lib/dataHub/formats";
import type { EngineHandle } from "@/lib/dataHub/engine/types";
import type { DataFrame } from "@/lib/ml/preprocessing/types";
import { detectFileFormat } from "@/lib/dataHub/formats/detectFile";
import { parseGeoJSON } from "@/lib/dataHub/parse/geojson";
import { parseTopoJSON } from "@/lib/dataHub/parse/topojson";
import { parseKml } from "@/lib/dataHub/parse/kml";
import { dfFromRecords } from "@/lib/ml/preprocessing/types";
import { getFormat } from "@/lib/dataHub/formats/registry";
import { engineResultToDataFrame } from "@/lib/dataHub/transform/loadDatasetSource";
import { getDatasetRow, resolveOutputDataset } from "../assets/outputDataset";
import { publishDataFrameAsVersion } from "../assets/publishDataFrameAsVersion";
import { resolveDatasetVersion } from "../assets/resolveDatasetVersion";
import type { ArtifactReference, DatasetOutputPolicy, ExecuteContext, ExecuteResult, Watermark } from "../types";

/** A table read from outside is held in memory as rows. */
export const MAX_DELIVERED_ROWS = 1_000_000;

export interface DeliveryConfig {
  projectId: string;
  output?: DatasetOutputPolicy;
  /** What to do when nothing changed since the last successful run: end without an output (the default), or hand on the version it delivered then. */
  whenUnchanged?: "skip" | "pass";
}

/** Nothing is new since the last successful run: end without an output, or hand on the version delivered then. */
export async function deliverUnchanged(
  ctx: ExecuteContext<DeliveryConfig>,
  input: { operationId: string; /** A host name, or "Kaggle owner/dataset" — how the messages name the source. */ source: string; mark: Watermark; /** How big what was checked is, when it was downloaded. */ bytes?: number },
): Promise<ExecuteResult> {
  const { config } = ctx;
  const { mark, source } = input;
  if (config.whenUnchanged === "pass" && mark.datasetId && mark.versionId) {
    const kept = await resolveDatasetVersion(config.projectId, mark.datasetId, { policy: "pinned", versionId: mark.versionId });
    if (kept.ok) {
      const output: ArtifactReference = { kind: "Dataset", projectId: config.projectId, assetId: mark.datasetId, versionId: mark.versionId, producedByOperationId: input.operationId, completeness: "full", label: `unchanged · v${kept.version.versionNumber}` };
      const note = `${source} hasn't changed since the last successful run, handing on v${kept.version.versionNumber}.`;
      return { ok: true, outputs: { output }, diagnostics: [note], note, watermark: mark };
    }
  }
  return { ok: true, outputs: {}, diagnostics: [], note: `${source} hasn't changed since the last successful run${input.bytes !== undefined ? ` (${input.bytes.toLocaleString()} bytes)` : ""}.`, watermark: mark };
}

export interface DeliveredFile {
  bytes: Uint8Array;
  fileName: string;
  contentType: string;
}

/** Reads the file as a table and publishes it as the next version of the step's output dataset. */
export async function deliverFile(
  ctx: ExecuteContext<DeliveryConfig>,
  input: {
    operationId: string;
    source: string;
    /** The version's label, e.g. "Fetched from example.com". */
    versionLabel: string;
    file: DeliveredFile;
    /** Why this is a delivery: the note starts with it ("First fetch", "Settings changed", "The file changed"). */
    why: string;
    /** What the watermark records besides where the data went (the settings' signature, what identifies this content). */
    watermark: Pick<Watermark, "signature" | "contentHash" | "upstream" | "position">;
  },
): Promise<ExecuteResult> {
  const fail = (reason: string): ExecuteResult => ({ ok: false, outputs: {}, diagnostics: [], reason });
  const engine = ctx.runtimeServices?.engine as EngineHandle | undefined;
  if (!engine) return fail(`${input.operationId} requires ctx.runtimeServices.engine (an EngineHandle).`);
  const { bytes, fileName, contentType } = input.file;

  const file = new File([bytes as BlobPart], fileName, { type: contentType });
  const format = getFormat((await detectFileFormat(file)).formatId);
  // A map file (GeoJSON, TopoJSON, KML) is a table of its features: a column for each property and a geometry column.
  if (format && !format.duckdbReader && (format.id === "geojson" || format.id === "topojson" || format.id === "kml")) {
    let df: DataFrame;
    try {
      const text = await file.text();
      const parsed = format.id === "geojson" ? parseGeoJSON(text) : format.id === "topojson" ? parseTopoJSON(text) : parseKml(text);
      df = dfFromRecords(parsed.rows.map((row) => Object.fromEntries(parsed.headers.map((h, i) => [h, row[i]]))));
    } catch (err) {
      return fail(`"${fileName}" couldn't be read as a table: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (df.rowCount === 0) return fail(`"${fileName}" has no rows.`);
    if (df.rowCount > MAX_DELIVERED_ROWS) return fail(`"${fileName}" has ${df.rowCount.toLocaleString()} rows; reading a file in the browser is limited to ${MAX_DELIVERED_ROWS.toLocaleString()}.`);
    return deliverFrame(ctx, { operationId: input.operationId, source: input.source, versionLabel: input.versionLabel, df, defaultName: fileName, detail: `${bytes.length.toLocaleString()} bytes, ${format.label}`, why: input.why, watermark: input.watermark });
  }
  if (!format?.duckdbReader) return fail(`This pipeline can't read "${fileName}"${format ? ` (${format.label})` : ""}: only table formats such as CSV, JSON, Parquet or Excel work here.`);
  const registered = `pipe-fetch-${ctx.runId}-${ctx.nodeId}`;
  let df;
  try {
    await engine.registerFile(registered, file);
    df = engineResultToDataFrame(await engine.query(`SELECT * FROM ${format.duckdbReader(registered)}`));
  } catch (err) {
    return fail(`"${fileName}" couldn't be read as a table: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    await engine.dropFile(registered).catch(() => {});
  }
  if (df.rowCount === 0) return fail(`"${fileName}" has no rows.`);
  if (df.rowCount > MAX_DELIVERED_ROWS) return fail(`"${fileName}" has ${df.rowCount.toLocaleString()} rows; reading a file in the browser is limited to ${MAX_DELIVERED_ROWS.toLocaleString()}.`);

  return deliverFrame(ctx, { operationId: input.operationId, source: input.source, versionLabel: input.versionLabel, df, defaultName: fileName, detail: `${bytes.length.toLocaleString()} bytes`, why: input.why, watermark: input.watermark });
}

/** Publishes a table that is already rows and columns as the next version of the step's output dataset. */
export async function deliverFrame(
  ctx: ExecuteContext<DeliveryConfig>,
  input: {
    operationId: string;
    source: string;
    versionLabel: string;
    df: DataFrame;
    /** The dataset's name when the step has to make one. */
    defaultName: string;
    /** What the note says about the size of what was read, in brackets after the source: "12,345 bytes". */
    detail?: string;
    why: string;
    watermark: Pick<Watermark, "signature" | "contentHash" | "upstream" | "position">;
    /** Extra lines for the run's notes, after the one that says what was published (how the rows were read, what to watch for). */
    diagnostics?: string[];
    /** "full" (the default) when these rows are the whole table; "unknown" for a part of it — only what changed — so nothing that needs the whole table (deleting what is missing) trusts it. */
    completeness?: "full" | "unknown";
  },
): Promise<ExecuteResult> {
  const { config } = ctx;
  const fail = (reason: string): ExecuteResult => ({ ok: false, outputs: {}, diagnostics: [], reason });
  const { df } = input;
  const fileName = input.defaultName;

  let datasetId: string;
  try {
    const resolved = await resolveOutputDataset({
      projectId: config.projectId,
      definitionId: ctx.definitionId,
      nodeId: ctx.nodeId,
      policy: config.output,
      origin: "transform",
      defaultName: fileName,
      inputDatasetIds: [],
    });
    datasetId = resolved.datasetId;
  } catch (err) {
    return fail(err instanceof Error ? err.message : String(err));
  }
  const version = await publishDataFrameAsVersion({
    projectId: config.projectId,
    commit: { runId: ctx.runId, nodeId: ctx.nodeId, attemptId: ctx.attemptId },
    engine: ctx.runtimeServices?.engine as EngineHandle | undefined,
    datasetId,
    df,
    createdBy: "transform",
    label: input.versionLabel,
  });
  const name = (await getDatasetRow(config.projectId, datasetId))?.name ?? fileName;
  const output: ArtifactReference = {
    kind: "Dataset",
    projectId: config.projectId,
    assetId: datasetId,
    versionId: version.id,
    producedByOperationId: input.operationId,
    completeness: input.completeness ?? "full",
    label: `${df.rowCount} rows · ${df.columns.length} columns`,
  };
  const note = `${input.why}: ${df.rowCount.toLocaleString()} rows × ${df.columns.length} columns from ${input.source}${input.detail ? ` (${input.detail})` : ""}: ${name} is now at v${version.versionNumber}.`;
  return { ok: true, outputs: { output }, diagnostics: [note, ...(input.diagnostics ?? [])], note, watermark: { ...input.watermark, datasetId, versionId: version.id, versionNumber: version.versionNumber, rows: df.rowCount } };
}
