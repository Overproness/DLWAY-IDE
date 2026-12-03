// Runs a user-supplied script — JavaScript or Python — over a dataset (or several, by name) and publishes the rows it
// returns as a new dataset version (or several, by name). The step keeps its own copy of the script (and the local files it
// requires), runs it in a sandbox worker spawned just for the step, and only ever runs code whose
// exact content the user has trusted. Arbitrary code is treated as nondeterministic: it is never
// cached, never retried, and a cancel terminates its worker.
//
// A worker separates the script from the page; it is not a security boundary (see ml/codeRun.ts).

import { dfFromRecords, dfToRecords } from "@/lib/ml/preprocessing/types";
import type { EngineHandle } from "@/lib/dataHub/engine/types";
import { codeContentHash, isCodeTrusted, UNTRUSTED_MESSAGE, withPreamble, type CodeStepSource, type CodeTrust } from "../code/codeSnapshot";
import { loadVersionFrame, ML_MAX_ROWS } from "../assets/loadVersionFrame";
import { getDatasetRow, resolveOutputDataset } from "../assets/outputDataset";
import { publishDataFrameAsVersion } from "../assets/publishDataFrameAsVersion";
import { CodeRunCancelled, pythonRunsRemotely, runCodeInWorker, type CodeResult, type CodeRuntime, type CodeWorkerLike } from "../ml/codeRun";
import { withPythonGate } from "../code/pythonGate";
import { beginStrictPython, endStrictPython, pythonLockProblems, verifyPythonLock, type PythonLock, type StrictRun } from "../code/pythonLock";
import { lockProblems, loadLockedPackages, type LoadedPackages, type LockServices, type PackageLock } from "../code/lockedPackages";
import { packageProblems } from "../code/packages";
import { runCodeAdapterConfigSchema } from "../schemas";
import type { ArtifactReference, DatasetOutputPolicy, ExecuteContext, ExecuteResult, OperationAdapter, PortSchema, ValidateResult } from "../types";

export interface RunCodeAdapterConfig {
  projectId: string;
  runtime: CodeRuntime;
  code: string;
  source: CodeStepSource;
  files?: Record<string, string>;
  packages?: string[];
  /** JavaScript only: a hash for every module the packages load; the step then runs exactly those, from a copy saved on this device when there is one. */
  packageLock?: PackageLock;
  /** Python only: a hash for every file of the offline copy of Python on this device; the step then runs only those files. */
  pythonLock?: PythonLock;
  params: Record<string, string | number | boolean>;
  timeoutSec: number;
  trust?: CodeTrust;
  /** Where the primary output goes; the extra outputs always get a dataset of their own. */
  output?: DatasetOutputPolicy;
  /** Extra inputs besides "data", by name — the script reads them as `inputs.<name>`. */
  inputNames?: string[];
  /** Extra outputs besides "output", by name — the script then returns an object with an entry per output. */
  outputNames?: string[];
}

export const DEFAULT_CODE_TIMEOUT_SEC = 60;

/** Output rows above this are refused rather than risk exhausting the tab's memory. */
const MAX_OUTPUT_ROWS = 1_000_000;

type Rows = Record<string, unknown>[];

/** The ports of a code step with these settings: "data" and "output", plus whatever it names. */
export function codePorts(config: unknown): { inputs: PortSchema[]; outputs: PortSchema[] } {
  const c = (config ?? {}) as { inputNames?: unknown; outputNames?: unknown };
  const names = (value: unknown): string[] => (Array.isArray(value) ? value.filter((n): n is string => typeof n === "string") : []);
  return {
    inputs: [{ name: "data", kind: "Dataset", required: true }, ...names(c.inputNames).map((name): PortSchema => ({ name, kind: "Dataset", required: true }))],
    outputs: [{ name: "output", kind: "Dataset", required: true }, ...names(c.outputNames).map((name): PortSchema => ({ name, kind: "Dataset", required: true }))],
  };
}

export type CodeOutputs = { ok: true; tables: Record<string, Rows>; ignored: string[] } | { ok: false; message: string };

/** Sorts what the script returned into one table per output. A step with only its primary output may return the rows
 *  themselves; a step with extra outputs must return an object with one entry for every output. */
