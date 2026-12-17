import type { Edge } from "@xyflow/react";
import type { DataFrame, Transform } from "../types";
import { appendRowsByName, resampledNote, trainRowsOf } from "../trainRows";
import { deserializeDataFrame } from "../types";
import { requireTransform } from "../registry";
import { topologicalSort, inputNodeIdsInOrder } from "./graphUtils";
import type { PrepFlowNode, NodeResult, PrepFlowNodeStatus } from "./types";
import type { TransformStepResultData } from "../workerProtocol";
import { engineRunNote, foldMultiOnEngine, foldOnEngine, mergedMetadata, notFoldedMessage, prepFlowEngine, previewOf, wholeInputs } from "./engineSteps";
import { isRowWise } from "../rowWise";
import { fitOnce } from "../heldRuns";
import { chunking, runStepInChunks } from "./chunkedStep";

export interface GraphRunCallbacks {
  onNodeStart?: (nodeId: string) => void;
  onNodeResult: (nodeId: string, result: NodeResult) => void;
  onNodeStatus: (
    nodeId: string,
    status: PrepFlowNodeStatus,
    errorMessage?: string,
  ) => void;
}

/** The one worker function this runner actually needs — deliberately the narrowest possible
 *  shape (not the full usePreprocessingWorker() return value), so a caller can pass the hook's
 *  own runTransformStep straight through without runGraph depending on React or the hook's other
 *  concerns (schema inference, cancellation, …). `ready` gates whether the worker has finished
 *  booting; omitting this parameter entirely (the pre-existing call shape) keeps every
 *  workerRequired transform on the main thread exactly as before — this is purely additive. */
export interface GraphWorkerDispatch {
  ready: boolean;
  /** `fitDf`, when given, is the rows the transform learns from (the train rows of a split table); `df` is what it is then applied to. */
  runTransformStep: (
    transformId: string,
    df: DataFrame,
    params: Record<string, unknown>,
    fitDf?: DataFrame,
  ) => Promise<TransformStepResultData>;
}

function okResult(
  result: NodeResult,
): result is Extract<NodeResult, { status: "ok" }> {
  return result.status === "ok";
}

/**
 * Executes every enabled Step node in topological order. Source nodes are resolved separately
 * by useAttachedDatasetsBridge (their results are read from `nodeResults`, not recomputed here).
 * Output nodes don't execute — they're just materialize markers. A node whose required inputs
 * aren't all resolved, or whose params fail validation, is left as-is (skipped, not errored) —
 * that's simply "not configured yet", not a run failure.
 *
 * Always recomputes every reachable step node from its live inputs (no dirty-tracking / partial
 * caching) — mirrors the old linear PipelineRunner's "Run re-executes everything" behavior,
 * trading a bit of redundant work for never showing a stale result.
 *
 * Runs every ordinary transform on the main thread — the graph model's arbitrary DAG shape
 * (multiple source nodes, multiInput join/union) doesn't map onto a whole-pipeline worker
 * protocol without real per-node dispatch, and getting a DataFrame (de)serialization boundary
 * wrong would risk silently corrupting the user's data, worse than a slow Run. This at least
 * keeps the tab responsive on a large dataset by yielding to the browser between each node
 * instead of blocking for the whole Run in one synchronous stretch: `onNodeStatus`/`onNodeResult`
 * already fire per-node, so the UI now actually gets to paint that incremental progress rather
 * than only updating once everything is done.
 *
 * `workerDispatch` (optional, additive) closes the one real, narrow gap in that story: a node
 * whose transform declares `workerRequired: true` — genuinely heavy, synchronous, main-thread-
 * blocking compute (SMOTE, sentence embeddings, TF-IDF, fuzzy clustering, …) — is dispatched to a
 * real Web Worker via `workerDispatch.runTransformStep`, one transform at a time, when a worker is
 * supplied and ready. This is deliberately NOT the general "run the whole DAG off-thread"
 * problem named above: a single-input transform's own fitTransform/fitAsync call is exactly as
 * self-contained off-thread as it already is on it (same params, same one input DataFrame, same
 * output shape) — there's no cross-node serialization boundary to get wrong, since every other
 * node in the graph is completely unaffected and keeps running exactly as before. multiInput
 * transforms (join/union) are never dispatched this way — none of the workerRequired transforms
 * are multiInput today, and this function doesn't attempt to support that combination.
 */
