// Explaining a head on a text encoder that the project kept: find the model, read each text through its encoder, ask the head, and hand the answers to
// ./words.ts. Nothing is saved: the explanation is of one text the person typed, and it is quick to make again.

import type { ProjectAsset } from "@/lib/project-store";
import { encodeRowsForHead } from "../encodedRows";
import type { EncoderProgress, RuntimeFactory } from "../encoders";
import type { ModelEncoderRef } from "../modelArtifact";
import { predictRows } from "@/lib/pipelines/ml/predictRows";
import type { TfjsWorkerLike } from "@/lib/runtime/tfjsClient";
import { describeEncoderHead, encoderOfKind, loadEncoderHead, type EncoderHeadInfo } from "./encoderHead";
import { explainWords, shapWords, type WordExplanation } from "./words";

/** The encoder a project model reads text through, or null for any other model (a table model, a picture head, a classical model). */
export function textEncoderOf(asset: Pick<ProjectAsset, "metadata">): ModelEncoderRef | null {
  return encoderOfKind(asset, "text");
}

export type TextHeadInfo = EncoderHeadInfo;

/** What the screen needs to offer an explanation of a text head, from the model's record alone (no file is read). */
export function describeTextHead(projectId: string, modelAssetId: string): TextHeadInfo {
  return describeEncoderHead(projectId, modelAssetId, "text");
}

export interface TextExplainJob {
  projectId: string;
  modelAssetId: string;
  text: string;
  /** The class to explain; the one the head gave the text when omitted. */
  positiveClass?: string;
  /** "leave-one-out" (the default) or Kernel SHAP over the words, which reads many more variants of the text. */
  method?: WordExplanation["method"];
  signal?: AbortSignal;
  /** Said while the encoder loads (the first time it is downloaded) and while the head waits for the TF.js worker. */
  onStatus?: (message: string) => void;
  /** Test seams: a stand-in TF.js worker and a stand-in encoder runtime. */
  workerFactory?: () => TfjsWorkerLike;
  runtimeFactory?: RuntimeFactory;
}

/** Which words of a text moved a head's answer, by leaving each out in turn or by SHAP over the words. */
export async function explainTextOfModel(job: TextExplainJob): Promise<WordExplanation> {
  const { artifact, encoder, classNames, headIndex, regression } = await loadEncoderHead(job, "text");
  const say = (message: string) => job.onStatus?.(message);
  const explain = job.method === "kernel-shap" ? shapWords : explainWords;
  return explain({
    text: job.text,
    classNames,
    positiveClass: regression ? undefined : job.positiveClass,
    ...(regression ? { output: "number" as const } : {}),
    signal: job.signal,
    score: async (texts) => {
      const encoded = await encodeRowsForHead({
        encoder,
        values: texts,
        signal: job.signal,
        runtimeFactory: job.runtimeFactory,
        onLoading: (info: EncoderProgress) => say(info.status === "progress" && typeof info.progress === "number" ? `Downloading the encoder… ${Math.round(info.progress)}%` : `Loading ${encoder.modelId}…`),
        onProgress: (p) => say(`Read ${p.done} of ${p.total} text(s) through the encoder`),
      });
      const features = encoded.vectors.filter((v): v is number[] => v !== null);
      say("Asking the head…");
      return predictRows({ artifact, headIndex, features, signal: job.signal, workerFactory: job.workerFactory, label: "Explain", onWaiting: say });
    },
  });
}