export function readCodeOutputs(result: CodeResult, extraOutputs: string[]): CodeOutputs {
  const all = ["output", ...extraOutputs];
  if (extraOutputs.length === 0) {
    if (Array.isArray(result)) return { ok: true, tables: { output: result }, ignored: [] };
    if (Array.isArray((result as Record<string, unknown>).output)) return { ok: true, tables: { output: (result as Record<string, Rows>).output }, ignored: Object.keys(result).filter((k) => k !== "output") };
    return { ok: false, message: "The code returned nothing usable, return an array of row objects." };
  }
  if (Array.isArray(result)) return { ok: false, message: `This step has ${all.length} outputs (${all.join(", ")}), so the code must return an object with one array of rows per output, for example { ${all.map((n) => `${n}: rows`).join(", ")} }, not a single array.` };
  const missing = all.filter((name) => !Array.isArray((result as Record<string, unknown>)[name]));
  if (missing.length > 0) return { ok: false, message: `The code didn't return rows for ${missing.map((n) => `"${n}"`).join(", ")}. Return an object with an array of rows for each of ${all.join(", ")}.` };
  return { ok: true, tables: Object.fromEntries(all.map((name) => [name, (result as Record<string, Rows>)[name]])), ignored: Object.keys(result).filter((k) => !all.includes(k)) };
}

