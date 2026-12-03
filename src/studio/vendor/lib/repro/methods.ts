// The Methods paragraph of a run (M4, §5.6): made from its capsule by a template, not by a language model, so each sentence can be traced to a field. A sentence whose facts the run did not record
// is left out, and a list says what is missing, so the author sees what they would be saying without evidence. Markdown and LaTeX come from the same sentences.

import type { Capsule } from "./capsule/schema";

export interface MethodsDesign {
  nodes: { id?: unknown; type?: unknown; config?: Record<string, unknown> }[];
  training?: Record<string, unknown>;
}

export interface MethodsSentence {
  text: string;
  /** The capsule fields the sentence reads, for a test (and a reader) to trace it back. */
  from: string[];
}

export interface Methods {
  sentences: MethodsSentence[];
  /** What the run did not record that a Methods section would normally say. */
  notRecorded: string[];
  markdown: string;
  latex: string;
}

const NOT_LAYERS = new Set(["input", "output", "comment", "group_box", "cross_entropy", "mse_loss", "bce_loss", "adam", "adamw", "sgd", "rmsprop"]);
const CLASSICAL = /^(linear_regression|logistic_regression|decision_tree|random_forest|knn|k_means|naive_bayes|svm|gradient_boosting|density_estimation|pca)/;

const ACTIVATION: Record<string, string> = { relu: "ReLU", softmax: "softmax", sigmoid: "sigmoid", tanh: "tanh", gelu: "GELU", none: "no activation", linear: "no activation", leaky_relu: "leaky ReLU", swish: "SiLU" };
const act = (value: unknown) => (typeof value === "string" && value ? (ACTIVATION[value] ?? value) : null);
const num = (value: unknown) => (value === undefined || value === null || value === "" ? null : Number(value));

/** One layer in words. */
export function describeLayer(node: MethodsDesign["nodes"][number]): string {
  const c = node.config ?? {};
  const type = String(node.type ?? "layer");
  const k = num(c.kernel_size);
  switch (type) {
    case "dense": return `a dense layer of ${c.units ?? "?"} units${act(c.activation) ? ` with ${act(c.activation)}` : ""}`;
    case "conv2d": return `a ${k ?? 3} × ${k ?? 3} convolution with ${c.out_channels ?? "?"} filters${act(c.activation) && c.activation !== "none" ? ` and ${act(c.activation)}` : ""}`;
    case "conv1d": return `a 1-D convolution of width ${k ?? 3} with ${c.out_channels ?? "?"} filters`;
    case "max_pool2d": return `${k ?? 2} × ${k ?? 2} max pooling`;
    case "avg_pool2d": return `${k ?? 2} × ${k ?? 2} average pooling`;
    case "global_avg_pool2d": return "global average pooling";
    case "dropout": return `dropout at ${c.p ?? 0.5}`;
    case "batch_norm": return "batch normalization";
    case "layer_norm": return "layer normalization";
    case "flatten": return "a flatten step";
    case "lstm": return `an LSTM of ${c.hidden_size ?? "?"} units`;
    case "gru": return `a GRU of ${c.hidden_size ?? "?"} units`;
    case "embedding": return `an embedding of ${c.embedding_dim ?? "?"} dimensions`;
    case "relu": return "a ReLU activation";
    case "softmax": return "a softmax";
    default: return `a ${type.replace(/_/g, " ")} layer`;
  }
}

function kindOf(layers: MethodsDesign["nodes"]): string {
  const types = new Set(layers.map((n) => String(n.type)));
  if ([...types].some((t) => /^conv/.test(t))) return "convolutional neural network";
  if ([...types].some((t) => ["lstm", "gru", "simple_rnn"].includes(t))) return "recurrent neural network";
  if (types.size > 0 && [...types].every((t) => ["dense", "dropout", "batch_norm", "layer_norm", "flatten", "relu", "softmax", "sigmoid"].includes(t))) return "feed-forward neural network";
  return "neural network";
}

