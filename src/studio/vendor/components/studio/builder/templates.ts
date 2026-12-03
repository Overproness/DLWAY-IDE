// Preset model templates for the Model Builder canvas

import type { BuilderNodeData, Connection } from "./BuilderCanvas";
import type { TrainingSettings } from "./types";

export interface Template {
  name: string;
  description: string;
  category: string;
  nodes: Omit<BuilderNodeData, "id">[];
  connections: [number, number][]; // [fromIndex, toIndex]
  /** Training settings the template is meant to be run with, set when it is loaded. */
  training?: Partial<TrainingSettings>;
}

function n(type: string, x: number, y: number, config?: Record<string, string | number>): Omit<BuilderNodeData, "id"> {
  return { type, x, y, config: config || {} };
}

export const TEMPLATES: Template[] = [
  {
    name: "Simple CNN (MNIST)",
    description: "Classic CNN for digit classification",
    category: "Vision",
    nodes: [
      n("input", 400, 40, { shape: "28,28,1" }),
      n("conv2d", 400, 160, { out_channels: 32, kernel_size: 3, stride: 1, padding: "same", activation: "relu" }),
      n("max_pool2d", 400, 280, { kernel_size: 2, stride: 2 }),
      n("conv2d", 400, 400, { out_channels: 64, kernel_size: 3, stride: 1, padding: "same", activation: "relu" }),
      n("max_pool2d", 400, 520, { kernel_size: 2, stride: 2 }),
      n("flatten", 400, 640),
      n("dense", 400, 760, { units: 128, activation: "relu", use_bias: "true" }),
      n("dropout", 400, 880, { p: 0.5 }),
      n("dense", 400, 1000, { units: 10, activation: "softmax", use_bias: "true" }),
      n("cross_entropy", 400, 1120, { label_smoothing: 0 }),
    ],
    connections: [[0,1],[1,2],[2,3],[3,4],[4,5],[5,6],[6,7],[7,8],[8,9]],
  },
  {
    name: "ResNet Block",
    description: "Residual block with skip connection",
    category: "Vision",
    nodes: [
      n("input", 400, 40, { shape: "32,32,64" }),
      n("conv2d", 400, 180, { out_channels: 64, kernel_size: 3, stride: 1, padding: "same", activation: "relu" }),
      n("batch_norm", 400, 300, { num_features: 64, momentum: 0.1 }),
      n("conv2d", 400, 420, { out_channels: 64, kernel_size: 3, stride: 1, padding: "same", activation: "none" }),
      n("batch_norm", 400, 540, { num_features: 64, momentum: 0.1 }),
      n("add", 400, 680),
      n("relu", 400, 800),
    ],
    connections: [[0,1],[1,2],[2,3],[3,4],[4,5],[0,5],[5,6]],
  },
  {
    name: "LSTM Text Classifier",
    description: "LSTM-based sequence classifier",
    category: "NLP",
    nodes: [
      n("input", 400, 40, { shape: "128" }),
      n("embedding", 400, 160, { num_embeddings: 10000, embedding_dim: 256 }),
      n("lstm", 400, 300, { hidden_size: 128, num_layers: 2, bidirectional: "true", dropout: 0.3 }),
      n("dense", 400, 440, { units: 64, activation: "relu", use_bias: "true" }),
      n("dropout", 400, 560, { p: 0.5 }),
      n("dense", 400, 680, { units: 5, activation: "softmax", use_bias: "true" }),
      n("cross_entropy", 400, 800),
    ],
    connections: [[0,1],[1,2],[2,3],[3,4],[4,5],[5,6]],
  },
  {
    name: "Transformer Encoder",
    description: "Standard transformer encoder stack",
    category: "NLP",
    nodes: [
      n("input", 400, 40, { shape: "512,128" }),
      n("positional_encoding", 400, 160, { max_len: 512, d_model: 512 }),
      n("transformer_encoder", 400, 320, { d_model: 512, nhead: 8, num_layers: 6, dim_feedforward: 2048, dropout: 0.1 }),
      n("layer_norm", 400, 480, { normalized_shape: "512" }),
      n("dense", 400, 600, { units: 256, activation: "relu", use_bias: "true" }),
      n("dense", 400, 720, { units: 10, activation: "softmax", use_bias: "true" }),
    ],
    connections: [[0,1],[1,2],[2,3],[3,4],[4,5]],
  },
  {
    name: "Hugging Face text classifier",
    description: "Fine-tune a pretrained text model with a LoRA adapter, written as a script to run on a GPU machine or in Colab",
    category: "NLP",
    nodes: [
      n("hf_text", 400, 40),
      n("hf_pretrained", 400, 160, { modelId: "distilbert/distilbert-base-uncased" }),
      n("hf_lora", 400, 280),
      n("hf_head", 400, 400, { task: "text-classification" }),
      n("output", 400, 520),
    ],
    connections: [[0,1],[1,2],[2,3],[3,4]],
    training: { epochs: 3, batchSize: 8 },
  },
  {
    name: "Head on a text encoder",
    description: "A pretrained encoder reads each text once, in your browser, and the layers after it are trained on what it reads. Quick, and the encoder is not changed",
    category: "NLP",
    nodes: [
      n("hf_text", 400, 40),
      n("hf_pretrained", 400, 160, { modelId: "Xenova/all-MiniLM-L6-v2" }),
      // One sigmoid unit is the builder's own way to say two classes; choosing a column with more classes asks for a unit for each, and says so.
      n("dense", 400, 280, { units: 1, activation: "sigmoid", use_bias: "true" }),
      n("output", 400, 400),
    ],
    connections: [[0,1],[1,2],[2,3]],
    training: { epochs: 40, batchSize: 32, earlyStoppingEnabled: true, earlyStoppingPatience: 5 },
  },
  {
    name: "Head on a picture encoder",
    description: "A pretrained picture encoder reads each picture once, in your browser, and the layers after it are trained on what it reads. For a table of pictures from a folder dropped on the Data Hub; the encoder is not changed",
    category: "Vision",
    nodes: [
      n("hf_image", 400, 40, { column: "media_ref" }),
      n("hf_pretrained", 400, 160, { modelId: "Xenova/dinov2-small" }),
      // As the text template: one sigmoid unit says two classes, and a column with more classes asks for a unit for each, and says so.
      n("dense", 400, 280, { units: 1, activation: "sigmoid", use_bias: "true" }),
      n("output", 400, 400),
    ],
    connections: [[0,1],[1,2],[2,3]],
    training: { epochs: 40, batchSize: 32, earlyStoppingEnabled: true, earlyStoppingPatience: 5 },
  },
  {
    name: "Autoencoder",
    description: "Symmetric encoder-decoder network",
    category: "Generative",
    nodes: [
      n("input", 400, 40, { shape: "784" }),
      n("dense", 400, 160, { units: 256, activation: "relu", use_bias: "true" }),
      n("dense", 400, 280, { units: 64, activation: "relu", use_bias: "true" }),
      n("dense", 400, 400, { units: 16, activation: "relu", use_bias: "true" }),
      n("dense", 400, 520, { units: 64, activation: "relu", use_bias: "true" }),
      n("dense", 400, 640, { units: 256, activation: "relu", use_bias: "true" }),
      n("dense", 400, 760, { units: 784, activation: "sigmoid", use_bias: "true" }),
      n("mse_loss", 400, 880),
    ],
    connections: [[0,1],[1,2],[2,3],[3,4],[4,5],[5,6],[6,7]],
  },
  {
    name: "GPT-style Decoder",
    description: "Causal transformer decoder for language modeling",
    category: "NLP",
    nodes: [
      n("input", 400, 40, { shape: "1024" }),
      n("embedding", 400, 160, { num_embeddings: 50000, embedding_dim: 768 }),
      n("positional_encoding", 400, 300, { max_len: 1024, d_model: 768 }),
      n("transformer_encoder", 400, 460, { d_model: 768, nhead: 12, num_layers: 12, dim_feedforward: 3072, dropout: 0.1 }),
      n("layer_norm", 400, 620, { normalized_shape: "768" }),
      n("dense", 400, 740, { units: 50000, activation: "none", use_bias: "true" }),
      n("cross_entropy", 400, 860),
    ],
    connections: [[0,1],[1,2],[2,3],[3,4],[4,5],[5,6]],
  },
  {
    name: "GAN",
    description: "Generator + Discriminator adversarial network",
    category: "Generative",
    nodes: [
      // Generator
      n("input", 200, 40, { shape: "100" }),
      n("dense", 200, 160, { units: 256, activation: "relu", use_bias: "true" }),
      n("dense", 200, 280, { units: 512, activation: "relu", use_bias: "true" }),
      n("dense", 200, 400, { units: 784, activation: "tanh", use_bias: "true" }),
      // Discriminator
      n("input", 600, 40, { shape: "784" }),
      n("dense", 600, 160, { units: 512, activation: "leaky_relu", use_bias: "true" }),
      n("dropout", 600, 280, { p: 0.3 }),
      n("dense", 600, 400, { units: 256, activation: "leaky_relu", use_bias: "true" }),
      n("dense", 600, 520, { units: 1, activation: "sigmoid", use_bias: "true" }),
      n("bce_loss", 600, 640),
    ],
    connections: [[0,1],[1,2],[2,3],[4,5],[5,6],[6,7],[7,8],[8,9]],
  },
];

export function instantiateTemplate(template: Template): { nodes: BuilderNodeData[]; connections: Connection[] } {
  const nodes: BuilderNodeData[] = template.nodes.map((n, i) => ({
    ...n,
    id: `template_${i}_${Date.now()}`,
  }));

  // A layer's inputs arrive on its ports in the order the template lists them, so the two inputs
  // of a merge take two ports rather than sharing the first.
  const portsTaken = new Map<number, number>();
  const connections: Connection[] = template.connections.map(([from, to], i) => {
    const toPort = portsTaken.get(to) ?? 0;
    portsTaken.set(to, toPort + 1);
    return { id: `conn_${i}_${Date.now()}`, fromNode: nodes[from].id, fromPort: 0, toNode: nodes[to].id, toPort };
  });

  return { nodes, connections };
}