export const runCodeAdapter: OperationAdapter<RunCodeAdapterConfig> = {
  operationId: "code.runScript",
  operationVersion: 1,
  owningModule: "code",
  inputPorts: [{ name: "data", kind: "Dataset", required: true }],
  outputPorts: [{ name: "output", kind: "Dataset", required: true }],
  // A step may name extra inputs and outputs, which are ports of their own.
  portsFor: codePorts,
  requiredCapabilities: ["manualExecution"],
  sideEffects: "writes-artifact",
  capabilities: {
    cancellation: true,
    resume: false,
    batching: false,
    retries: false,
    samplePreview: false,
    // Arbitrary code: never cached, never assumed repeatable.
    deterministicCaching: false,
    fitApplyModes: false,
  },

  async validate(config: RunCodeAdapterConfig): Promise<ValidateResult> {
    const parsed = runCodeAdapterConfigSchema.safeParse(config);
    if (!parsed.success) {
      return { ok: false, issues: parsed.error.issues.map((issue) => ({ severity: "error" as const, message: issue.message })) };
    }
    const packages = packageProblems(parsed.data.runtime, parsed.data.packages);
    if (packages.length > 0) return { ok: false, issues: packages.map((message) => ({ severity: "error" as const, message })) };
    const lock = parsed.data.runtime === "javascript" ? lockProblems(parsed.data.packages, parsed.data.packageLock) : parsed.data.packageLock ? ["A package lock only applies to JavaScript packages, remove it."] : [];
    if (lock.length > 0) return { ok: false, issues: lock.map((message) => ({ severity: "error" as const, message })) };
    const pythonLock = parsed.data.runtime === "python" ? pythonLockProblems(parsed.data.pythonLock) : parsed.data.pythonLock ? ["A Python lock only applies to Python steps, remove it."] : [];
    if (pythonLock.length > 0) return { ok: false, issues: pythonLock.map((message) => ({ severity: "error" as const, message })) };
    if (!(await isCodeTrusted(parsed.data, parsed.data.trust))) return { ok: false, issues: [{ severity: "error", message: UNTRUSTED_MESSAGE }] };
    return { ok: true, issues: [] };
  },

  async execute(ctx: ExecuteContext<RunCodeAdapterConfig>): Promise<ExecuteResult> {
    const { config } = ctx;
    const fail = (reason: string): ExecuteResult => ({ ok: false, outputs: {}, diagnostics: [], reason });
    const engine = ctx.runtimeServices?.engine as EngineHandle | undefined;
    if (!engine) return fail("runCodeAdapter requires ctx.runtimeServices.engine (an EngineHandle).");

    // Checked again here, not only at admission: what runs must be what was trusted.
    if (!(await isCodeTrusted(config, config.trust))) return fail(UNTRUSTED_MESSAGE);

    // Every input the script reads: "data" and any named ones. Each must be connected to a dataset.
    const inputNames = ["data", ...(config.inputNames ?? [])];
    const tables: Record<string, Rows> = {};
    const inputVersions: string[] = [];
    for (const name of inputNames) {
      const loaded = await loadVersionFrame({
        projectId: config.projectId,
        ref: ctx.inputs[name],
        engine,
        tableName: `pipe-code-${ctx.runId}-${ctx.nodeId}-${name}`,
        label: `The "${name}" input`,
      });
      if (!loaded.ok) return fail(loaded.message);
      if (loaded.df.rowCount > ML_MAX_ROWS) return fail(`The "${name}" input has ${loaded.df.rowCount.toLocaleString()} rows; pipeline code steps are limited to ${ML_MAX_ROWS.toLocaleString()} rows per input.`);
      tables[name] = dfToRecords(loaded.df);
      inputVersions.push(loaded.version.id);
    }
    const rowCount = tables.data.length;
    const extraInputs = inputNames.length > 1;

    const script = withPreamble(config.runtime, config.code, config.params, config.packages, extraInputs);
    ctx.onProgress?.(null, config.runtime === "python" ? "Starting the selected Python runtime…" : "Running the JavaScript…");
    // Locked packages are checked against the lock (and loaded from this device when saved) before the script starts.
    let locked: LoadedPackages | undefined;
    if (config.runtime === "javascript" && config.packageLock && config.packages?.length) {
      ctx.onProgress?.(null, "Loading the locked packages…");
      const loaded = await loadLockedPackages(config.packages, config.packageLock, ctx.runtimeServices?.packageLoading as LockServices | undefined, ctx.cancellationSignal);
      if (!loaded.ok) return fail(loaded.message);
      locked = loaded.loaded;
    }
    const codeWorkerFactory = ctx.runtimeServices?.codeWorkerFactory as ((runtime: CodeRuntime) => CodeWorkerLike) | undefined;
    // A step locked to Python's offline copy runs alone (the keeping worker refuses files outside the lock while it does), after
    // every file of the copy has been checked against the lock. Other Python runs in the browser share the runtime as before.
    const pythonLock = config.runtime === "python" ? config.pythonLock : undefined;
    const locking = (ctx.runtimeServices?.pythonLocking as { verify: typeof verifyPythonLock; begin: typeof beginStrictPython; end: typeof endStrictPython } | undefined) ?? { verify: verifyPythonLock, begin: beginStrictPython, end: endStrictPython };
    const runIt = async (): Promise<{ raw: CodeResult } | { failure: ExecuteResult }> => {
      let strict: StrictRun | undefined;
      try {
        if (pythonLock) {
          if (!codeWorkerFactory && (await pythonRunsRemotely())) return { failure: fail("This step is locked to the Python files kept in this browser, but a remote Python runtime is attached, which would run it instead. Detach the remote runtime, or remove the lock.") };
          ctx.onProgress?.(null, "Checking Python against the lock…");
          const verified = await locking.verify(pythonLock);
          if (!verified.ok) return { failure: fail(verified.message) };
          // Longer than the step may run, so the lock can't lapse mid-run; ended explicitly when it finishes.
          const begun = await locking.begin(Object.keys(pythonLock), config.timeoutSec * 1000 + 10 * 60_000);
          if (!begun.ok) return { failure: fail(begun.message) };
          strict = begun.run;
        }
        const raw = await runCodeInWorker({
          runtime: config.runtime,
          code: script,
          filename: config.source.path ?? "step.js",
          files: config.files,
          // JavaScript libraries are loaded by the worker before the script; Python's are loaded by the script's own preamble.
          packages: config.runtime === "javascript" ? config.packages : undefined,
          packageUrls: locked?.urls,
          rows: extraInputs ? tables : tables.data,
          timeoutMs: config.timeoutSec * 1000,
          signal: ctx.cancellationSignal,
          workerFactory: codeWorkerFactory,
          onOutput: (text, level) => ctx.onLog?.(level, text),
        });
        return { raw };
      } catch (err) {
        if (err instanceof CodeRunCancelled) return { failure: fail("Cancelled.") };
        return { failure: fail(err instanceof Error ? err.message : String(err)) };
      } finally {
        locked?.dispose();
        if (strict) await locking.end(strict).catch(() => {});
      }
    };
    const outcome = config.runtime === "python" ? await withPythonGate(!!pythonLock, runIt) : await runIt();
    if ("failure" in outcome) return outcome.failure;
    const raw = outcome.raw;

    const read = readCodeOutputs(raw, config.outputNames ?? []);
    if (!read.ok) return fail(read.message);
    for (const key of read.ignored) ctx.onLog?.("warn", `The code returned "${key}", which isn't one of this step's outputs, so it was left out.`);
    const outputNames = Object.keys(read.tables);
    const many = outputNames.length > 1;
    for (const name of outputNames) {
      const rows = read.tables[name];
      const where = many ? ` of the "${name}" output` : " of the output";
      const invalid = rows.findIndex((row) => row === null || typeof row !== "object" || Array.isArray(row));
      if (invalid >= 0) return fail(`Row ${invalid + 1}${where} isn't an object, return an array of row objects (one object per row).`);
      if (rows.length === 0) return fail(`The code returned no rows${many ? ` for "${name}"` : ""}, so there is nothing to publish. Return at least one row.`);
      if (rows.length > MAX_OUTPUT_ROWS) return fail(`The code returned ${rows.length.toLocaleString()} rows${many ? ` for "${name}"` : ""}; the limit is ${MAX_OUTPUT_ROWS.toLocaleString()}.`);
    }

    const inputDatasetIds = inputNames.map((name) => ctx.inputs[name].assetId!);
    const inputName = (await getDatasetRow(config.projectId, ctx.inputs.data.assetId!))?.name ?? "dataset";
    const outputs: Record<string, ArtifactReference> = {};
    const summaries: string[] = [];
    for (const name of outputNames) {
      const outDf = dfFromRecords(read.tables[name]);
      let outputDatasetId: string;
      try {
        const resolved = await resolveOutputDataset({
          projectId: config.projectId,
          definitionId: ctx.definitionId,
          // An extra output is its own dataset, remembered under a name of its own so the next run adds a version to the same one.
          nodeId: name === "output" ? ctx.nodeId : `${ctx.nodeId}:${name}`,
          policy: name === "output" ? config.output : undefined,
          origin: "transform",
          defaultName: name === "output" ? `${inputName} (code)` : `${inputName} (code · ${name})`,
          inputDatasetIds,
          inheritMlSchemaFrom: ctx.inputs.data.assetId,
        });
        outputDatasetId = resolved.datasetId;
      } catch (err) {
        return fail(err instanceof Error ? err.message : String(err));
      }
      const version = await publishDataFrameAsVersion({
        projectId: config.projectId,
        commit: { runId: ctx.runId, nodeId: ctx.nodeId, attemptId: ctx.attemptId },
        engine,
        datasetId: outputDatasetId,
        df: outDf,
        createdBy: "transform",
        label: `${config.runtime === "python" ? "Python" : "JavaScript"} code${many ? ` · ${name}` : ""}`,
        inputVersionIds: inputVersions,
      });
      outputs[name] = {
        kind: "Dataset",
        projectId: config.projectId,
        assetId: outputDatasetId,
        versionId: version.id,
        producedByOperationId: "code.runScript",
        completeness: "full",
        label: `${outDf.rowCount} rows · ${outDf.columns.length} columns`,
      };
      summaries.push(`${many ? `${name}: ` : ""}${outDf.rowCount} row(s), ${outDf.columns.length} column(s)`);
    }

    const hash = await codeContentHash(config);
    return {
      ok: true,
      outputs,
      diagnostics: [`Ran ${config.runtime === "python" ? "Python" : "JavaScript"} code (${hash.replace(/^sha256-/, "").slice(0, 10)}) on ${rowCount} row(s)${inputNames.length > 1 ? ` and ${inputNames.length - 1} more input(s)` : ""}: ${summaries.join("; ")}${outputNames.length > 1 ? "" : " out"}.`],
    };
  },
};