/** Whether a step's failed check stops the graph. A check that is set to "warn" (the Assert not null step, say) is shown in the node's log and the graph
 *  goes on; anything else that fails (a check with no such setting, a union that was blocked) stops it, as it always has. */
function stopsTheRun(
  assertionPassed: boolean | undefined,
  params: Record<string, unknown>,
): boolean {
  return assertionPassed === false && params.failureMode !== "warn";
}

/** What one step gave back on the main thread: the table, what it logged, and whether its own check held. */
export interface StepRun {
  df: DataFrame;
  log: string[];
  assertionPassed?: boolean;
}

/**
 * One step run on the main thread from the tables going into it, by the rules a whole-graph run follows: a step that resamples rows works on the train rows of a split table only (the
 * rest are put back as they were), and one that learns from the data (a mean, a scaler, the categories) learns from the train rows and is then applied to every row (trainRows.ts).
 * The node sheet's live preview and its Apply use this too, so what a step shows while it is being set up is what the graph then produces, not a version fitted on all the rows.
 * Null when a step that takes two or more tables has fewer than two.
 */
/** A moment for the page to draw between two long pieces of work. */
const breathe = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

export async function runStepOnMainThread(
  transform: Transform,
  params: Record<string, unknown>,
  inputs: DataFrame[],
): Promise<StepRun | null> {
  if (transform.multiInput) {
    if (inputs.length < 2) return null; // join/union need both ports wired
    const state = transform.fitMulti ? transform.fitMulti(inputs, params as never) : undefined;
    const result = transform.fitMultiAsync ? (await transform.fitMultiAsync(inputs, params as never)).result : transform.transformMulti!(inputs, params as never, state as never);
    return {
      df: result.df,
      log: result.diagnostics,
      assertionPassed: result.assertionPassed,
    };
  }
  const [input] = inputs;
  const resampleFrom = transform.resamplesRows ? trainRowsOf(input) : null;
  if (resampleFrom) {
    // Resampling on the main thread: the train rows alone, then the rest as they were.
    const { result } = transform.fitAsync
      ? await fitOnce(transform, resampleFrom.train, params)
      : transform.fitTransform(resampleFrom.train, params as never);
    return {
      df: appendRowsByName(result.df, resampleFrom.rest),
      log: [resampledNote(resampleFrom), ...result.diagnostics],
      assertionPassed: result.assertionPassed,
    };
  }
  // A transform that learns from the rows learns from the train rows when the table has been split, then is applied to all of them.
  const learnFrom =
    transform.fitsOnTrainRows && !transform.fitAsync
      ? trainRowsOf(input)
      : null;
  // Finding the train rows, learning and applying each take a while on a large table (a few hundred milliseconds each on 48,842 rows ×
  // 108 columns): the page gets a moment to draw between them instead of freezing for all three at once.
  let fitted: unknown;
  if (learnFrom) {
    await breathe();
    fitted = transform.fit(learnFrom.train, params as never);
    await breathe();
  }
  const { result } = learnFrom
    ? {
        result: transform.transform(
          input,
          params as never,
          fitted as never,
        ),
      }
    : transform.fitAsync
      ? await fitOnce(transform, input, params)
      : transform.fitTransform(input, params as never);
  return {
    df: result.df,
    log: learnFrom
      ? [
          `Fitted on the ${learnFrom.trainCount.toLocaleString()} train rows (of ${learnFrom.totalCount.toLocaleString()}), applied to all of them`,
          ...result.diagnostics,
        ]
      : result.diagnostics,
    assertionPassed: result.assertionPassed,
  };
}

