// How many parameters a LoRA fine-tune trains, worked out from the pretrained model's own config.json —
// layer count and widths — for the architectures this is exact for. Anything else gets no figure: a
// wrong one would look as authoritative as a right one.
//
// For a LoRA adapter on a linear layer that maps `in` features to `out`, PEFT adds two matrices of rank
// r: A (r × in) and B (out × r), so r·(in + out) parameters, and no bias. A classifier's own head is
// trained too (PEFT keeps it in `modules_to_save`); the base model's other weights are not. The script
// prints the exact count when it runs (`print_trainable_parameters`), which is the figure to trust; this
// is the one to plan with.

import { loraTargetModules } from "./hfFineTuneCodeGenerator";

export interface HubFigures {
  /** The parameters of the adapters. */
  lora: number;
  /** The parameters of a classifier's head, which is trained alongside; 0 for a language model. Null when the classes are not known yet. */
  head: number | null;
  /** The two together; null while the head's size is not known. */
  trainable: number | null;
}

const number = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null);

interface Linear {
  in: number;
  out: number;
}

interface Architecture {
  layers: number;
  /** Each module name this architecture can be adapted at, with the shape of the linear layer. */
  modules: Record<string, Linear>;
  /** The trainable parameters of a classification head with `classes` outputs. */
  head: (classes: number) => number;
}

function architecture(modelType: string, config: Record<string, unknown>): Architecture | null {
  const family = modelType.toLowerCase().replace(/-/g, "_");
  switch (family) {
    case "distilbert": {
      const layers = number(config.n_layers);
      const d = number(config.dim);
      const hidden = number(config.hidden_dim);
      if (!layers || !d) return null;
      const square = { in: d, out: d };
      return {
        layers,
        modules: { q_lin: square, k_lin: square, v_lin: square, out_lin: square, ...(hidden ? { lin1: { in: d, out: hidden }, lin2: { in: hidden, out: d } } : null) },
        head: (classes) => d * classes + classes,
      };
    }
    case "bert":
    case "electra": {
      const layers = number(config.num_hidden_layers);
      const h = number(config.hidden_size);
      if (!layers || !h) return null;
      const square = { in: h, out: h };
      // BERT's classifier is one linear layer on the pooled output; ELECTRA's is a dense layer and an output projection.
      return { layers, modules: { query: square, key: square, value: square }, head: family === "bert" ? (classes) => h * classes + classes : (classes) => h * h + h + h * classes + classes };
    }
    case "roberta":
    case "xlm_roberta": {
      const layers = number(config.num_hidden_layers);
      const h = number(config.hidden_size);
      if (!layers || !h) return null;
      const square = { in: h, out: h };
      return { layers, modules: { query: square, key: square, value: square }, head: (classes) => h * h + h + h * classes + classes };
    }
    case "gpt2": {
      const layers = number(config.n_layer);
      const d = number(config.n_embd);
      if (!layers || !d) return null;
      // GPT-2's attention is one fused layer producing queries, keys and values together; its classification head has no bias.
      return { layers, modules: { c_attn: { in: d, out: 3 * d } }, head: (classes) => d * classes };
    }
    case "llama":
    case "mistral":
    case "qwen2":
    case "gemma":
    case "gemma2": {
      const layers = number(config.num_hidden_layers);
      const h = number(config.hidden_size);
      const heads = number(config.num_attention_heads);
      if (!layers || !h || !heads) return null;
      const kv = number(config.num_key_value_heads) ?? heads;
      const headDim = number(config.head_dim) ?? h / heads;
      if (!Number.isInteger(headDim)) return null;
      return {
        layers,
        modules: { q_proj: { in: h, out: heads * headDim }, k_proj: { in: h, out: kv * headDim }, v_proj: { in: h, out: kv * headDim }, o_proj: { in: heads * headDim, out: h } },
        head: (classes) => h * classes,
      };
    }
    default:
      return null;
  }
}

export interface FigureInput {
  /** The Hub's `model_type`. */
  modelType: string | null | undefined;
  /** The model's config.json. */
  config: Record<string, unknown> | null | undefined;
  r: number;
  /** The layers adapted, when named; the architecture's attention layers otherwise. */
  targets?: string[] | null;
  task: string;
  /** How many classes a classifier has; null while that is not known. */
  classes: number | null;
  /** Whether the task trains a classification head (a classifier) or only adapters (a language model). */
  labelled: boolean;
}

/** The trainable parameters of an adapter on this model, or null where this cannot say exactly. */
export function hubFigures(input: FigureInput): HubFigures | null {
  if (!input.modelType || !input.config || !(input.r >= 1)) return null;
  const shape = architecture(input.modelType, input.config);
  if (!shape) return null;
  const names = input.targets && input.targets.length > 0 ? input.targets : loraTargetModules(input.modelType);
  if (!names) return null;
  let perLayer = 0;
  for (const name of names) {
    const linear = shape.modules[name];
    // A module this does not know the shape of — or one that occurs more than once per layer — is not guessed at.
    if (!linear) return null;
    perLayer += input.r * (linear.in + linear.out);
  }
  const lora = perLayer * shape.layers;
  const head = input.labelled ? (input.classes && input.classes > 0 ? shape.head(input.classes) : null) : 0;
  return { lora, head, trainable: head === null ? null : lora + head };
}
