// Read file: a table from a file in the project folder (CSV, TSV, JSON, newline-delimited JSON or Parquet), published as a dataset. With the "new file" trigger it is how a pipeline picks up the file that arrived: the trigger puts the
// file's path in a parameter and this step reads the path from that parameter. The file is read by the query engine, so the rows never become JavaScript values.
import type { EngineHandle } from "@/lib/dataHub/engine/types";
import { quoteLiteral } from "@/lib/dataHub/engine/sql";
import { resolveOutputDataset } from "../assets/outputDataset";
import { publishQueryAsVersion } from "../assets/publishQueryAsVersion";
import { parseFolderPath } from "../portability/folderPath";
import { accessProjectFolder, describeFolderError, readBytesFrom } from "../portability/projectFolder";
import { readFolderFileAdapterConfigSchema } from "../schemas";
import type { ArtifactReference, DatasetOutputPolicy, ExecuteContext, ExecuteResult, OperationAdapter, ValidateResult } from "../types";

export type FolderFileFormat = "auto" | "csv" | "tsv" | "json" | "ndjson" | "parquet";

export interface ReadFolderFileConfig {
  projectId: string;
  /** The file, inside the project folder: incoming/orders.csv. */
  path: string;
  format: FolderFileFormat;
  output?: DatasetOutputPolicy;
}

export function formatOfPath(path: string, format: FolderFileFormat): Exclude<FolderFileFormat, "auto"> | null {
  if (format !== "auto") return format;
  const ext = /\.([A-Za-z0-9]+)$/.exec(path)?.[1]?.toLowerCase();
  if (ext === "csv" || ext === "txt") return "csv";
  if (ext === "tsv") return "tsv";
  if (ext === "json") return "json";
  if (ext === "ndjson" || ext === "jsonl") return "ndjson";
  if (ext === "parquet") return "parquet";
  return null;
}

const READER: Record<Exclude<FolderFileFormat, "auto">, (file: string) => string> = {
  csv: (f) => `read_csv_auto(${quoteLiteral(f)})`,
  tsv: (f) => `read_csv_auto(${quoteLiteral(f)}, delim='\t')`,
  json: (f) => `read_json_auto(${quoteLiteral(f)}, format='array')`,
  ndjson: (f) => `read_json_auto(${quoteLiteral(f)}, format='newline_delimited')`,
  parquet: (f) => `read_parquet(${quoteLiteral(f)})`,
};

export const readFolderFileAdapter: OperationAdapter<ReadFolderFileConfig> = {
  operationId: "files.readFromFolder",
  operationVersion: 1,
  owningModule: "files",
  inputPorts: [{ name: "after", kind: "Any", required: false }],
  outputPorts: [{ name: "output", kind: "Dataset", required: true }],
  requiredCapabilities: ["manualExecution"],
  sideEffects: "writes-artifact",
  capabilities: { cancellation: false, resume: false, batching: false, retries: false, samplePreview: false, deterministicCaching: false, fitApplyModes: false },

  async validate(config: ReadFolderFileConfig): Promise<ValidateResult> {
    const parsed = readFolderFileAdapterConfigSchema.safeParse(config);
    if (!parsed.success) return { ok: false, issues: parsed.error.issues.map((issue) => ({ severity: "error" as const, message: issue.message })) };
    const parts = config.path.split(/[\\/]+/).filter(Boolean);
    const folder = parseFolderPath(parts.slice(0, -1).join("/"));
    if (!folder.ok) return { ok: false, issues: [{ severity: "error", message: folder.message }] };
    if (!formatOfPath(config.path, config.format)) return { ok: false, issues: [{ severity: "error", message: "Choose the kind of file: CSV, TSV, JSON, newline-delimited JSON or Parquet (it can't be told from the name)." }] };
    return { ok: true, issues: [] };
  },

  async execute(ctx: ExecuteContext<ReadFolderFileConfig>): Promise<ExecuteResult> {
    const { config } = ctx;
    const fail = (reason: string): ExecuteResult => ({ ok: false, outputs: {}, diagnostics: [], reason });
    const engine = ctx.runtimeServices?.engine as EngineHandle | undefined;
    if (!engine) return fail("readFolderFileAdapter requires ctx.runtimeServices.engine (an EngineHandle).");
    const parts = config.path.split(/[\\/]+/).filter(Boolean);
    const fileName = parts.pop();
    const folder = parseFolderPath(parts.join("/"));
    if (!fileName || !folder.ok) return fail(folder.ok ? "Give the path of a file." : folder.message);
    const format = formatOfPath(config.path, config.format);
    if (!format) return fail("Choose the kind of file; it can't be told from its name.");

    const access = await accessProjectFolder(config.projectId, { prompt: false });
    if (!access.ok) return fail(access.reason);
    let bytes: Uint8Array | null;
    try {
      bytes = await readBytesFrom(access.root, folder.segments, fileName);
    } catch (err) {
      return fail(describeFolderError(err));
    }
    if (!bytes) return fail(`There is no file ${config.path} in the project folder.`);
    if (bytes.length === 0) return fail(`${config.path} is empty.`);

    const registered = `pipe-readfile-${ctx.runId}-${ctx.nodeId}-${ctx.attemptId.replace(/[^A-Za-z0-9]/g, "")}.${format === "tsv" ? "csv" : format === "ndjson" ? "json" : format}`;
    await engine.registerFile(registered, new File([new Uint8Array(bytes)], registered));
    try {
      let datasetId: string;
      try {
        datasetId = (await resolveOutputDataset({ projectId: config.projectId, definitionId: ctx.definitionId, nodeId: ctx.nodeId, policy: config.output, origin: "data_hub", defaultName: fileName.replace(/\.[^.]+$/, "") || "File", inputDatasetIds: [] })).datasetId;
      } catch (err) {
        return fail(err instanceof Error ? err.message : String(err));
      }
      let published;
      try {
        published = await publishQueryAsVersion({
          projectId: config.projectId,
          engine,
          datasetId,
          selectSql: `SELECT * FROM ${READER[format](registered)}`,
          createdBy: "import",
          label: `From ${config.path}`,
          commit: { runId: ctx.runId, nodeId: ctx.nodeId, attemptId: ctx.attemptId },
        });
      } catch (err) {
        return fail(`${config.path} could not be read as ${format.toUpperCase()}: ${err instanceof Error ? err.message : String(err)}`);
      }
      if (!published.ok) return fail(published.reason === "empty" ? `${config.path} has no rows.` : "The file has more rows than a step may publish.");
      const output: ArtifactReference = { kind: "Dataset", projectId: config.projectId, assetId: datasetId, versionId: published.version.id, producedByOperationId: "files.readFromFolder", completeness: "full", label: `${published.rowCount.toLocaleString()} rows · ${published.columns.length} columns` };
      const note = `Read ${published.rowCount.toLocaleString()} rows × ${published.columns.length} columns from ${config.path}.`;
      return { ok: true, outputs: { output }, diagnostics: [note], note };
    } finally {
      await engine.dropFile(registered).catch(() => {});
    }
  },
};