export async function runGraph(
  nodes: PrepFlowNode[],
  edges: Edge[],
  nodeResults: Record<string, NodeResult>,
  callbacks: GraphRunCallbacks,
  targetColumns?: string[],
  workerDispatch?: GraphWorkerDispatch,
): Promise<void> {
  const results: Record<string, NodeResult> = { ...nodeResults };
  const order = topologicalSort(nodes, edges);

  for (const node of order) {
    if (node.data.kind !== "step") continue;

    const inputIds = inputNodeIdsInOrder(edges, node.id);
    const inputResults = inputIds.map((id) => results[id]);
    if (inputIds.length === 0 || inputResults.some((r) => !r || !okResult(r))) {
      continue; // required input(s) missing or unresolved — not configured yet, not an error
    }
    let inputs = inputResults.map(
      (r) => (r as Extract<NodeResult, { status: "ok" }>).df,
    );

    // A table the data engine holds (engineSteps.ts): its query, not rows.
    const inEngine = inputResults.map((r) => (r as Extract<NodeResult, { status: "ok" }>).engine);

    if (!node.data.enabled) {
      const result: NodeResult = {
        status: "ok",
        df: inputs[0],
        log: ["Step disabled; the first input passes through unchanged."],
        ...(inEngine[0] ? { engine: inEngine[0] } : {}),
      };
      results[node.id] = result;
      callbacks.onNodeResult(node.id, result);
      continue;
    }
    callbacks.onNodeStart?.(node.id);
    const transform = requireTransform(node.data.transformId);
    if (transform.validateParams?.(node.data.params as never)) continue; // params incomplete

    // Target-aware transforms (stratified split, SMOTE, target/WoE encoding, data valuation) read
    // an internal `_targetColumn` param override rather than declaring their own target-column
    // field — see splitDataset.ts's/targetEncode.ts's own comments. Harmless to merge into every
    // step's params; only the transforms that actually read `_targetColumn` do anything with it.
    const params = { ...node.data.params, _targetColumn: targetColumns?.[0] };

    // Yield to the browser before each node's (synchronous, main-thread) transform runs — see
    // the module comment above. setTimeout rather than requestAnimationFrame so this keeps
    // making progress even if the user switches away from the PrepFlow tab mid-run.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    // The note a step that was run in the page on a table the engine holds starts its log with.
    let readNote: string | null = null;
    if (inEngine.some(Boolean)) {
      // The step is written onto the engine's query when it folds to SQL; the rows never come to the page.
      let result: NodeResult | null = null;
      try {
        const name = node.data.label || transform.name || node.data.transformId;
        const input = inEngine[0];
        const engine = await prepFlowEngine();
        const asStep = { id: node.id, transformId: node.data.transformId, params, enabled: true };
        let folded;
        if (transform.multiInput) {
          // A join or a union of tables of which the engine holds one or both: the page's own table is written into the engine for it.
          const given = inputs.map((df, i) => ({ df, engine: inEngine[i] }));
          folded = await foldMultiOnEngine(engine, asStep, given);
          if (!folded) {
            const whole = await wholeInputs(engine, given);
            if (!whole) throw new Error(`${name} does not run in SQL with these settings (a fuzzy join, a column mapping or columns of different kinds), and a table the data engine holds is too big for the page. Change the settings, or put a step that keeps fewer rows before it.`);
            inputs = whole;
            readNote = `${name} does not run in SQL with these settings, so the table(s) the data engine holds were read into the page for it.`;
          }
        } else {
          if (!input) throw new Error(`${name} reads a table the page holds.`);
          folded = await foldOnEngine(engine, asStep, input);
          if (!folded && isRowWise(node.data.transformId, params)) {
            // Not SQL, but a step that works on one row at a time: run on slices of the table, each slice's result written back to the engine.
            const chunked = await runStepInChunks(engine, node.id, name, (slice) => runStepOnMainThread(transform, params, [slice]), input);
            const first = chunked.notes.length ? ` The first slice said: ${chunked.notes.join("; ")}` : "";
            folded = { sql: chunked.sql, notes: [`Ran in the page on ${chunked.chunks.toLocaleString("en-US")} slice(s) of up to ${chunking.rows.toLocaleString("en-US")} rows, each written back to the data engine.${first}`], ...(chunked.assertionPassed === undefined ? {} : { assertionPassed: chunked.assertionPassed }) };
          }
          if (!folded) {
            // Not SQL and not one row at a time: the table is read into the page for this step (up to what a page reads for one run), and the step's result is the page's own table from here on.
            const whole = await wholeInputs(engine, [{ df: inputs[0], engine: input }]);
            if (!whole) throw new Error(notFoldedMessage(name, input.totalRows));
            inputs = whole;
            readNote = `${name} runs in the page: the ${input.totalRows.toLocaleString("en-US")} row(s) the data engine holds were read into it for this step.`;
          }
        }
        if (folded) {
          const previewed = await previewOf(engine, folded.sql);
          // what the steps before wrote into the table's metadata, and what this one does, ride along with the table (a query holds neither)
          const metadata = transform.multiInput ? undefined : mergedMetadata(input?.metadata, folded.metadata);
          const frame = metadata ? { ...previewed.frame, metadata } : previewed.frame;
          const df = metadata ? { ...previewed.df, metadata: { ...previewed.df.metadata, ...metadata } } : previewed.df;
          // A check that failed stops the graph here, or only says so (its setting), as it does in the page.
          if (stopsTheRun(folded.assertionPassed, params)) throw new Error(folded.notes?.join("; ") || "Assertion failed");
          result = { status: "ok", df, log: [engineRunNote(frame.totalRows), ...(folded.notes ?? [])], engine: frame };
          callbacks.onNodeResult(node.id, result);
          callbacks.onNodeStatus(node.id, "executed");
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        result = { status: "error", error: message };
        callbacks.onNodeResult(node.id, result);
        callbacks.onNodeStatus(node.id, "error", message);
      }
      if (result) {
        results[node.id] = result;
        continue;
      }
    }

    try {
      let df: DataFrame;
      let log: string[];

      if (
        !transform.multiInput &&
        transform.workerRequired &&
        workerDispatch?.ready
      ) {
        const [input] = inputs;
        // The worker is given the same rows the main thread would use (trainRows.ts): the train rows alone to resample, or to learn from, with every row to apply it to.
        const resampleFrom = transform.resamplesRows
          ? trainRowsOf(input)
          : null;
        const learnFrom =
          !resampleFrom && transform.fitsOnTrainRows && !transform.fitAsync
            ? trainRowsOf(input)
            : null;
        const stepResult = await workerDispatch.runTransformStep(
          node.data.transformId,
          resampleFrom ? resampleFrom.train : input,
          params,
          learnFrom?.train,
        );
        if (stopsTheRun(stepResult.assertionPassed, params))
          throw new Error(
            stepResult.diagnostics.join("; ") || "Assertion failed",
          );
        const out = deserializeDataFrame(stepResult.dataFrame);
        df = resampleFrom ? appendRowsByName(out, resampleFrom.rest) : out;
        log = resampleFrom
          ? [resampledNote(resampleFrom), ...stepResult.diagnostics]
          : learnFrom
            ? [
                `Fitted on the ${learnFrom.trainCount.toLocaleString()} train rows (of ${learnFrom.totalCount.toLocaleString()}), applied to all of them`,
                ...stepResult.diagnostics,
              ]
            : stepResult.diagnostics;
      } else {
        const run = await runStepOnMainThread(transform, params, inputs);
        if (!run) continue; // join/union need both ports wired
        if (stopsTheRun(run.assertionPassed, params))
          throw new Error(run.log.join("; ") || "Assertion failed");
        df = run.df;
        log = run.log;
      }

      const result: NodeResult = { status: "ok", df, log: readNote ? [readNote, ...log] : log };
      results[node.id] = result;
      callbacks.onNodeResult(node.id, result);
      callbacks.onNodeStatus(node.id, "executed");
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const result: NodeResult = { status: "error", error: message };
      results[node.id] = result;
      callbacks.onNodeResult(node.id, result);
      callbacks.onNodeStatus(node.id, "error", message);
    }
  }
}

/** True once every required input port is connected AND resolved — used to gate whether a node
 *  can transition from "not_configured" to "configured" when its config panel is Applied, and
 *  to drive the input-port indicator on the node itself. */
export function hasRequiredInputs(
  node: PrepFlowNode,
  edges: Edge[],
  nodeResults: Record<string, NodeResult>,
): boolean {
  if (node.data.kind !== "step") return true;
  const transform = requireTransform(node.data.transformId);
  const inputIds = inputNodeIdsInOrder(edges, node.id);
  const minInputs = transform.multiInput ? 2 : 1;
  if (inputIds.length < minInputs) return false;
  return inputIds.every((id) => nodeResults[id]?.status === "ok");
}
