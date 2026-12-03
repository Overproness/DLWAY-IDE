// What people call the layers and their settings, built from the Model Builder's own registry so the command layer can never name a layer the canvas does not have or
// accept a value the canvas would refuse. Kind and field names come from the registry's labels, plus the words people actually use for them ("filters" for out_channels).

import { LAYER_REGISTRY, type FieldDef, type LayerDef } from "@/components/studio/builder/layerRegistry";
import type { FieldInfo, KindInfo, Vocabulary } from "./commands";

/** Layers that are not added or removed by a request: the model's ends. */
const NOT_EDITABLE = new Set(["input", "output"]);

/** What a field is called in speech, by its registry key. Anything not here is called by its label. */
const FIELD_NAMES: Record<string, string[]> = {
  units: ["units", "neurons", "nodes"],
  out_channels: ["filters", "channels", "out channels", "output channels"],
  kernel_size: ["kernel size", "kernel"],
  stride: ["stride", "strides"],
  p: ["rate", "probability", "p"],
  hidden_size: ["hidden size", "hidden units", "units"],
  num_heads: ["heads", "attention heads"],
  nhead: ["heads", "attention heads"],
  embed_dim: ["embedding size", "embed dim", "embedding dimension"],
  embedding_dim: ["embedding size", "embedding dimension"],
  num_embeddings: ["vocabulary size", "vocab size", "embeddings"],
  d_model: ["model size", "d model"],
  dim_feedforward: ["feedforward size", "feed forward size"],
  momentum: ["momentum"],
  dropout: ["dropout"],
  activation: ["activation", "activation function"],
  padding: ["padding"],
};

/** What a layer is called in speech, by its registry type, beyond its label. */
const KIND_NAMES: Record<string, string[]> = {
  dense: ["dense", "fully connected", "fc", "linear"],
  conv2d: ["conv2d", "conv 2d", "convolution", "convolutional", "conv"],
  conv1d: ["conv1d", "conv 1d"],
  max_pool2d: ["maxpool2d", "max pool 2d", "max pooling", "max pool", "maxpool"],
  avg_pool2d: ["avgpool2d", "avg pool 2d", "average pooling", "average pool", "avg pool", "avgpool"],
  global_avg_pool2d: ["globalavgpool2d", "global average pooling", "global avg pool", "global pooling"],
  batch_norm: ["batchnorm", "batch norm", "batch normalization", "batch normalisation"],
  layer_norm: ["layernorm", "layer norm", "layer normalization"],
  dropout: ["dropout", "drop out"],
  flatten: ["flatten"],
  relu: ["relu"],
  leaky_relu: ["leaky relu", "leakyrelu"],
  lstm: ["lstm"],
  gru: ["gru"],
  embedding: ["embedding", "embedding layer"],
};

/** The field a bare number after the kind's name means. */
const PRIMARY: Record<string, string> = {
  dense: "units",
  conv1d: "out_channels",
  conv2d: "out_channels",
  conv3d: "out_channels",
  dropout: "p",
  spatial_dropout1d: "p",
  spatial_dropout2d: "p",
  alpha_dropout: "p",
  max_pool1d: "kernel_size",
  max_pool2d: "kernel_size",
  avg_pool1d: "kernel_size",
  avg_pool2d: "kernel_size",
  lstm: "hidden_size",
  gru: "hidden_size",
  simple_rnn: "hidden_size",
};

const lowerWords = (text: string): string => text.replace(/([a-z])([A-Z0-9])/g, "$1 $2").replace(/[_-]+/g, " ").toLowerCase().trim();

function fieldInfo(def: FieldDef): FieldInfo | null {
  const names = [...new Set([...(FIELD_NAMES[def.key] ?? []), lowerWords(def.label), lowerWords(def.key)])];
  if (def.type === "number" || def.type === "slider") return { key: def.key, names, kind: "number", ...(def.min !== undefined ? { min: def.min } : {}), ...(def.max !== undefined ? { max: def.max } : {}) };
  if (def.type === "select" && def.options && def.options.length > 0) {
    return { key: def.key, names, kind: "choice", options: def.options.map((o) => ({ value: o.value, names: [...new Set([lowerWords(o.label.replace(/\s*\(.*\)$/, "")), lowerWords(o.value)])] })) };
  }
  return null;
}

function kindInfo(def: LayerDef): KindInfo {
  const names = [...new Set([...(KIND_NAMES[def.type] ?? []), def.label.toLowerCase(), lowerWords(def.label), lowerWords(def.type)])];
  return {
    type: def.type,
    label: def.label,
    names,
    fields: def.fields.map(fieldInfo).filter((f): f is FieldInfo => f !== null),
    ...(PRIMARY[def.type] ? { primaryField: PRIMARY[def.type] } : {}),
  };
}

/** The command layer's vocabulary: every layer the canvas can add. Built once. */
export function canvasVocabulary(layers: readonly LayerDef[] = LAYER_REGISTRY): Vocabulary {
  return { kinds: layers.filter((l) => !NOT_EDITABLE.has(l.type) && l.category !== "Annotation").map(kindInfo) };
}
