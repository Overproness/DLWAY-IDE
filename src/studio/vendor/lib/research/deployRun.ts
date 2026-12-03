// Deploying a Research run (M11 §4.7): the checkpoint of a completed full browser run, made into a model of the project that reads the data as it is. The run's fitted
// scaling is put in front of the network as a fixed first layer, so a page asks for the raw columns and answers as the run did; a model that gives logits gets a softmax
// at the end. The model remembers that it reproduces a paper, and how its numbers compared, for the model card.

import type * as TfNamespace from "@tensorflow/tfjs";
import { getBlobByHash } from "@/lib/dataHub/storage/opfs";
import { registerBrowserModel } from "@/lib/ml/browserModels";
import { serializeModelArtifact } from "@/lib/ml/modelArtifact";
import { ensureDeployment } from "@/lib/deploy/records";
import { listGenerations } from "./repository";
import type { ResearchRun, ResearchSpec } from "./types";

type Tf = typeof TfNamespace;

export interface ResearchScaling {
  mean: number[];
  scale: number[];
}

/** Why a run's scaling cannot be carried, or null when it can. A table's is per column; a picture's only when it is the same for every pixel of a channel. */
export function scalingProblem(inputShape: readonly number[], scaling: ResearchScaling): string | null {
  const width = inputShape.reduce((a, b) => a * b, 1);
  if (scaling.mean.length !== width || scaling.scale.length !== width) return "The run's scaling does not fit the model's input.";
  if (inputShape.length === 1) return null;
  if (inputShape.length !== 3) return "Only tables and pictures can be deployed from a run.";
  const channels = inputShape[2];
  const perChannel = scaling.mean.every((value, i) => value === scaling.mean[i % channels]) && scaling.scale.every((value, i) => value === scaling.scale[i % channels]);
  return perChannel ? null : "This run normalised each pixel by its own mean, which a page cannot carry yet. Run it with per-channel or no normalisation to deploy it.";
}

const needsScaling = (scaling: ResearchScaling) => scaling.mean.some((m) => m !== 0) || scaling.scale.some((s) => s !== 1);

/** The line the model card says about a model made from a run: which paper it reproduces, and how its numbers compared with the paper's. */
export function reproductionLine(title: string, experiment: string, comparisons: readonly { metric: string; ours: number; paper: number; verdict: string }[]): string {
  const number = (n: number) => (Math.abs(n) <= 1 ? n.toFixed(4) : n.toFixed(2));
  const compared = comparisons.slice(0, 3).map((c) => `${c.metric} ${number(c.ours)} against the paper's ${number(c.paper)} (${c.verdict.toLowerCase()})`);
  return `a reproduction of “${title}” (${experiment})${compared.length ? `, compared with the paper: ${compared.join("; ")}` : ", not compared with the paper: no reported number was confirmed or comparable"}.`;
}

/** Why a run cannot be deployed, or null when it can. */
export function deployableRun(run: ResearchRun): string | null {
  if (run.mode !== "full" || run.status !== "completed") return "Only a completed full run is deployed.";
  if (!run.artifacts.some((a) => a.kind === "model" && a.location === "browser")) return "Only a run trained in this browser keeps a model to deploy.";
  return null;
}

/**
 * Makes the run's checkpoint into a model of the project (with its scaling in front, and a softmax for logits) and opens a deployment of it.
 * `comparisons` are the run's numbers beside the paper's, for the model card.
 */
