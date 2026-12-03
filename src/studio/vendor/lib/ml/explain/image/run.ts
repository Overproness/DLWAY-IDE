// Explaining a model that reads pictures (module plan M22, §3.1 and §3.2): for each picture, where the model looked when it gave its answer, by gradient saliency, integrated gradients or
// Grad-CAM, and whether the map can be believed (the model-randomisation check). The work is in the TF.js worker next to the model: the functions of ./methods.ts and ./sanity.ts, as the text
// ./bundle.generated.ts holds, run on each picture the worker loads from the project the way a training run loads them. Only the maps come back.

import type { ModelArtifactFile } from "@/lib/ml/modelArtifact";
import { runInTfjsWorker } from "@/lib/pipelines/ml/tfjsRun";
import type { TfjsWorkerLike } from "@/lib/runtime/tfjsClient";
import { IMAGE_EXPLAIN_BUNDLE } from "./bundle.generated";
import { IMAGE_METHODS, IMAGE_METHOD_LABEL, type ImageMethod } from "./labels";

export { IMAGE_METHODS, IMAGE_METHOD_LABEL, type ImageMethod };

/** One line each, for the panel to say what a method is and what it costs. */
export const IMAGE_METHOD_TEXT: Record<ImageMethod, string> = {
  saliency: "Which pixels the answer is most sensitive to: one forward and one backward pass. Quick, and noisy.",
  integrated: "Which pixels, with their sign, added up along a path from a black picture to this one. Its numbers add up to the change in the answer, and the panel says how closely (50 or more passes a picture).",
  gradcam: "Which regions of the picture the last convolution found for this class: coarse, but easy to read. Needs a model with a convolution; one that branches is looked at where its paths meet.",
};

/** What the page sends and the worker reads. Kept small: the model, the pictures' references, a few choices. */
export interface ImageExplainPayload {
  artifact: ModelArtifactFile;
  projectId: string;
  refs: string[];
  methods: ImageMethod[];
  /** The class explained, for every picture. Without it, the class the model answered. */
  classIndex: number | null;
  steps: number;
  sanity: boolean;
}

// Plain JavaScript run by the worker. `ImageExplain` is defined by the bundle above it.
export const IMAGE_EXPLAIN_SCRIPT = `${IMAGE_EXPLAIN_BUNDLE}
const p = dlway.payload;
globalThis.__dlwayProjectId = p.projectId;
const artifact = p.artifact;
const [height, width, channels] = artifact.inputShape;
const model = await dlway.loadModelArtifact(artifact);
const pick = (out) => (Array.isArray(out) ? out[0] : out);
const round = (v) => Math.round(v * 1000) / 1000;
const roundMap = (map) => map.map((row) => row.map(round));

const loaded = [];
for (let i = 0; i < p.refs.length; i++) {
  const image = await dlway.loadImageTensor(p.refs[i], height, width, channels || 3);
  const probs = tf.tidy(() => pick(model.predict(image.expandDims(0))).reshape([-1]));
  const raw = Array.from(await probs.data());
  probs.dispose();
  // a single unit (a sigmoid) is the chance of the second of two labels, so the first has what is left
  const chances = raw.length === 1 ? [1 - raw[0], raw[0]] : raw;
  const predicted = chances.indexOf(Math.max(...chances));
  const explained = p.classIndex !== null && p.classIndex < chances.length ? p.classIndex : predicted;
  const pixels = await tf.tidy(() => image.clipByValue(0, 1)).array();
  const maps = {};
  if (p.methods.includes("saliency")) maps.saliency = { map: roundMap(ImageExplain.saliency(tf, model, image, { classIndex: explained })) };
  if (p.methods.includes("integrated")) {
    const ig = ImageExplain.integratedGradients(tf, model, image, { classIndex: explained, steps: p.steps });
    maps.integrated = { map: roundMap(ig.map), completenessError: ig.completenessError, steps: ig.steps, attributed: ig.attributed, expected: ig.expected };
  }
  if (p.methods.includes("gradcam")) {
    const cam = ImageExplain.gradCam(tf, model, image, { classIndex: explained });
    maps.gradcam = "map" in cam ? { map: roundMap(cam.map), layer: cam.layer } : { error: cam.error };
  }
  dlway.reportMetrics({ kind: "image", index: i, ref: p.refs[i], chances, predicted, explained, pixels: pixels.map((row) => row.map((px) => px.map(round))), maps });
  if (loaded.length < 4) loaded.push({ image, explained }); else image.dispose();
}

// Whether a map depends on what the model learned: the same method on a copy of the model with its weights thrown away. A few pictures are enough.
if (p.sanity && loaded.length > 0) {
  for (const method of p.methods) {
    const explainOne = (m, image) => {
      const classIndex = loaded.find((entry) => entry.image === image).explained;
      if (method === "saliency") return ImageExplain.saliency(tf, m, image, { classIndex });
      if (method === "integrated") return ImageExplain.integratedGradients(tf, m, image, { classIndex, steps: 20 }).map;
      const cam = ImageExplain.gradCam(tf, m, image, { classIndex });
      return "map" in cam ? cam.map : ImageExplain.normalise([[0]]);
    };
    if (method === "gradcam" && !ImageExplain.convLayerOf(model)) continue;
    const result = await ImageExplain.randomisationCheck(tf, model, loaded.map((entry) => entry.image), explainOne);
    dlway.reportMetrics({ kind: "sanity", method, passed: result.passed, mean: result.mean, text: result.text, images: loaded.length });
  }
}
loaded.forEach((entry) => entry.image.dispose());
model.dispose();
`;