function trainingSentence(design: MethodsDesign | null, capsule: Capsule): { text: string; from: string[] } | null {
  const settings = capsule.training.settings;
  const epochs = num(settings.epochs);
  const batch = num(settings.batchSize);
  if (epochs === null && batch === null) return null;
  const nodes = design?.nodes ?? [];
  const optimizer = nodes.find((n) => ["adam", "adamw", "sgd", "rmsprop"].includes(String(n.type)));
  const name = optimizer ? { adam: "Adam", adamw: "AdamW", sgd: "stochastic gradient descent", rmsprop: "RMSprop" }[String(optimizer.type)] : "Adam";
  const lr = num(optimizer?.config?.lr) ?? (optimizer ? (String(optimizer.type) === "sgd" ? 0.01 : 0.001) : 0.001);
  const lossNode = nodes.find((n) => ["cross_entropy", "mse_loss", "bce_loss"].includes(String(n.type)));
  const loss = lossNode ? { cross_entropy: "categorical cross-entropy", mse_loss: "mean squared error", bce_loss: "binary cross-entropy" }[String(lossNode.type)] : capsule.data?.classes ? "categorical cross-entropy" : "mean squared error";
  const bits = [`Training used ${name} (learning rate ${lr})`, batch !== null ? `with batch size ${batch}` : "", epochs !== null ? `for ${epochs} epochs` : "", `and ${loss} loss`].filter(Boolean);
  return { text: `${bits.join(" ")}.`, from: ["training.settings", "design"] };
}

/** The model and training sentences of a LoRA run on a kernel, which has a base model and an adapter in place of layers. */
function kernelSentences(capsule: Capsule): { sentences: MethodsSentence[]; notRecorded: string[] } {
  const s = capsule.training.settings;
  const env = capsule.environment;
  const sentences: MethodsSentence[] = [];
  const notRecorded: string[] = [];
  const base = typeof s.baseModel === "string" && s.baseModel ? s.baseModel : null;
  const lora = [num(s.loraR) !== null ? `rank ${s.loraR}` : null, num(s.loraAlpha) !== null ? `alpha ${s.loraAlpha}` : null, num(s.loraDropout) !== null ? `dropout ${s.loraDropout}` : null].filter(Boolean).join(", ");
  if (base) sentences.push({ text: `We fine-tuned ${base} with LoRA${lora ? ` (${lora})` : ""}.`, from: ["training.settings"] });
  else notRecorded.push("the base model");
  const python = env.python;
  const packages = ["torch", "transformers", "peft"].flatMap((name) => (python?.packages?.[name] ? [`${name} ${python.packages[name]}`] : []));
  const where = python ? `Python ${python.version ?? ""}${packages.length ? ` with ${packages.join(", ")}` : ""} on ${python.device ?? "an unnamed device"}, from DLWAY ${env.dlway.version}` : `DLWAY ${env.dlway.version}`;
  const bits = [`Training used the Hugging Face Trainer`, num(s.learningRate) !== null ? `with learning rate ${s.learningRate}` : "", num(s.batchSize) !== null ? `batch size ${s.batchSize}` : "", num(s.epochs) !== null ? `for ${s.epochs} epochs` : "", num(s.maxLength) !== null ? `(texts cut at ${s.maxLength} tokens)` : ""].filter(Boolean);
  sentences.push({ text: `${bits.join(" ")}, in ${where}.`, from: ["training.settings", "environment"] });
  if (!python) notRecorded.push("the Python and library versions of the kernel");
  notRecorded.push("a seed for the new layers (a repeat does not start from the same weights)");
  return { sentences, notRecorded };
}

