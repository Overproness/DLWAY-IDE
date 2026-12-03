// Loop: run another published pipeline over and over, and collect what each pass made into one table. The passes can be
//   • a count (pass 1 … N, the number handed to a parameter),
//   • a list of values (one pass for each, the value handed to a parameter),
//   • the columns of the table wired in (all, the numeric ones or the text ones; the column's name handed to a parameter) — "one outlier check for each column",
//   • the groups of a column (one pass for each distinct value, which gets only that group's rows — a batch macro),
//   • chunks of N rows (each pass gets the next N rows — the same result as running them all at once when the pipeline works row by row),
//   • a repeat: the result of a pass becomes the input of the next, until a pass gives no rows, gives as many rows as the one before, or a formula over the pass says to stop — a loop with a condition, or a recursion
//     such as walking a hierarchy one level at a time.
// What a pass gets is handed to the parameters of the pipeline it runs (named here): the item, the pass number, and for passes that work on rows the dataset and the version of those rows. Several passes can go at
// the same time. The collector joins the passes' tables (with the pass number added as a column, and the item if wanted) or keeps only the last. A nested pipeline is an ordinary run of that pipeline with its own history; this step runs
// inside the coordinator, so waiting for passes never holds one of the few job slots the passes need.
import type { EngineHandle } from "@/lib/dataHub/engine/types";
import { quoteIdent, quoteLiteral } from "@/lib/dataHub/engine/sql";
import { resolveOutputDataset } from "../assets/outputDataset";
import { publishQueryAsVersion } from "../assets/publishQueryAsVersion";
import { registerDatasetVersionTable } from "../assets/registerDatasetVersionTable";
import { resolveDatasetVersion } from "../assets/resolveDatasetVersion";
import { loopAdapterConfigSchema } from "../schemas";
import { evaluateVariable } from "../variables";
import { recordLineage } from "@/lib/project-store";
import { MAX_NESTING_DEPTH, nestedTriggerOf } from "./runPipelineAdapter";
import type { ArtifactReference, DatasetOutputPolicy, ExecuteContext, ExecuteResult, OperationAdapter, ParameterValue, PipelineRun, ValidateContext, ValidateResult } from "../types";

export type LoopMode = "count" | "values" | "columns" | "groups" | "chunks" | "repeat";

export interface LoopConfig {
  projectId: string;
  /** The pipeline run on each pass: its published version. */
  pipelineId: string;
  /** The version to run. Left out, the newest published; set, that one, until the step is updated (lib/pipelines/components.ts). */
  linkedRevisionId?: string;
  mode: LoopMode;
  count?: number;
  values?: string[];
  columnKind?: "all" | "numeric" | "text";
  groupColumn?: string;
  chunkRows?: number;
  /** For a repeat: the most passes (default 25). */
  maxPasses?: number;
  /** For a repeat: when to stop. "noRows": a pass gave no rows. "sameRowCount": it gave as many as the one before. "condition": the formula is true (fields: pass, rows, and the columns of the first row). */
  stopWhen?: "noRows" | "sameRowCount" | "condition";
  stopCondition?: string;
  /** The parameters of the pipeline that take what a pass gets. */
  itemParameter?: string;
  indexParameter?: string;
  datasetParameter?: string;
  versionParameter?: string;
  /** Values for its other parameters. */
  parameterValues?: Record<string, ParameterValue>;
  /** Which of its steps' tables each pass hands back. */
  resultStepId: string;
  resultPort: string;
  collect: "concatenate" | "last";
  /** The column that says which pass a row came from (default "iteration"; empty for none), and one that holds the pass's item. */
  iterationColumn?: string;
  itemColumn?: string;
  /** Passes at the same time, 1 to 3. */
  parallel?: number;
  /** A pass that fails stops the loop (the default) or is left out, with a warning. */
  onPassFailure?: "stop" | "skip";
  output?: DatasetOutputPolicy;
}

export const MAX_PASSES = 200;
const DEFAULT_REPEAT_PASSES = 25;
const NUMERIC = /^(TINYINT|SMALLINT|INTEGER|BIGINT|HUGEINT|UTINYINT|USMALLINT|UINTEGER|UBIGINT|FLOAT|DOUBLE|DECIMAL|REAL|INT|INT\d+)/i;