export interface ExplainedImage {
  index: number;
  ref: string;
  /** The model's chance for each class. */
  chances: number[];
  predicted: number;
  /** The class the maps are about. */
  explained: number;
  /** Height × width × channels, 0 to 1. */
  pixels: number[][][];
  maps: {
    saliency?: { map: number[][] };
    integrated?: { map: number[][]; completenessError: number | null; steps: number; attributed: number; expected: number };
    gradcam?: { map: number[][]; layer: string } | { error: string };
  };
}

export interface SanityResult {
  method: ImageMethod;
  passed: boolean;
  /** The mean rank correlation between a method's map for the model and for the model with its weights thrown away. */
  mean: number;
  text: string;
  images: number;
}

export interface ExplainImagesInput {
  artifact: ModelArtifactFile;
  projectId: string;
  /** One reference (the manifest's `media_ref`) for each picture. */
  refs: string[];
  methods: ImageMethod[];
  classIndex?: number | null;
  steps?: number;
  sanity?: boolean;
  signal?: AbortSignal;
  workerFactory?: () => TfjsWorkerLike;
  onImage?: (image: ExplainedImage) => void;
  onSanity?: (result: SanityResult) => void;
  onProgress?: (done: number, total: number) => void;
  onWaiting?: (message: string) => void;
}

export interface ExplainImagesResult {
  images: ExplainedImage[];
  sanity: SanityResult[];
}

/** Explains `refs` and resolves with every picture's maps. Rejects with the script's error, or TfjsRunCancelled. */
export async function explainImages(input: ExplainImagesInput): Promise<ExplainImagesResult> {
  if (input.methods.length === 0) throw new Error("Choose at least one method.");
  if (input.refs.length === 0) throw new Error("There are no pictures to explain.");
  const images: ExplainedImage[] = [];
  const sanity: SanityResult[] = [];
  const payload: ImageExplainPayload = { artifact: input.artifact, projectId: input.projectId, refs: input.refs, methods: input.methods, classIndex: input.classIndex ?? null, steps: input.steps ?? 50, sanity: input.sanity !== false };
  await runInTfjsWorker({
    code: IMAGE_EXPLAIN_SCRIPT,
    payload: payload as unknown as Record<string, unknown>,
    signal: input.signal,
    workerFactory: input.workerFactory,
    onWaiting: input.onWaiting,
    label: "Explaining pictures",
    onMetrics: (metrics) => {
      const m = metrics as { kind?: string };
      if (m?.kind === "image") {
        const image = metrics as unknown as ExplainedImage & { kind: string };
        images[image.index] = image;
        input.onImage?.(image);
        input.onProgress?.(images.filter(Boolean).length, input.refs.length);
      } else if (m?.kind === "sanity") {
        const result = metrics as unknown as SanityResult & { kind: string };
        sanity.push(result);
        input.onSanity?.(result);
      }
    },
  });
  return { images: images.filter(Boolean), sanity };
}
