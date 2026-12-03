// The portable IR (ir.json) written out as a PyTorch module: `pytorch/model.py`.
//
// What the file promises, and the tests check against a real PyTorch:
//   • `Model().state_dict()` has exactly the keys of the IR's `parameters` (plus the integer `num_batches_tracked` that PyTorch adds to a batch-norm), because
//     every layer is a submodule named by its op id.
//   • The model takes a batch in the IR's own layout (`[N, H, W, C]` for an NHWC input, `[N, F]` for a vector), as the data is stored, and moves a feature map
//     to channel-first itself. A caller never has to know PyTorch's layout.
//   • Convolutions and poolings use the IR's four explicit padding amounts, so TensorFlow's uneven "same" padding is reproduced exactly.
//   • Kernels start from Glorot-uniform weights and zero biases: what the browser starts every layer from (docs/project-format.md, "From the canvas").
//
// The output is a pure function of the IR (and the optional header details), so it is stable under regeneration and its hash can be kept in `dlway.json`.

import type { Ir, IrOp } from "../schema";
import { IrShapeError, imageAxes, inferIrShapes, isImageLayout } from "../ir/shapes";

export class LowerError extends Error {
  constructor(
    readonly opId: string | null,
    message: string,
  ) {
    super(message);
    this.name = "LowerError";
  }
}

export interface LowerOptions {
  /** The design's name, for the header comment. */
  name?: string;
  /** `sha256:…` of the canonical JSON of ir.json. Written into the header so a model.py generated from another IR can be told. */
  irHash?: string;
}

/** Names a submodule cannot take because `torch.nn.Module` already uses them. (`self_check.py` finds any this list misses.) */
const RESERVED = new Set([
  "forward", "training", "train", "eval", "apply", "cpu", "cuda", "xpu", "mps", "ipu", "to", "to_empty", "type", "float", "double", "half", "bfloat16", "parameters", "buffers", "children",
  "modules", "named_parameters", "named_buffers", "named_children", "named_modules", "state_dict", "load_state_dict", "zero_grad", "requires_grad_", "register_buffer", "register_parameter",
  "register_module", "add_module", "get_parameter", "get_buffer", "get_submodule", "set_submodule", "extra_repr", "share_memory", "compile", "dump_patches", "call_super_init", "T_destination",
  "register_forward_hook", "register_forward_pre_hook", "register_full_backward_hook", "register_full_backward_pre_hook", "register_backward_hook", "register_state_dict_pre_hook",
  "register_load_state_dict_post_hook", "register_load_state_dict_pre_hook", "register_state_dict_post_hook", "set_extra_state", "get_extra_state",
]);

/** A number as a Python literal. */
function py(value: number): string {
  if (!Number.isFinite(value)) throw new LowerError(null, `${value} cannot be written as a Python number`);
  return String(value);
}
const tuple = (values: readonly number[]) => (values.length === 1 ? `(${py(values[0])},)` : `(${values.map(py).join(", ")})`);

/** The torch dim of an IR axis (counted without the batch, in the IR's layout) once a feature map is channel-first. */
function torchDim(axis: number, rank: number, layout: Ir["input"]["layout"]): number {
  if (rank !== 3 || !isImageLayout(layout)) return axis + 1;
  // NHWC → NCHW: H (0) is dim 2, W (1) is dim 3, C (2) is dim 1. An NCHW input is already channel-first.
  if (layout === "NCHW") return axis + 1;
  return [2, 3, 1][axis];
}