interface Pass {
  index: number;
  item: ParameterValue | null;
  rows?: { datasetId: string; versionId: string };
}

type Result<T> = { ok: true; value: T } | { ok: false; message: string };

/** A connection to the engine that drops the files registered through it when it is let go. */
async function withEngine<T>(open: (() => Promise<EngineHandle>) | undefined, work: (engine: EngineHandle) => Promise<T>): Promise<T> {
  if (!open) throw new Error("The loop needs the query engine, which isn't available here.");
  const engine = await open();
  const names = new Set<string>();
  const tracked: EngineHandle = {
    ...engine,
    registerFile: async (name, file) => {
      await engine.registerFile(name, file);
      names.add(name);
    },
    registerFileURL: async (name, url) => {
      await engine.registerFileURL(name, url);
      names.add(name);
    },
    dropFile: async (name) => {
      await engine.dropFile(name);
      names.delete(name);
    },
  };
  try {
    return await work(tracked);
  } finally {
    for (const name of names) await engine.dropFile(name).catch(() => {});
    await engine.close();
  }
}

export const loopAdapter: OperationAdapter<LoopConfig> = {
  operationId: "control.loop",
  operationVersion: 1,
  owningModule: "control",
  inputPorts: [{ name: "data", kind: "Dataset", required: false }],
  outputPorts: [{ name: "result", kind: "Dataset", required: true }],
  requiredCapabilities: ["manualExecution"],
  sideEffects: "writes-artifact",
  usesEngine: false,
  control: { role: "subrun" },
  capabilities: { cancellation: false, resume: false, batching: false, retries: false, samplePreview: false, deterministicCaching: false, fitApplyModes: false },

  async validate(config: LoopConfig, context?: ValidateContext): Promise<ValidateResult> {
    const parsed = loopAdapterConfigSchema.safeParse(config);
    if (!parsed.success) return { ok: false, issues: parsed.error.issues.map((issue) => ({ severity: "error" as const, message: issue.message })) };
    const issues: ValidateResult["issues"] = [];
    const needsTable = ["columns", "groups", "chunks", "repeat"].includes(config.mode);
    if (needsTable && context && !context.connectedInputPorts.includes("data")) {
      issues.push({ severity: "error", message: `A loop over ${config.mode === "columns" ? "the columns of a table" : config.mode === "groups" ? "the groups of a table" : config.mode === "chunks" ? "chunks of a table" : "a repeat"} needs the table connected to its input.`, portName: "data" });
    }
    const { getDefinition, getRevision } = await import("../definitions/revisionStore");
    const child = await getDefinition(config.pipelineId);
    if (!child || child.projectId !== config.projectId) return { ok: false, issues: [...issues, { severity: "error", message: `The pipeline "${config.pipelineId}" isn't in this project, pick another in the step's settings.` }] };
    if (!child.publishedRevisionId) return { ok: false, issues: [...issues, { severity: "error", message: `"${child.name}" has no published version. Publish it first; a loop always runs a published version.` }] };
    const revision = await getRevision(config.linkedRevisionId ?? child.publishedRevisionId);
    if (!revision || revision.definitionId !== child.id) return { ok: false, issues: [...issues, { severity: "error", message: config.linkedRevisionId ? `The version of "${child.name}" this step is linked to is missing, update the step to the newest version.` : `"${child.name}"'s published version is missing.` }] };
    const names = new Set((revision.parameterSchema ?? []).map((p) => p.name));
    for (const [what, name] of [["item", config.itemParameter], ["pass number", config.indexParameter], ["rows' dataset", config.datasetParameter], ["rows' version", config.versionParameter]] as const) {
      if (name && !names.has(name)) issues.push({ severity: "error", message: `"${child.name}" has no parameter "${name}" to take the ${what}${names.size > 0 ? ` (it has: ${[...names].join(", ")})` : ""}.` });
    }
    for (const name of Object.keys(config.parameterValues ?? {})) if (!names.has(name)) issues.push({ severity: "error", message: `"${child.name}" has no parameter "${name}".` });
    if (["groups", "chunks", "repeat"].includes(config.mode) && (!config.datasetParameter || !config.versionParameter)) {
      issues.push({ severity: "error", message: "Name the two parameters that take a pass's rows: one for the dataset and one for its version (the pipeline's read step is bound to them)." });
    }
    const node = revision.nodes.find((n) => n.id === config.resultStepId);
    if (!node) issues.push({ severity: "error", message: `"${child.name}" has no step "${config.resultStepId}", pick the result again.` });
    return { ok: !issues.some((i) => i.severity === "error"), issues };
  },

  async execute(ctx: ExecuteContext<LoopConfig>): Promise<ExecuteResult> {
    const { config } = ctx;
    const fail = (reason: string): ExecuteResult => ({ ok: false, outputs: {}, diagnostics: [], reason });
    const [{ getDefinition }, coordinator, runsStore] = await Promise.all([import("../definitions/revisionStore"), import("../runtime/coordinator"), import("../runs/store")]);
    const openEngine = ctx.runtimeServices?.openEngine as (() => Promise<EngineHandle>) | undefined;

    const child = await getDefinition(config.pipelineId);
    if (!child || child.projectId !== config.projectId) return fail(`The pipeline "${config.pipelineId}" isn't in this project any more (it may have been deleted), pick another in the step's settings.`);
    if (!child.publishedRevisionId) return fail(`"${child.name}" has no published version. Publish it first; a loop always runs a published version.`);
    const parent = await getDefinition(ctx.definitionId);
    const ancestors = [...(nestedTriggerOf(await runsStore.getRun(ctx.runId))?.ancestors ?? []), ctx.definitionId];
    if (ancestors.includes(child.id)) return fail(`"${child.name}" is already running this pipeline, so a loop here can't run it, a pipeline can't run itself, directly or through others.`);
    if (ancestors.length >= MAX_NESTING_DEPTH) return fail(`Pipelines can be nested at most ${MAX_NESTING_DEPTH} deep, and this one is already ${ancestors.length} deep.`);
    const label = `"${child.name}"`;
    const input = ctx.inputs.data;
    const signal = ctx.cancellationSignal;

    // The passes: what each one gets.
    const chunkDataset = async (): Promise<Result<string>> => {
      try {
        const made = await resolveOutputDataset({ projectId: config.projectId, definitionId: ctx.definitionId, nodeId: `${ctx.nodeId}~rows`, policy: { mode: "dedicated", name: `${child.name}: loop rows` }, origin: "transform", defaultName: `${child.name}: loop rows`, inputDatasetIds: [] });
        return { ok: true, value: made.datasetId };
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : String(err) };
      }
    };
    let passes: Pass[] = [];
    const sourceTable = async (engine: EngineHandle): Promise<Result<{ table: string; versionId: string; datasetId: string }>> => {
      if (!input?.assetId || !input.versionId) return { ok: false, message: "The table to loop over isn't connected to a step that produced a dataset." };
      const resolved = await resolveDatasetVersion(config.projectId, input.assetId, { policy: "pinned", versionId: input.versionId });
      if (!resolved.ok) return { ok: false, message: resolved.message };
      try {
        return { ok: true, value: { table: await registerDatasetVersionTable(config.projectId, resolved.version, engine, `pipe-loop-${ctx.runId}-${ctx.nodeId}-src`), versionId: resolved.version.id, datasetId: input.assetId } };
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : String(err) };
      }
    };

    try {
      if (config.mode === "count") {
        const n = Math.min(MAX_PASSES, Math.max(1, Math.floor(config.count ?? 1)));
        passes = Array.from({ length: n }, (_, i) => ({ index: i + 1, item: i + 1 }));
      } else if (config.mode === "values") {
        passes = (config.values ?? []).slice(0, MAX_PASSES).map((v, i) => ({ index: i + 1, item: v }));
      } else if (config.mode === "columns") {
        passes = await withEngine(openEngine, async (engine) => {
          const src = await sourceTable(engine);
          if (!src.ok) throw new Error(src.message);
          const described = await engine.query(`SELECT * FROM ${src.value.table} LIMIT 0`);
          const wanted = described.columns.filter((c) => (config.columnKind === "numeric" ? NUMERIC.test(c.type) : config.columnKind === "text" ? !NUMERIC.test(c.type) : true));
          return wanted.slice(0, MAX_PASSES).map((c, i) => ({ index: i + 1, item: c.name }));
        });
      } else if (config.mode === "groups" || config.mode === "chunks") {
        const datasetResult = await chunkDataset();
        if (!datasetResult.ok) return fail(datasetResult.message);
        const datasetId = datasetResult.value;
        passes = await withEngine(openEngine, async (engine) => {
          const src = await sourceTable(engine);
          if (!src.ok) throw new Error(src.message);
          const out: Pass[] = [];
          const publishRows = async (index: number, item: ParameterValue | null, select: string): Promise<void> => {
            const published = await publishQueryAsVersion({
              projectId: config.projectId,
              engine,
              datasetId,
              selectSql: select,
              createdBy: "transform",
              label: `Loop pass ${index}`,
              inputVersionIds: [src.value.versionId],
              commit: { runId: ctx.runId, nodeId: `${ctx.nodeId}~pass${index}`, attemptId: ctx.attemptId },
            });
            if (!published.ok) throw new Error(published.reason === "empty" ? `Pass ${index} would have no rows.` : "A pass would have too many rows.");
            out.push({ index, item, rows: { datasetId, versionId: published.version.id } });
          };
          if (config.mode === "groups") {
            const column = quoteIdent(config.groupColumn ?? "");
            const found = await engine.query(`SELECT DISTINCT ${column} AS v FROM ${src.value.table} ORDER BY 1 LIMIT ${MAX_PASSES + 1}`);
            if (found.rows.length > MAX_PASSES) throw new Error(`"${config.groupColumn}" has more than ${MAX_PASSES} different values, which is more passes than a loop makes.`);
            let index = 0;
            for (const row of found.rows) {
              index++;
              const v = row[0];
              const where = v === null || v === undefined ? `${column} IS NULL` : `CAST(${column} AS VARCHAR) = ${quoteLiteral(String(v instanceof Date ? v.toISOString() : v))}`;
              const item: ParameterValue = v === null || v === undefined ? "" : typeof v === "number" || typeof v === "string" || typeof v === "boolean" ? v : typeof v === "bigint" ? Number(v) : v instanceof Date ? v.toISOString().slice(0, 10) : String(v);
              await publishRows(index, item, `SELECT * FROM ${src.value.table} WHERE ${where}`);
            }
          } else {
            const size = Math.max(1, Math.floor(config.chunkRows ?? 1000));
            const total = Number((await engine.query(`SELECT count(*) FROM ${src.value.table}`)).rows[0][0]);
            const count = Math.ceil(total / size);
            if (count > MAX_PASSES) throw new Error(`${total.toLocaleString()} rows in chunks of ${size.toLocaleString()} is ${count} passes, more than the ${MAX_PASSES} a loop makes. Use bigger chunks.`);
            for (let i = 0; i < count; i++) await publishRows(i + 1, i + 1, `SELECT * FROM ${src.value.table} LIMIT ${size} OFFSET ${i * size}`);
          }
          return out;
        });
      }
    } catch (err) {
      return fail(err instanceof Error ? err.message : String(err));
    }

    // Running one pass: the pipeline, with what the pass gets in its parameters.
    const runPass = async (pass: Pass): Promise<Result<{ ref: ArtifactReference; run: PipelineRun }>> => {
      const values: Record<string, ParameterValue> = { ...(config.parameterValues ?? {}) };
      if (config.itemParameter && pass.item !== null) values[config.itemParameter] = pass.item;
      if (config.indexParameter) values[config.indexParameter] = pass.index;
      if (pass.rows) {
        if (config.datasetParameter) values[config.datasetParameter] = pass.rows.datasetId;
        if (config.versionParameter) values[config.versionParameter] = pass.rows.versionId;
      }
      const started = await coordinator.startRun({
        projectId: config.projectId,
        revisionId: config.linkedRevisionId ?? child.publishedRevisionId!,
        parameterValues: values,
        triggerContext: { kind: "nested", parentRunId: ctx.runId, parentNodeId: ctx.nodeId, parentName: parent?.name, ancestors },
      });
      if (!started.ok) return { ok: false, message: `${label} could not start for pass ${pass.index}: ${started.issues.map((issue) => issue.message).join(" ")}` };
      const cancelNested = () => coordinator.cancelRun(started.runId);
      signal?.addEventListener("abort", cancelNested);
      if (signal?.aborted) cancelNested();
      let finished: PipelineRun;
      try {
        finished = await coordinator.awaitRunTerminal(started.runId);
      } finally {
        signal?.removeEventListener("abort", cancelNested);
      }
      const summary = finished.failureSummary ? `: ${finished.failureSummary}` : "";
      if (finished.status !== "succeeded" && finished.status !== "succeeded_with_warnings") return { ok: false, message: `Pass ${pass.index} of ${label} ${finished.status.replace(/_/g, " ")}${summary}` };
      const ref = (await runsStore.getNodeRuns(finished.id)).find((n) => n.nodeId === config.resultStepId)?.outputsByPort?.[config.resultPort];
      if (!ref?.assetId || !ref.versionId) return { ok: false, message: `Pass ${pass.index} of ${label} finished, but step "${config.resultStepId}" produced no "${config.resultPort}" table (it may have been skipped).` };
      return { ok: true, value: { ref, run: finished } };
    };

    const results: { pass: Pass; ref: ArtifactReference }[] = [];
    const warnings: string[] = [];
    const skipFailures = config.onPassFailure === "skip";
    const handle = (pass: Pass, outcome: Result<{ ref: ArtifactReference }>): string | null => {
      if (outcome.ok) {
        results.push({ pass, ref: outcome.value.ref });
        return null;
      }
      if (skipFailures) {
        warnings.push(outcome.message);
        return null;
      }
      return outcome.message;
    };

    if (config.mode === "repeat") {
      // Each pass works on what the one before made; the first works on the table wired in.
      if (!input?.assetId || !input.versionId) return fail("A repeat starts from a table, connect it to this step's input.");
      let current = { datasetId: input.assetId, versionId: input.versionId };
      let previousRows: number | null = null;
      const limit = Math.min(MAX_PASSES, Math.max(1, Math.floor(config.maxPasses ?? DEFAULT_REPEAT_PASSES)));
      let stopped = "";
      for (let index = 1; index <= limit; index++) {
        if (signal?.aborted) return fail("Cancelled.");
        const pass: Pass = { index, item: index, rows: current };
        const outcome = await runPass(pass);
        const problem = handle(pass, outcome);
        if (problem) return fail(problem);
        if (!outcome.ok) break; // a pass left out ends a repeat: there is nothing to go on from
        const ref = outcome.value.ref;
        current = { datasetId: ref.assetId!, versionId: ref.versionId! };
        const version = await resolveDatasetVersion(config.projectId, ref.assetId!, { policy: "pinned", versionId: ref.versionId! });
        const rows = version.ok ? version.version.stats.rowCount : undefined;
        if (typeof rows !== "number") return fail(`The table pass ${index} made has no row count to decide whether to go on.`);
        if ((config.stopWhen ?? "noRows") === "noRows" && rows === 0) { stopped = `pass ${index} gave no rows`; break; }
        if (config.stopWhen === "sameRowCount" && previousRows !== null && rows === previousRows) { stopped = `pass ${index} gave as many rows (${rows.toLocaleString()}) as the pass before`; break; }
        if (config.stopWhen === "condition" && config.stopCondition) {
          let first: Record<string, unknown> = {};
          if (version.ok && rows > 0) {
            first = await withEngine(openEngine, async (engine) => {
              const table = await registerDatasetVersionTable(config.projectId, version.version, engine, `pipe-loop-${ctx.runId}-${ctx.nodeId}-last${index}`);
              const row = await engine.query(`SELECT * FROM ${table} LIMIT 1`);
              return Object.fromEntries(row.columns.map((c, i) => [c.name, typeof row.rows[0][i] === "bigint" ? Number(row.rows[0][i]) : row.rows[0][i]]));
            });
          }
          const decided = evaluateVariable(config.stopCondition, { ...first, pass: index, rows });
          if (!decided.ok) return fail(`The condition to stop could not be worked out after pass ${index}: ${decided.message}`);
          if (decided.value === true || (typeof decided.value === "number" && decided.value !== 0)) { stopped = `"${config.stopCondition}" was true after pass ${index}`; break; }
        }
        previousRows = rows;
        if (index === limit) warnings.push(`Stopped after ${limit} passes, the most this loop makes, without the stopping condition being met.`);
      }
      if (stopped) ctx.onLog?.("info", `Stopped: ${stopped}.`);
    } else {
      if (passes.length === 0) return fail("The loop has nothing to go over: no passes.");
      const parallel = Math.max(1, Math.min(3, Math.floor(config.parallel ?? 1)));
      // The first pass goes alone (it may create the datasets the pipeline writes to); the rest go several at a time.
      const first = passes[0];
      const firstOutcome = await runPass(first);
      const firstProblem = handle(first, firstOutcome);
      if (firstProblem) return fail(firstProblem);
      for (let at = 1; at < passes.length; at += parallel) {
        if (signal?.aborted) return fail("Cancelled.");
        const batch = passes.slice(at, at + parallel);
        const outcomes = await Promise.all(batch.map((pass) => runPass(pass)));
        for (let i = 0; i < batch.length; i++) {
          const problem = handle(batch[i], outcomes[i]);
          if (problem) return fail(problem);
        }
      }
    }

    if (results.length === 0) return fail(`No pass of ${label} made a table.`);
    results.sort((a, b) => a.pass.index - b.pass.index);

    // Collecting: the last pass's table as it is, or all of them joined with the pass number added.
    const last = results[results.length - 1];
    const passesNote = `${results.length} pass${results.length === 1 ? "" : "es"} of ${label}`;
    if (config.collect === "last") {
      const note = `Ran ${passesNote}; the table of the last one is the result.`;
      return { ok: true, outputs: { result: { ...last.ref, label: last.ref.label ?? "the last pass" } }, diagnostics: [note], note, ...(warnings.length > 0 ? { warnings } : {}) };
    }
    let combined: ArtifactReference;
    try {
      combined = await withEngine(openEngine, async (engine) => {
        const selects: string[] = [];
        const versionIds: string[] = [];
        const inputNames = await Promise.all(
          results.map(async ({ pass, ref }) => {
            const resolved = await resolveDatasetVersion(config.projectId, ref.assetId!, { policy: "pinned", versionId: ref.versionId! });
            if (!resolved.ok) throw new Error(resolved.message);
            versionIds.push(resolved.version.id);
            return { pass, table: await registerDatasetVersionTable(config.projectId, resolved.version, engine, `pipe-loop-${ctx.runId}-${ctx.nodeId}-p${pass.index}`) };
          }),
        );
        const iteration = config.iterationColumn === undefined ? "iteration" : config.iterationColumn;
        for (const { pass, table } of inputNames) {
          const extras: string[] = [];
          if (iteration) extras.push(`${pass.index} AS ${quoteIdent(iteration)}`);
          if (config.itemColumn && pass.item !== null) extras.push(`${typeof pass.item === "number" ? String(pass.item) : typeof pass.item === "boolean" ? String(pass.item) : quoteLiteral(String(pass.item))} AS ${quoteIdent(config.itemColumn)}`);
          selects.push(`SELECT ${[...extras, "*"].join(", ")} FROM ${table}`);
        }
        const outputName = `${child.name} (loop)`;
        const made = await resolveOutputDataset({ projectId: config.projectId, definitionId: ctx.definitionId, nodeId: ctx.nodeId, policy: config.output, origin: "transform", defaultName: outputName, inputDatasetIds: [] });
        const published = await publishQueryAsVersion({
          projectId: config.projectId,
          engine,
          datasetId: made.datasetId,
          selectSql: selects.join("\nUNION ALL BY NAME\n"),
          createdBy: "transform",
          label: passesNote,
          inputVersionIds: versionIds,
          commit: { runId: ctx.runId, nodeId: ctx.nodeId, attemptId: ctx.attemptId },
          allowEmpty: true,
        });
        if (!published.ok) throw new Error(published.reason === "too-many-rows" ? "The joined passes have too many rows." : "The joined passes have no rows.");
        recordLineage(versionIds, published.version.id, config.projectId);
        return { kind: "Dataset", projectId: config.projectId, assetId: made.datasetId, versionId: published.version.id, producedByOperationId: "control.loop", completeness: "full", label: `${published.rowCount.toLocaleString()} rows from ${passesNote}` } satisfies ArtifactReference;
      });
    } catch (err) {
      return fail(err instanceof Error ? err.message : String(err));
    }
    const note = `Ran ${passesNote} and joined their tables${config.iterationColumn === "" ? "" : ` with the pass number in "${config.iterationColumn ?? "iteration"}"`}.${warnings.length > 0 ? ` ${warnings.length} problem${warnings.length === 1 ? "" : "s"} noted.` : ""}`;
    return { ok: true, outputs: { result: combined }, diagnostics: [note], note, ...(warnings.length > 0 ? { warnings } : {}) };
  },
};
