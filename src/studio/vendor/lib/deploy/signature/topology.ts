// What the saved topology says about a model's outputs: how many numbers each answers with and what it ends in. That is
// what tells a binary model (one sigmoid unit) from a regression model (one linear unit) from a classifier (a softmax over
// n units), none of which the artifact records on its own. Read defensively: TF.js writes a Keras-style topology, and a
// layer this does not recognise only means that output's form is unknown, never a failure.

export interface OutputForm {
  /** How many numbers the output has, or null when it could not be told. */
  units: number | null;
  /** The activation the output ends in ("softmax", "sigmoid", "linear"…), or null when it could not be told. */
  activation: string | null;
}

interface LayerJson {
  class_name?: string;
  name?: string;
  config?: Record<string, unknown>;
  inbound_nodes?: unknown;
}

const asRecord = (value: unknown): Record<string, unknown> | null => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null);

/** The model's config, whether the topology is the config itself, or wrapped as a Keras file's `model_config`. */
function configOf(topology: unknown): { config: Record<string, unknown> | null; layers: LayerJson[]; className: string | null } {
  const root = asRecord(topology);
  const wrapped = asRecord(root?.model_config) ?? root;
  const className = typeof wrapped?.class_name === "string" ? wrapped.class_name : null;
  const rawConfig = wrapped?.config;
  // A Sequential model's config was a bare list of layers in older Keras files.
  const layers = Array.isArray(rawConfig) ? rawConfig : Array.isArray(asRecord(rawConfig)?.layers) ? (asRecord(rawConfig)!.layers as unknown[]) : [];
  return { config: asRecord(rawConfig), layers: layers.filter((l): l is LayerJson => !!asRecord(l)), className };
}

/** How many rows the model's first embedding table has (its `input_dim`): the ids a text may be turned into are 0 up to one less than that. Null when the model has no embedding or it could not be read. */
export function embeddingRows(topology: unknown): number | null {
  const { layers } = configOf(topology);
  const embedding = layers.find((l) => l.class_name === "Embedding");
  const rows = embedding?.config?.input_dim;
  return typeof rows === "number" && Number.isInteger(rows) && rows > 0 ? rows : null;
}

const nameOf = (layer: LayerJson): string | null => (typeof layer.name === "string" ? layer.name : typeof layer.config?.name === "string" ? (layer.config.name as string) : null);

/** The activation a layer ends in: its own `activation`, or what an activation layer is. */
function activationOf(layer: LayerJson): string | null {
  const cls = (layer.class_name ?? "").toLowerCase();
  if (cls === "softmax") return "softmax";
  if (cls === "relu") return "relu";
  const activation = layer.config?.activation;
  if (typeof activation === "string") return activation.toLowerCase();
  return cls === "dense" ? "linear" : null;
}

/** The layer an inbound connection of a functional model points at, or null. */
function inboundName(layer: LayerJson): string | null {
  const nodes = layer.inbound_nodes;
  if (!Array.isArray(nodes)) return null;
  const first = nodes[0];
  const edge = Array.isArray(first) ? first[0] : null;
  if (Array.isArray(edge) && typeof edge[0] === "string") return edge[0];
  const record = asRecord(first);
  const args = Array.isArray(record?.args) ? record.args : null;
  const tensor = asRecord(args?.[0]);
  const history = asRecord(tensor?.config)?.keras_history;
  return Array.isArray(history) && typeof history[0] === "string" ? history[0] : null;
}

/** The unit count at an output: its own, or that of the layer feeding an activation layer. */
function formOf(layer: LayerJson, byName: Map<string, LayerJson>, previous: LayerJson | null): OutputForm {
  const activation = activationOf(layer);
  let cursor: LayerJson | null = layer;
  for (let hop = 0; hop < 6 && cursor; hop++) {
    const units = cursor.config?.units;
    if (typeof units === "number") return { units, activation };
    const from = inboundName(cursor);
    cursor = (from ? byName.get(from) : null) ?? (hop === 0 ? previous : null);
  }
  return { units: null, activation };
}

/** The form of each output of a saved model, in output order. An empty list means the topology could not be read. */
export function outputForms(topology: unknown): OutputForm[] {
  const { config, layers, className } = configOf(topology);
  if (layers.length === 0) return [];
  const byName = new Map<string, LayerJson>();
  for (const layer of layers) {
    const name = nameOf(layer);
    if (name) byName.set(name, layer);
  }

  // A functional model names its output layers; a Sequential model's output is its last layer.
  const outputs = config?.output_layers;
  if (Array.isArray(outputs) && outputs.length > 0 && className !== "Sequential") {
    // `[[name, 0, 0], [name, 0, 0]]`, or a single `[name, 0, 0]`.
    const entries = Array.isArray(outputs[0]) ? (outputs as unknown[][]) : [outputs as unknown[]];
    return entries.map((entry) => {
      const layer = typeof entry[0] === "string" ? byName.get(entry[0]) : undefined;
      return layer ? formOf(layer, byName, null) : { units: null, activation: null };
    });
  }
  const last = layers[layers.length - 1];
  return [formOf(last, byName, layers.length > 1 ? layers[layers.length - 2] : null)];
}
