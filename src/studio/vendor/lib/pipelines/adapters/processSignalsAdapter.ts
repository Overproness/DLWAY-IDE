// Runs a PrepFlow flow of signal steps over a recording too big to hold, one session at a time. PrepFlow and the "Run PrepFlow" step read the whole table into memory, so they stop at a few
// hundred thousand rows; a long recording (see lib/dataHub/streaming/recordingPieces.ts) can hold many millions. Every signal step works inside one session (a filter never runs across two,
// and a session's sample rate is its own), so the table can be cut by session with nothing lost: each session is read through the engine, the flow runs on it alone, and the result is
// written out as a piece of the output table. Nothing holds more than the biggest session (and a batch of finished results waiting to be written).
//
// The flow is an ordinary saved PrepFlow flow. Its one Source stands for the recording that arrives at this step's input, whatever dataset the flow was drawn on, and it may contain only
// signal steps: a step that needs the whole table (a join, a total, a split) would give a different answer on one session than on all of them.

import "@/lib/ml/preprocessing/transforms/index";

import { dataFrameToParquet } from "@/lib/dataHub/engine/dataFrameToParquet";
import { quoteIdent, quoteLiteral } from "@/lib/dataHub/engine/sql";
import type { EngineHandle } from "@/lib/dataHub/engine/types";
import { MANIFEST_KIND, partitionFilePath, partitionReaderSql, registeredPartitionName, type PartitionEntry } from "@/lib/dataHub/partitions/manifest";
import { getBlobByHash, putBlob } from "@/lib/dataHub/storage/opfs";
import { engineResultToDataFrame } from "@/lib/dataHub/transform/loadDatasetSource";
import { appendFrames } from "@/lib/dataHub/streaming/recordingFrame";
import { runGraph, type GraphRunCallbacks } from "@/lib/ml/preprocessing/graph/graphRunner";
import { isSourceNode, type NodeResult } from "@/lib/ml/preprocessing/graph/types";
import type { DataFrame } from "@/lib/ml/preprocessing/types";
import { getDatasetRow, resolveOutputDataset } from "../assets/outputDataset";
import { publishPartitionedVersion } from "../assets/publishPartitionedVersion";
import { registerDatasetVersionTable } from "../assets/registerDatasetVersionTable";
import { resolveDatasetVersion } from "../assets/resolveDatasetVersion";
import { processSignalsAdapterConfigSchema } from "../schemas";
import type { DatasetOutputPolicy, ExecuteContext, ExecuteResult, OperationAdapter, ValidateIssue, ValidateResult } from "../types";
import { loadSavedGraph } from "./prepFlowGraphAdapter";

export interface ProcessSignalsAdapterConfig {
  projectId: string;
  /** A saved PrepFlow flow of signal steps. */
  prepFlowAssetId: string;
  /** The most samples one session may have: a session is read and processed whole. */
  maxSessionRows: number;
  output?: DatasetOutputPolicy;
}

export const DEFAULT_MAX_SESSION_ROWS = 3_000_000;
/** Finished sessions are written out as one piece when they add up to this many rows. */
const PIECE_ROWS = 250_000;

const SESSION = "session";

/** Why a flow cannot be run a session at a time, or null. Exported for the settings form. */
export function signalFlowProblem(projectId: string, prepFlowAssetId: string): string | null {
  const graph = loadSavedGraph(projectId, prepFlowAssetId);
  if (!graph.ok) return graph.message;
  const sources = graph.deserialized.nodes.filter(isSourceNode);
  if (sources.length !== 1) return `The flow "${graph.assetName}" reads ${sources.length === 0 ? "no table" : `${sources.length} tables`}. Process signals needs a flow with one table, the recording.`;
  const outside = graph.deserialized.nodes.filter((n) => n.data.kind === "step" && !n.data.transformId.startsWith("signal-"));
  if (outside.length > 0) {
    const ids = [...new Set(outside.map((n) => (n.data.kind === "step" ? n.data.transformId : "")))].join(", ");
    return `The flow "${graph.assetName}" has steps that need the whole table (${ids}). Process signals runs one session at a time, so it only takes signal steps; use Run PrepFlow for this flow.`;
  }
  return null;
}