export async function deployResearchRun(tf: Tf, spec: ResearchSpec, run: ResearchRun, comparisons: Parameters<typeof reproductionLine>[2]): Promise<{ deploymentId: string; modelName: string }> {
  const refused = deployableRun(run);
  if (refused) throw new Error(refused);
  const read = async (kind: "model" | "checkpoint" | "preprocessing") => {
    const artifact = run.artifacts.find((a) => a.kind === kind && a.location === "browser");
    const blob = artifact?.blobHash ? await getBlobByHash(run.projectId, artifact.blobHash) : null;
    if (!blob) throw new Error("The run's model files are not in this browser any more.");
    return blob;
  };
  const [json, weights, preprocessing] = await Promise.all([read("model"), read("checkpoint"), read("preprocessing")]);
  const generation = (await listGenerations(run.projectId)).find((g) => g.id === run.generationId);
  if (!generation) throw new Error("The generation this run came from is gone.");
  const document = JSON.parse(generation.files["configs/effective.json"] ?? "{}") as { architecture?: { inputShape?: number[]; output?: string } };
  const parsed = JSON.parse(await json.text()) as { modelTopology: object; weightSpecs: TfNamespace.io.WeightsManifestEntry[] };
  const loaded = await tf.loadLayersModel(tf.io.fromMemory({ modelTopology: parsed.modelTopology, weightSpecs: parsed.weightSpecs, weightData: await weights.arrayBuffer() }));
  const model = standaloneModel(tf, loaded, JSON.parse(await preprocessing.text()) as ResearchScaling, { softmax: run.classes.length > 0 && document.architecture?.output === "logits" });

  const experiment = spec.experiments.find((e) => e.id === run.experimentId);
  const picture = (document.architecture?.inputShape?.length ?? 1) === 3;
  const features = Array.isArray(run.config.features) ? run.config.features.map(String) : [];
  const modelName = `${spec.title || "Paper"} (reproduction)`;
  const artifact = await serializeModelArtifact(model, {
    modelName,
    kind: "model",
    modality: { input: picture ? "image" : "tabular", output: run.classes.length ? "classification" : "regression" },
    ...(run.classes.length ? { classNames: run.classes } : {}),
    ...(!picture && features.length ? { featureNames: features } : {}),
  });
  const line = reproductionLine(spec.title || "the paper", experiment?.title || run.experimentId, comparisons);
  const registered = await registerBrowserModel(run.projectId, artifact, {
    module: "deployment",
    reuseExisting: true,
    metadata: { importedFrom: "research", research: { line, sessionId: run.sessionId, runId: run.id }, ...(typeof run.config.label === "string" && !picture ? { targetColumn: run.config.label } : {}) },
  });
  loaded.dispose();
  if (!registered) throw new Error("The model could not be kept in this browser.");
  const deployment = ensureDeployment(run.projectId, { modelAssetId: registered.asset.id, modelName });
  if (!deployment) throw new Error("The deployment could not be created.");
  return { deploymentId: deployment.asset.id, modelName };
}

/**
 * The run's network with its scaling in front (and a softmax after, for logits), built from the very layers of the loaded model so the weights are the run's.
 * Pictures arrive as values from 0 to 1, as the run read them and as a deployed page scales them.
 */
export function standaloneModel(tf: Tf, model: TfNamespace.LayersModel, scaling: ResearchScaling, options: { softmax: boolean }): TfNamespace.LayersModel {
  const shape = (model.inputs[0].shape as (number | null)[]).slice(1) as number[];
  const problem = scalingProblem(shape, scaling);
  if (problem) throw new Error(problem);
  if (model.inputs.length !== 1 || model.outputs.length !== 1) throw new Error("Only a model with one input and one output can be deployed from a run.");

  const input = tf.input({ shape, name: "research_input" });
  let first: TfNamespace.SymbolicTensor = input;
  if (needsScaling(scaling)) {
    // value → (value − mean) / scale, as a layer whose weights are fixed: a diagonal matrix over the columns, or over the channels of every pixel.
    const picture = shape.length === 3;
    const size = picture ? shape[2] : shape[0];
    const kernel = new Float32Array(size * size);
    const bias = new Float32Array(size);
    for (let i = 0; i < size; i++) {
      kernel[i * size + i] = 1 / scaling.scale[i];
      bias[i] = -scaling.mean[i] / scaling.scale[i];
    }
    const layer = picture
      ? tf.layers.conv2d({ filters: size, kernelSize: 1, useBias: true, trainable: false, name: "research_scaling" })
      : tf.layers.dense({ units: size, useBias: true, trainable: false, name: "research_scaling" });
    first = layer.apply(input) as TfNamespace.SymbolicTensor;
    const weights = [tf.tensor(kernel, picture ? [1, 1, size, size] : [size, size]), tf.tensor1d(bias)];
    layer.setWeights(weights);
    weights.forEach((w) => w.dispose());
  }

  // Each layer of the loaded network applied again, in its own order, on the new input.
  const made = new Map<string, TfNamespace.SymbolicTensor>([[model.inputs[0].name, first]]);
  for (const layer of model.layers) {
    if (layer.getClassName() === "InputLayer") continue;
    const node = (layer as unknown as { inboundNodes: { inputTensors: TfNamespace.SymbolicTensor[]; outputTensors: TfNamespace.SymbolicTensor[] }[] }).inboundNodes[0];
    const inputs = node.inputTensors.map((t) => {
      const mapped = made.get(t.name);
      if (!mapped) throw new Error(`The run's network could not be rebuilt at ${layer.name}.`);
      return mapped;
    });
    made.set(node.outputTensors[0].name, layer.apply(inputs.length === 1 ? inputs[0] : inputs) as TfNamespace.SymbolicTensor);
  }
  let output = made.get(model.outputs[0].name);
  if (!output) throw new Error("The run's network could not be rebuilt.");
  if (options.softmax) output = tf.layers.activation({ activation: "softmax", name: "research_probabilities" }).apply(output) as TfNamespace.SymbolicTensor;
  return tf.model({ inputs: input, outputs: output });
}
