// Running a fine-tune: the one place a project model is continued from its weights on prepared rows.
// The Fine-Tune screen and a pipeline's Fine-tune step both call it, so the same model, rows and
// settings give the same script, the same run and the same numbers from either.
//
// The script runs in a TF.js worker of its own, which is killed to stop it. With validation rows the
// script saves a copy of the best epoch each time it improves, so stopping a run by hand keeps the
// best epoch so far; without validation rows there is no "best" and a stopped run keeps nothing.

import { generateTFJSFineTuneCode } from "@/components/studio/builder/tfFineTuneCodeGenerator";
import { isValidModelArtifactFile, type ModelArtifactFile } from "@/lib/ml/modelArtifact";
import { isTransientTfjsFailure, runInTfjsWorker, TfjsRunCancelled } from "@/lib/pipelines/ml/tfjsRun";
import type { TfjsWorkerLike } from "@/lib/runtime/tfjsClient";
import type { ProjectModelFacts } from "./model";
import type { PreparedRows } from "./rows";

export interface FineTuneSettings {
  epochs: number;
  batchSize: number;
  learningRate: number;
  trainableLayers: number;
  earlyStopPatience: number;
}

export interface EpochPoint {
  epoch: number;
  totalEpochs: number;
  loss?: number;
  accuracy?: number;
  valLoss?: number;
  valAccuracy?: number;
}

export interface EvalNumbers {
  loss: number;
  accuracy?: number;
}

/** What the script measured at the end: the base model and the tuned one on the validation rows. */
export interface FineTuneResult {
  bestEpoch: number;
  base: EvalNumbers | null;
  tuned: EvalNumbers | null;
  /** Rows counted by what they are (down) and what the model says (across); a classifier with up to 20 classes. */
  baseConfusion: number[][] | null;
  tunedConfusion: number[][] | null;
}

export interface FineTuneOutcome {
  /** The model to keep: the best epoch's, or the last when there was nothing to compare. Null when the run failed or was stopped before one existed. */
  artifact: ModelArtifactFile | null;
  epochs: EpochPoint[];
  result: FineTuneResult | null;
  /** Stopped by the person. */
  stopped: boolean;
  error: string | null;
  /** The failure was the worker failing to start, which a pipeline retries on its own. */
  transient: boolean;
  code: string;
  /** Things worth saying about a run that did not stop it (a head tune notes an encoder whose vectors look like a classifier's scores). */
  warnings?: string[];
}

/** The script that continues `artifact` on the rows. It reads the model and the rows from the run's
 *  payload, so the script itself stays small however much data there is. */
export function buildContinueScript(artifact: ModelArtifactFile, facts: ProjectModelFacts, settings: FineTuneSettings, outputName: string): string {
  const [first] = facts.heads;
  return generateTFJSFineTuneCode(
    artifact,
    { headers: [], rows: [] },
    {
      featureNames: facts.featureNames,
      targetColumn: first.targetColumn,
      classNames: first.regression ? undefined : first.classNames,
      heads: facts.multi ? artifact.heads : undefined,
      epochs: settings.epochs,
      batchSize: settings.batchSize,
      learningRate: settings.learningRate,
      trainableLayers: settings.trainableLayers,
      validationSplit: 0,
      outputModelName: outputName,
      fromPayload: true,
      earlyStopPatience: settings.earlyStopPatience,
      evaluate: true,
    },
  );
}

/** What a script reports at the end of each epoch, and when it is finished: shared with the head tuner (lib/fineTune/head/run.ts). */
export const isEpoch = (m: unknown): m is EpochPoint & { kind: "fineTune" } => !!m && (m as { kind?: unknown }).kind === "fineTune" && typeof (m as { epoch?: unknown }).epoch === "number";
export const isResult = (m: unknown): m is FineTuneResult & { kind: "fineTuneResult" } => !!m && (m as { kind?: unknown }).kind === "fineTuneResult";

export interface RunFineTuneInput {
  artifact: ModelArtifactFile;
  facts: ProjectModelFacts;
  rows: PreparedRows;
  settings: FineTuneSettings;
  outputName: string;
  signal?: AbortSignal;
  /** Names this run for whoever it makes wait for TF.js. */
  label?: string;
  workerFactory?: () => TfjsWorkerLike;
  onEpoch?: (point: EpochPoint) => void;
  onBase?: (base: EvalNumbers) => void;
  onOutput?: (text: string, level?: string) => void;
  onWaiting?: (message: string) => void;
}

export async function runFineTune(input: RunFineTuneInput): Promise<FineTuneOutcome> {
  const code = buildContinueScript(input.artifact, input.facts, input.settings, input.outputName);
  const epochs: EpochPoint[] = [];
  let result: FineTuneResult | null = null;
  let artifact: ModelArtifactFile | null = null;
  let stopped = false;
  let error: string | null = null;
  let transient = false;
  try {
    await runInTfjsWorker({
      code,
      payload: { artifact: input.artifact, rows: input.rows.train, valRows: input.rows.val },
      captureModelArtifacts: true,
      signal: input.signal,
      workerFactory: input.workerFactory,
      label: input.label ?? "a fine-tune",
      onWaiting: input.onWaiting,
      onOutput: input.onOutput,
      onMetrics: (metrics) => {
        if (isEpoch(metrics)) {
          const point: EpochPoint = { epoch: metrics.epoch, totalEpochs: metrics.totalEpochs, loss: metrics.loss, accuracy: metrics.accuracy, valLoss: metrics.valLoss, valAccuracy: metrics.valAccuracy };
          epochs.push(point);
          input.onEpoch?.(point);
        } else if ((metrics as { kind?: unknown } | null)?.kind === "fineTuneBase") {
          const { loss, accuracy } = metrics as EvalNumbers;
          input.onBase?.({ loss, accuracy });
        } else if (isResult(metrics)) {
          result = { bestEpoch: metrics.bestEpoch, base: metrics.base, tuned: metrics.tuned, baseConfusion: metrics.baseConfusion, tunedConfusion: metrics.tunedConfusion };
        }
      },
      // Each save replaces the last: what is kept is the latest, which is the best so far.
      onModelArtifact: (captured) => {
        if (isValidModelArtifactFile(captured.artifact)) artifact = captured.artifact;
      },
    });
  } catch (err) {
    if (err instanceof TfjsRunCancelled) stopped = true;
    else {
      error = err instanceof Error ? err.message : String(err);
      transient = isTransientTfjsFailure(err);
    }
  }
  if (error) artifact = null;
  return { artifact, epochs, result, stopped, error, transient, code };
}