export const processSignalsAdapter: OperationAdapter<ProcessSignalsAdapterConfig> = {
  operationId: "data.processSignals",
  operationVersion: 1,
  owningModule: "dataHub",
  inputPorts: [{ name: "data", kind: "Dataset", required: true }],
  outputPorts: [{ name: "output", kind: "Dataset", required: true }],
  requiredCapabilities: ["manualExecution"],
  sideEffects: "writes-artifact",
  capabilities: {
    cancellation: true,
    resume: false,
    batching: true,
    retries: false,
    samplePreview: false,
    deterministicCaching: true,
    fitApplyModes: false,
  },

  async validate(config: ProcessSignalsAdapterConfig): Promise<ValidateResult> {
    const parsed = processSignalsAdapterConfigSchema.safeParse(config);
    if (!parsed.success) return { ok: false, issues: parsed.error.issues.map((issue) => ({ severity: "error" as const, message: issue.message })) };
    const issues: ValidateIssue[] = [];
    const problem = signalFlowProblem(config.projectId, config.prepFlowAssetId);
    if (problem) issues.push({ severity: "error", message: problem });
    if (config.output?.mode === "existing") {
      const target = await getDatasetRow(config.projectId, config.output.datasetId);
      if (!target || target.deletedAt) issues.push({ severity: "error", message: `Output dataset "${config.output.datasetId}" doesn't exist in this project.` });
    }
    return { ok: issues.every((i) => i.severity !== "error"), issues };
  },

  async execute(ctx: ExecuteContext<ProcessSignalsAdapterConfig>): Promise<ExecuteResult> {
    const { config } = ctx;
    const fail = (reason: string): ExecuteResult => ({ ok: false, outputs: {}, diagnostics: [], reason });
    const engine = ctx.runtimeServices?.engine as EngineHandle | undefined;
    if (!engine) return fail("processSignalsAdapter requires ctx.runtimeServices.engine (an EngineHandle).");
    const parsed = processSignalsAdapterConfigSchema.safeParse(config);
    if (!parsed.success) return fail(parsed.error.issues[0].message);

    const problem = signalFlowProblem(config.projectId, config.prepFlowAssetId);
    if (problem) return fail(problem);
    const graph = loadSavedGraph(config.projectId, config.prepFlowAssetId, ctx.pinnedAssets);
    if (!graph.ok) return fail(graph.message);
    const { raw, deserialized } = graph;
    const sourceNode = deserialized.nodes.filter(isSourceNode)[0];

    const input = ctx.inputs.data;
    if (!input?.assetId || !input.versionId) return fail('The "data" input is not connected to a recording.');
    const resolved = await resolveDatasetVersion(config.projectId, input.assetId, { policy: "pinned", versionId: input.versionId });
    if (!resolved.ok) return fail(`The recording can't be read: ${resolved.message}`);

    const tag = `pipe-signals-${ctx.runId}-${ctx.nodeId}`;
    let tableSql: string;
    let columnNames: string[];
    try {
      tableSql = await registerDatasetVersionTable(config.projectId, resolved.version, engine, tag);
      const described = await engine.query(`DESCRIBE SELECT * FROM ${tableSql}`);
      columnNames = described.rows.map((r) => String(r[0]));
    } catch (err) {
      return fail(`The recording can't be read: ${err instanceof Error ? err.message : String(err)}`);
    }
    const hasSession = columnNames.includes(SESSION);
    const order = columnNames.includes("seq") ? ` ORDER BY ${quoteIdent("seq")}` : columnNames.includes("t") ? ` ORDER BY ${quoteIdent("t")}` : "";

    // The sessions and how long each is, before anything is read whole.
    let sessions: { name: string | null; rows: number }[];
    try {
      const counted = hasSession
        ? await engine.query(`SELECT ${quoteIdent(SESSION)}, count(*) FROM ${tableSql} GROUP BY ${quoteIdent(SESSION)} ORDER BY ${quoteIdent(SESSION)}`)
        : await engine.query(`SELECT NULL, count(*) FROM ${tableSql}`);
      sessions = counted.rows.map((r) => ({ name: r[0] === null || r[0] === undefined ? null : String(r[0]), rows: Number(r[1]) }));
    } catch (err) {
      return fail(`The sessions of the recording can't be listed: ${err instanceof Error ? err.message : String(err)}`);
    }
    const tooLong = sessions.find((s) => s.rows > config.maxSessionRows);
    if (tooLong) return fail(`The session ${tooLong.name === null ? "" : `"${tooLong.name}" `}has ${tooLong.rows.toLocaleString()} samples, more than the ${config.maxSessionRows.toLocaleString()} one session may have here. A session is processed whole. Raise the limit if the browser has the memory, or record in shorter sessions.`);
    const totalRows = sessions.reduce((sum, s) => sum + s.rows, 0);

    const partitions: PartitionEntry[] = [];
    let waiting: DataFrame | null = null;
    let processedRows = 0;
    let outputRows = 0;
    const diagnostics: string[] = [];
    const writeWaiting = async (): Promise<void> => {
      if (!waiting || waiting.rowCount === 0) return;
      const parquet = await dataFrameToParquet(engine, waiting);
      const stored = await putBlob(config.projectId, new File([new Uint8Array(parquet.bytes)], "signals.parquet", { type: "application/vnd.apache.parquet" }));
      const key = String(partitions.length + 1).padStart(6, "0");
      partitions.push({ key, path: partitionFilePath(key), rowCount: waiting.rowCount, bytes: stored.size, hash: stored.hash });
      outputRows += waiting.rowCount;
      waiting = null;
    };

    for (const [index, session] of sessions.entries()) {
      if (ctx.cancellationSignal?.aborted) return fail("Cancelled.");
      ctx.onProgress?.(totalRows > 0 ? processedRows / totalRows : null, `Processing session ${index + 1} of ${sessions.length}${session.name ? ` ("${session.name}")` : ""}…`);
      let frame: DataFrame;
      try {
        const where = hasSession && session.name !== null ? ` WHERE ${quoteIdent(SESSION)} = ${quoteLiteral(session.name)}` : "";
        frame = engineResultToDataFrame(await engine.query(`SELECT * FROM ${tableSql}${where}${order}`));
      } catch (err) {
        return fail(`Could not read the session ${session.name ?? ""}: ${err instanceof Error ? err.message : String(err)}`);
      }
      const results: Record<string, NodeResult> = { [sourceNode.id]: { status: "ok", df: frame, log: [] } };
      const callbacks: GraphRunCallbacks = { onNodeResult: (nodeId, result) => void (results[nodeId] = result), onNodeStatus: () => {} };
      try {
        await runGraph(deserialized.nodes, deserialized.edges, results, callbacks, raw.targetColumns);
      } catch (err) {
        return fail(`Session ${session.name ?? ""}: ${err instanceof Error ? err.message : String(err)}`);
      }
      const out = results[raw.outputNodeId];
      if (!out || out.status !== "ok") return fail(`Session ${session.name ?? ""}: ${out?.status === "error" ? out.error : "the flow gave no result"}`);
      for (const line of out.log ?? []) if (diagnostics.length < 20 && /skipp|left out|too short|too few/i.test(line)) diagnostics.push(`${session.name ?? "the recording"}: ${line}`);
      waiting = waiting ? appendFrames(waiting, out.df) : out.df;
      processedRows += session.rows;
      if (waiting.rowCount >= PIECE_ROWS) await writeWaiting();
    }
    await writeWaiting();
    if (partitions.length === 0) return fail("The flow gave no rows for any session: every session was left out. Check that the sessions are long enough for the steps.");

    // The pieces' own column types, for the manifest.
    const registered: string[] = [];
    let columns: { name: string; type: string }[] = [];
    try {
      for (let i = 0; i < partitions.length; i++) {
        const file = await getBlobByHash(config.projectId, partitions[i].hash);
        if (!file) throw new Error(`Piece ${partitions[i].key} was written but cannot be read back.`);
        const name = registeredPartitionName(`__describe_${tag}`, i);
        await engine.registerFile(name, file);
        registered.push(name);
      }
      const described = await engine.query(`DESCRIBE SELECT * FROM ${partitionReaderSql(registered)}`);
      columns = described.rows.map((r) => ({ name: String(r[0]), type: String(r[1]) }));
    } catch (err) {
      return fail(err instanceof Error ? err.message : String(err));
    } finally {
      for (const name of registered) await engine.dropFile(name).catch(() => {});
    }

    let outputDatasetId: string;
    try {
      const inputName = (await getDatasetRow(config.projectId, input.assetId))?.name ?? "recording";
      outputDatasetId = (
        await resolveOutputDataset({
          projectId: config.projectId,
          definitionId: ctx.definitionId,
          nodeId: ctx.nodeId,
          policy: config.output,
          origin: "preprocessing_output",
          defaultName: `${inputName} (processed)`,
          inputDatasetIds: [input.assetId],
          inheritMlSchemaFrom: input.assetId,
        })
      ).datasetId;
    } catch (err) {
      return fail(err instanceof Error ? err.message : String(err));
    }
    const published = await publishPartitionedVersion({
      projectId: config.projectId,
      datasetId: outputDatasetId,
      manifest: { kind: MANIFEST_KIND, version: 1, partitionColumn: null, columns, partitions },
      createdBy: "prepflow",
      label: `${graph.assetName}: ${sessions.length} session${sessions.length === 1 ? "" : "s"}, ${outputRows.toLocaleString()} rows`,
      inputVersionIds: [resolved.version.id],
      commit: { runId: ctx.runId, nodeId: ctx.nodeId, attemptId: ctx.attemptId },
      engine,
    });
    return {
      ok: true,
      outputs: { output: { kind: "Dataset", projectId: config.projectId, assetId: outputDatasetId, versionId: published.id, producedByOperationId: "data.processSignals", completeness: "full" } },
      diagnostics: [`Processed ${sessions.length.toLocaleString()} session${sessions.length === 1 ? "" : "s"} (${totalRows.toLocaleString()} samples) with "${graph.assetName}" into ${outputRows.toLocaleString()} rows in ${partitions.length} piece${partitions.length === 1 ? "" : "s"}.`, ...diagnostics],
    };
  },
};