/** A fine-tune in the browser: a base model, and what was trained of it. */
function browserFineTuneSentences(capsule: Capsule): { sentences: MethodsSentence[]; notRecorded: string[] } {
  const s = capsule.training.settings;
  const base = typeof s.baseModel === "string" && s.baseModel ? s.baseModel : null;
  const sentences: MethodsSentence[] = [];
  if (base) sentences.push({ text: s.method === "head" ? `We trained new layers on the vectors of ${base} (the encoder itself unchanged).` : `We continued training ${base} on new data.`, from: ["training.settings"] });
  const bits = [`Training ran in the browser with TensorFlow.js, from DLWAY ${capsule.environment.dlway.version}`, num(s.learningRate) !== null ? `with learning rate ${s.learningRate}` : "", num(s.batchSize) !== null ? `batch size ${s.batchSize}` : "", num(s.epochs) !== null ? `for up to ${s.epochs} epochs` : ""].filter(Boolean);
  sentences.push({ text: `${bits.join(", ")}.`, from: ["training.settings", "environment"] });
  return { sentences, notRecorded: [...(base ? [] : ["the base model"]), "a seed (a repeat does not start from the same weights)"] };
}

/** The Methods text of a run. `design` is the layers and settings the run started from. */
export function methodsOf(capsule: Capsule, design: MethodsDesign | null): Methods {
  const sentences: MethodsSentence[] = [];
  const notRecorded: string[] = [];
  const env = capsule.environment;
  const layers = (design?.nodes ?? []).filter((n) => !NOT_LAYERS.has(String(n.type)));

  // The model.
  const kernel = capsule.run.kind === "finetune-kernel" ? kernelSentences(capsule) : capsule.run.kind === "finetune-browser" ? browserFineTuneSentences(capsule) : null;
  const classical = (design?.nodes ?? []).find((n) => CLASSICAL.test(String(n.type)));
  if (kernel) {
    sentences.push(...kernel.sentences);
    notRecorded.push(...kernel.notRecorded);
  } else if (classical) {
    sentences.push({ text: `We fitted a ${String(classical.type).replace(/_/g, " ")} model.`, from: ["design"] });
  } else if (layers.length > 0) {
    const params = capsule.design?.parameters;
    sentences.push({ text: `We trained a ${kindOf(layers)} (${layers.map(describeLayer).join(", then ")}${params ? `; ${params.toLocaleString("en-US")} parameters` : ""}).`, from: ["design", ...(params ? ["design.parameters"] : [])] });
  } else {
    notRecorded.push("the layers of the model (the run did not keep its design)");
  }

  // The data.
  const data = capsule.data;
  if (data) {
    const fromText = data.versionNumber ? ` v${data.versionNumber}` : "";
    const hash = data.contentHash ? `; SHA-256 ${data.contentHash.slice(7, 15)}…` : "";
    const task = data.target ? `, predicting ${data.target}${data.classes ? ` (${data.classes.length} classes)` : ""} from ${data.features.length} feature${data.features.length === 1 ? "" : "s"}` : "";
    sentences.push({ text: `The data were ${data.name}${fromText} (${data.rows.toLocaleString("en-US")} rows${hash})${task}.`, from: ["data.name", "data.rows", ...(data.contentHash ? ["data.contentHash"] : []), ...(data.target ? ["data.target", "data.features"] : [])] });
    if (data.split.method === "held-out" && data.split.fraction !== null) sentences.push({ text: `Rows were split ${Math.round((1 - (data.split.fraction ?? 0)) * 100)}/${Math.round((data.split.fraction ?? 0) * 100)} into training and validation sets${kernel && !data.classes ? " at random" : ", stratified by class"}${data.split.seed !== null ? `, with seed ${data.split.seed}` : ""}.`, from: ["data.split"] });
    else if (data.split.method === "column") sentences.push({ text: "Rows were assigned to training, validation and test sets by the data's own split column.", from: ["data.split"] });
    if (!data.contentHash) notRecorded.push("the hash of the data (the run did not hash its rows)");
    if (!data.versionNumber) notRecorded.push("which version of the data the run read");
  } else {
    notRecorded.push("which data the run read");
  }

  // Training.
  const training = classical || kernel ? null : trainingSentence(design, capsule);
  if (training) {
    const seeded = capsule.training.seeded && capsule.training.seed !== null;
    const where = env.tfjs ? `in TensorFlow.js ${env.tfjs.version ?? ""}${env.tfjs.backend ? ` on the ${env.tfjs.backend} backend` : ""}${env.gpu?.description ? ` (${env.gpu.description})` : ""} in DLWAY ${env.dlway.version}` : `in DLWAY ${env.dlway.version}`;
    sentences.push({ text: `${training.text.slice(0, -1)}, ${where}${seeded ? `, with seed ${capsule.training.seed}` : ""}.`, from: [...training.from, "environment", ...(seeded ? ["training.seed"] : [])] });
    if (!env.tfjs) notRecorded.push("the TensorFlow.js version and backend");
    if (!seeded) notRecorded.push("a seed (the run was not seeded, so it cannot be repeated exactly)");
  } else if (classical && capsule.training.seeded) {
    sentences.push({ text: `The fit used seed ${capsule.training.seed}, in DLWAY ${env.dlway.version}.`, from: ["training.seed", "environment.dlway"] });
  }

  // What the check of the data found, when it ran before the run (lib/dataHub/integrity): only what was recorded.
  const integrity = capsule.training.settings.integrity as { revision?: number; score?: number; blocking?: unknown; trainedAnyway?: boolean; splitSource?: string } | undefined;
  if (integrity && typeof integrity.score === "number") {
    const blocking = Array.isArray(integrity.blocking) ? integrity.blocking.length : 0;
    const split = integrity.splitSource === "column" ? "the data's own split" : integrity.splitSource === "simulated" ? "the split the run would make" : "no split";
    sentences.push({
      text: `An automated check of the data before training scored it ${integrity.score} of 100 on ${split}${blocking === 0 ? ", and found nothing that would make the results unreliable" : `, and found ${blocking} problem${blocking === 1 ? "" : "s"} that could make the results look better than they are${integrity.trainedAnyway ? "; the run went on regardless" : ""}`}.`,
      from: ["training.settings.integrity"],
    });
  } else if (!kernel) notRecorded.push("whether the data was checked for copies between training and test, and for a feature that is the answer");

  // Results.
  const m = capsule.results.metrics;
  const parts = [m.valAccuracy !== undefined ? `a validation accuracy of ${m.valAccuracy.toFixed(3)}` : m.accuracy !== undefined ? `an accuracy of ${m.accuracy.toFixed(3)}` : null, m.valLoss !== undefined ? `validation loss ${m.valLoss.toFixed(3)}` : m.loss !== undefined ? `loss ${m.loss.toFixed(3)}` : null].filter(Boolean);
  if (parts.length > 0) sentences.push({ text: `The model reached ${parts[0]}${parts[1] ? ` (${parts[1]})` : ""}.`, from: ["results.metrics"] });
  else notRecorded.push("the run's final metrics");

  // The capsule itself.
  sentences.push({ text: `The run is recorded in capsule ${capsule.hash.slice(0, 15)}…, which holds the script it ran, the hash of its data, its settings and the environment it ran in.`, from: ["hash", "code"] });
  if (capsule.capsuleVersion === 0) notRecorded.push("the script that ran, the environment and the seed (this run was made before runs recorded a capsule)");

  const body = sentences.map((s) => s.text).join(" ");
  const markdown = `${body}${notRecorded.length ? `\n\n**Not recorded:** ${notRecorded.join("; ")}.` : ""}\n`;
  const escape = (text: string) => text.replace(/[\\{}$&#_%^~]/g, (ch) => (ch === "\\" ? "\\textbackslash{}" : ch === "~" ? "\\textasciitilde{}" : ch === "^" ? "\\textasciicircum{}" : `\\${ch}`)).replace(/×/g, "$\\times$").replace(/…/g, "\\ldots{}");
  const latex = `${escape(body)}${notRecorded.length ? `\n\n% Not recorded: ${notRecorded.join("; ")}.` : ""}\n`;
  return { sentences, notRecorded, markdown, latex };
}