export function lowerToPyTorch(ir: Ir, options: LowerOptions = {}): string {
  let shapes: Map<string, number[]>;
  try {
    shapes = inferIrShapes(ir);
  } catch (error) {
    if (error instanceof IrShapeError) throw new LowerError(error.opId, `${error.opId} ${error.message}`);
    throw error;
  }
  const layout = ir.input.layout;
  const channelFirst = layout === "NHWC";
  for (const op of ir.ops) {
    if (RESERVED.has(op.id) || op.id.startsWith("_")) throw new LowerError(op.id, `“${op.id}” cannot be a layer name: torch.nn.Module already uses it. Rename the layer's node id.`);
  }

  /** What each value is called in forward(). */
  const name = (id: string) => `t_${id}`;
  const modules: string[] = [];
  const forward: string[] = [];
  const emit = (line: string) => forward.push(`        ${line}`);

  const first = ir.input.shape;
  const inputComment = isImageLayout(layout) ? `[N, ${first.join(", ")}] (${layout}, as the data is stored)` : `[N, ${first.join(", ")}]`;
  forward.push(`        # x: ${inputComment}`);
  if (channelFirst) emit(`${name("input")} = x.permute(0, 3, 1, 2)`);
  else emit(`${name("input")} = x`);

  for (const op of ir.ops) {
    const source = name(op.inputs[0]);
    const target = name(op.id);
    const inShape = shapes.get(op.inputs[0])!;
    const out = (expression: string, comment?: string) => emit(`${target} = ${expression}${comment ? `  # ${comment}` : ""}`);
    lowerOp(op, { source, target, inShape, rank: inShape.length, add: (line) => modules.push(`        ${line}`), emit, out, name, layout, shapes });
  }

  const outputShape = shapes.get(ir.output.id)!;
  const header = [
    '"""Generated by DLWAY from ir.json. Edits are kept, but they detach this design from the canvas.',
    "",
    options.name ? `Design: ${options.name}` : null,
    options.irHash ? `ir.json: ${options.irHash}` : null,
    `Input:  [N, ${first.join(", ")}]${isImageLayout(layout) ? ` (${layout}, as the data is stored; the model moves a feature map to channel-first itself)` : ""}`,
    `Output: [N, ${outputShape.join(", ")}], ${ir.output.kind}`,
    "",
    `state_dict() keys are exactly the \`parameters\` names of ir.json. Every layer starts from Glorot-uniform weights and zero biases${ir.ops.some((op) => op.kind === "lstm" || op.kind === "gru" || op.kind === "simple_rnn") ? " (recurrent weights orthogonal)" : ""}.`,
    '"""',
  ].filter((line): line is string => line !== null);

  return [
    ...header,
    "import torch",
    "import torch.nn.functional as F",
    "from torch import nn",
    "",
    "",
    ...(ir.ops.some((op) => op.kind === "batchnorm") ? BATCH_NORM_HELPER : []),
    ...(ir.ops.some((op) => op.kind === "lstm" || op.kind === "gru" || op.kind === "simple_rnn") ? RECURRENT_HELPER : []),
    "class Model(nn.Module):",
    "    def __init__(self):",
    "        super().__init__()",
    ...modules,
    "        self._init_weights()",
    "",
    "    def _init_weights(self):",
    "        for module in self.modules():",
    "            if isinstance(module, (nn.Linear, nn.Conv2d)):",
    "                nn.init.xavier_uniform_(module.weight)",
    "                if module.bias is not None:",
    "                    nn.init.zeros_(module.bias)",
    "",
    "    def forward(self, x):",
    ...forward,
    // A feature map goes back to the layout the data is stored in; a vector is already as it should be.
    channelFirst && outputShape.length === 3 ? `        return ${name(ir.output.id)}.permute(0, 2, 3, 1)` : `        return ${name(ir.output.id)}`,
    "",
  ].join("\n");
}

/**
 * Batch-norm as TensorFlow.js trains it. The browser updates a batch-norm's running variance with the *biased* batch variance, and PyTorch's own layer with
 * the *unbiased* one, so a model trained here would end with other statistics than the same model trained there (the difference is a factor of n/(n-1) at
 * every step: large for a small batch). This is the browser's rule, with the same `state_dict()` keys and the same inference as `torch.nn.BatchNorm`.
 */
const BATCH_NORM_HELPER = [
  "def _batch_norm_forward(self, x):",
  "    if not self.training:",
  "        return F.batch_norm(x, self.running_mean, self.running_var, self.weight, self.bias, False, 0.0, self.eps)",
  "    dims = [0] + list(range(2, x.dim()))",
  "    mean = x.mean(dim=dims)",
  "    variance = x.var(dim=dims, correction=0)",
  "    with torch.no_grad():",
  "        self.running_mean.mul_(1 - self.momentum).add_(mean, alpha=self.momentum)",
  "        self.running_var.mul_(1 - self.momentum).add_(variance, alpha=self.momentum)",
  "        self.num_batches_tracked.add_(1)",
  "    shape = [1, -1] + [1] * (x.dim() - 2)",
  "    return (x - mean.view(shape)) / torch.sqrt(variance.view(shape) + self.eps) * self.weight.view(shape) + self.bias.view(shape)",
  "",
  "",
  "class BatchNorm1d(nn.BatchNorm1d):",
  "    forward = _batch_norm_forward",
  "",
  "",
  "class BatchNorm2d(nn.BatchNorm2d):",
  "    forward = _batch_norm_forward",
  "",
  "",
];

/**
 * TensorFlow.js's recurrent layers. PyTorch's own differ (a sigmoid where TensorFlow.js has a hard sigmoid, two biases per gate, the GRU's reset gate applied after the recurrent
 * weights), so the same weights would not give the same answers. This is TensorFlow.js's arithmetic, step by step, with its weight layout.
 */
const RECURRENT_HELPER = [
  "def _hard_sigmoid(x):",
  "    return torch.clamp(0.2 * x + 0.5, 0.0, 1.0)",
  "",
  "",
  "class TfRecurrent(nn.Module):",
  '    """An LSTM, GRU or SimpleRNN as TensorFlow.js computes it, over x of shape [N, steps, features]."""',
  "",
  "    def __init__(self, kind, features, units, return_sequences, bidirectional=False, dropout=0.0):",
  "        super().__init__()",
  "        self.kind, self.units, self.return_sequences = kind, units, return_sequences",
  '        self.sides = ["forward_", "backward_"] if bidirectional else [""]',
  "        self.drop = nn.Dropout(dropout)",
  '        gates = {"lstm": 4, "gru": 3, "simple_rnn": 1}[kind]',
  "        for side in self.sides:",
  "            kernel = nn.Parameter(torch.empty(features, gates * units))",
  "            recurrent = nn.Parameter(torch.empty(units, gates * units))",
  "            bias = nn.Parameter(torch.zeros(gates * units))",
  "            nn.init.xavier_uniform_(kernel)",
  "            nn.init.orthogonal_(recurrent)",
  '            if kind == "lstm":',
  "                with torch.no_grad():",
  "                    bias[units : 2 * units] = 1.0  # as TensorFlow.js starts the forget gate",
  '            setattr(self, side + "kernel", kernel)',
  '            setattr(self, side + "recurrent_kernel", recurrent)',
  '            setattr(self, side + "bias", bias)',
  "",
  "    def _run(self, x, side):",
  '        recurrent = getattr(self, side + "recurrent_kernel")',
  '        projected = x @ getattr(self, side + "kernel") + getattr(self, side + "bias")',
  "        u = self.units",
  "        h = projected.new_zeros(x.shape[0], u)",
  "        c = projected.new_zeros(x.shape[0], u)",
  "        outputs = []",
  "        for t in range(x.shape[1]):",
  "            p = projected[:, t]",
  '            if self.kind == "lstm":',
  "                i, f, g, o = (p + h @ recurrent).split(u, dim=1)",
  "                c = _hard_sigmoid(f) * c + _hard_sigmoid(i) * torch.tanh(g)",
  "                h = _hard_sigmoid(o) * torch.tanh(c)",
  '            elif self.kind == "gru":',
  "                z, r = _hard_sigmoid(p[:, : 2 * u] + h @ recurrent[:, : 2 * u]).split(u, dim=1)",
  "                candidate = torch.tanh(p[:, 2 * u :] + (r * h) @ recurrent[:, 2 * u :])",
  "                h = z * h + (1 - z) * candidate",
  "            else:",
  "                h = torch.tanh(p + h @ recurrent)",
  "            outputs.append(h)",
  "        return torch.stack(outputs, dim=1)",
  "",
  "    def forward(self, x):",
  "        x = self.drop(x)",
  "        forward = self._run(x, self.sides[0])",
  "        if len(self.sides) == 1:",
  "            return forward if self.return_sequences else forward[:, -1]",
  "        backward = self._run(x.flip(1), self.sides[1])",
  "        if self.return_sequences:",
  "            return torch.cat([forward, backward.flip(1)], dim=2)",
  "        return torch.cat([forward[:, -1], backward[:, -1]], dim=1)",
  "",
  "",
];

interface Context {
  source: string;
  target: string;
  inShape: number[];
  rank: number;
  layout: Ir["input"]["layout"];
  shapes: Map<string, number[]>;
  add: (line: string) => void;
  emit: (line: string) => void;
  out: (expression: string, comment?: string) => void;
  name: (id: string) => string;
}

function lowerOp(op: IrOp, c: Context): void {
  const attr = `self.${op.id}`;
  const symmetric = (pads: readonly number[]) => pads[0] === pads[2] && pads[1] === pads[3];
  const padded = (pads: readonly number[], value?: string) => `F.pad(${c.source}, (${pads[1]}, ${pads[3]}, ${pads[0]}, ${pads[2]})${value ? `, value=${value}` : ""})`;
  const none = (pads: readonly number[]) => pads.every((p) => p === 0);

  switch (op.kind) {
    case "dense":
      c.add(`${attr} = nn.Linear(${c.inShape[0]}, ${op.params.units}, bias=${op.params.bias ? "True" : "False"})`);
      c.out(`${attr}(${c.source})`);
      return;

    case "conv2d": {
      const { pads } = op.params.padding;
      const channelsIn = c.inShape[imageAxes(c.layout).c];
      const inline = none(pads) || symmetric(pads);
      c.add(
        `${attr} = nn.Conv2d(${channelsIn}, ${op.params.filters}, kernel_size=${tuple(op.params.kernel)}, stride=${tuple(op.params.stride)}, padding=${inline ? tuple([pads[0], pads[1]]) : "0"}, dilation=${tuple(op.params.dilation)}, bias=${op.params.bias ? "True" : "False"})`,
      );
      c.out(`${attr}(${inline ? c.source : padded(pads)})`, inline ? undefined : "uneven padding, written out");
      return;
    }

    case "maxpool2d": {
      const { pads } = op.params.padding;
      c.add(`${attr} = nn.MaxPool2d(kernel_size=${tuple(op.params.kernel)}, stride=${tuple(op.params.stride)}, padding=0)`);
      c.out(`${attr}(${none(pads) ? c.source : padded(pads, 'float("-inf")')})`);
      return;
    }

    case "avgpool2d": {
      const { pads } = op.params.padding;
      if (!none(pads) && !symmetric(pads)) throw new LowerError(op.id, `${op.id}: average pooling with uneven padding is not carried yet.`);
      c.add(
        `${attr} = nn.AvgPool2d(kernel_size=${tuple(op.params.kernel)}, stride=${tuple(op.params.stride)}, padding=${tuple([pads[0], pads[1]])}, count_include_pad=${op.params.countIncludePad ? "True" : "False"})`,
      );
      c.out(`${attr}(${c.source})`);
      return;
    }

    case "globalavgpool2d":
      c.out(`${c.source}.mean(dim=(2, 3))`, "global average pooling");
      return;

    case "reshape":
      c.out(`${c.source}.reshape(${c.source}.shape[0], ${op.params.shape.join(", ")})`);
      return;

    case "flatten":
      c.out(`${c.source}.flatten(1)`, c.rank === 3 ? "C·H·W order" : undefined);
      return;

    case "batchnorm": {
      const features = c.inShape[c.rank === 3 ? imageAxes(c.layout).c : 0];
      const cls = c.rank === 3 ? "BatchNorm2d" : "BatchNorm1d";
      // PyTorch's `momentum` is the weight of the new batch; the IR keeps TensorFlow.js's meaning, the weight of the old average.
      c.add(`${attr} = ${cls}(${features}, eps=${py(op.params.epsilon)}, momentum=1 - ${py(op.params.runningAverageDecay)})`);
      c.out(`${attr}(${c.source})`);
      return;
    }

    case "layernorm": {
      const features = c.inShape[c.inShape.length - 1];
      c.add(`${attr} = nn.LayerNorm(${features}, eps=${py(op.params.epsilon)})`);
      if (c.rank === 3 && c.layout === "NHWC") {
        // The IR normalises over the last axis of its layout (the channels); the tensor is channel-first here.
        c.out(`${attr}(${c.source}.permute(0, 2, 3, 1)).permute(0, 3, 1, 2)`, "over the channels");
      } else {
        c.out(`${attr}(${c.source})`);
      }
      return;
    }

    case "lstm":
    case "gru":
    case "simple_rnn":
      c.add(`${attr} = TfRecurrent(${JSON.stringify(op.kind)}, ${c.inShape[1]}, ${op.params.units}, ${op.params.returnSequences ? "True" : "False"}, bidirectional=${op.params.bidirectional ? "True" : "False"}, dropout=${py(op.params.dropout)})`);
      c.out(`${attr}(${c.source})`);
      return;

    case "dropout":
      c.add(`${attr} = nn.Dropout(p=${py(op.params.rate)})`);
      c.out(`${attr}(${c.source})`);
      return;

    case "relu":
      c.out(`F.relu(${c.source})`);
      return;
    case "leaky_relu":
      c.out(`F.leaky_relu(${c.source}, negative_slope=${py(op.params.negativeSlope)})`);
      return;
    case "gelu":
      c.out(`F.gelu(${c.source}, approximate=${JSON.stringify(op.params.approximate)})`);
      return;
    case "silu":
      c.out(`F.silu(${c.source})`);
      return;
    case "sigmoid":
      c.out(`torch.sigmoid(${c.source})`);
      return;
    case "tanh":
      c.out(`torch.tanh(${c.source})`);
      return;
    case "softmax":
      // The IR's last axis: the classes of a vector, the features of a sequence, or the channels of a feature map (dim 1 once channel-first).
      c.out(`F.softmax(${c.source}, dim=${c.rank === 2 ? -1 : 1})`);
      return;

    case "add":
      c.out(op.inputs.map(c.name).join(" + "));
      return;
    case "concat":
      c.out(`torch.cat([${op.inputs.map(c.name).join(", ")}], dim=${torchDim(op.params.axis < 0 ? c.inShape.length + op.params.axis : op.params.axis, c.rank, c.layout)})`);
      return;
  }
}
