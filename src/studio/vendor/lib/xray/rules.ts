// The X-ray rules (M10, §4.2): what the probe's frames and the curves say about training, as findings tied to nodes, each with its evidence, a plain explanation and fixes that edit the design.
// Pure: frames and curves in, findings out. A rule fires on what was measured, never on a guess, and two rules never report one root cause twice.
//
// The thresholds are the plan's starting values, written down here and tested on fixtures that break each rule and on a healthy run. Calibrating them on more models is the plan's Phase 2 and
// is not done.

import type { GraphFix } from "@/components/studio/builder/shapes/types";

export interface ActStats {
  mean: number;
  std: number;
  min: number;
  max: number;
  zero: number;
  saturated: number | null;
  dead: number | null;
  histogram: number[];
}

export interface XrayLayer {
  class: string;
  act: ActStats;
  grad?: number;
  weight?: number;
  update?: number | null;
}

export interface XrayFrame {
  kind: "xray";
  epoch: number;
  loss: number | null;
  layers: Record<string, XrayLayer>;
  inputs?: { mean: number; std: number }[];
  /** Training steps since the last probe, when probes are not one per epoch. */
  steps?: number;
  /** Something the probe changed about itself (it probes fewer rows). */
  note?: string;
  disabled?: string;
}

export interface EpochPoint {
  epoch: number;
  loss?: number;
  valLoss?: number;
  accuracy?: number;
  valAccuracy?: number;
}

export interface GraphNodeLike {
  id: string;
  type: string;
  config: Record<string, unknown>;
}

export interface XrayInput {
  frames: readonly XrayFrame[];
  history: readonly EpochPoint[];
  graph: { nodes: readonly GraphNodeLike[]; connections: readonly { id: string; fromNode: string; toNode: string }[] };
  /** Training rows, for the overfitting rule's "parameters against rows" note. */
  rows?: number;
  /** The share of the commonest class among the training rows: what "always guess it" scores. Null for a regression. */
  majorityRate?: number | null;
  learningRate?: number;
  /** Training steps in an epoch (rows over batch size). The probe's update ratio is the change since the last probe, an epoch of steps; the rules read it per step. Left out, the rules that read it are not applied. */
  stepsPerEpoch?: number;
  /** The run is over: a live finding that recovered is withdrawn. */
  final?: boolean;
}

export type XrayFix = GraphFix | { kind: "training"; label: string; key: "learningRate" | "weightDecay" | "earlyStoppingEnabled" | "earlyStoppingPatience"; value: number | boolean };

export type XraySeverity = "error" | "warning" | "info";
export type XrayRule = "X1" | "X2" | "X3" | "X4" | "X5" | "X6" | "X7";

export interface XrayFinding {
  /** The rule and its subject: the same on every pass over the same run. */
  id: string;
  rule: XrayRule;
  severity: XraySeverity;
  nodeIds: string[];
  title: string;
  why: string;
  evidence: { series: { label: string; values: number[] }[]; text: string };
  fixes: XrayFix[];
  /** Measured while the run was going, and not yet confirmed by the whole of it. */
  live: boolean;
}

export const THRESHOLDS = {
  dead: { warning: 0.4, error: 0.8 },
  vanishingRatio: 1e-3,
  vanishingUpdate: 1e-5,
  saturated: 0.6,
  explodingGrowth: 10,
  explodingUpdate: 0.1,
  overfitGap: 0.2,
  lrHighUpdate: 1e-2,
  lrLowUpdate: 1e-5,
  lrLowImprovement: 0.01,
  inputSpread: 1e3,
  inputMeanOverStd: 100,
  notLearningMargin: 0.01,
};

const sanitize = (id: string) => id.replace(/[^A-Za-z0-9_]/g, "_");

/** The node a layer of the generated code belongs to (`L_<id>` for a weighted layer, `S_<id>` for the others). */
export function nodeOf(layerName: string, nodes: readonly GraphNodeLike[]): GraphNodeLike | null {
  const stripped = layerName.replace(/^[LS]_/, "");
  return nodes.find((n) => sanitize(n.id) === stripped) ?? null;
}

const title = (node: GraphNodeLike, index: number, nodes: readonly GraphNodeLike[]) => {
  const same = nodes.filter((n) => n.type === node.type);
  return `${node.type.replace(/_/g, " ")} ${same.indexOf(node) + 1 || index + 1}`;
};

const isReluFamily = (node: GraphNodeLike, layerClass: string) => ["relu", "leaky_relu"].includes(node.type) || ["relu", "leaky_relu"].includes(String(node.config.activation ?? "")) || layerClass === "ReLU";

const finite = (n: number | null | undefined): n is number => typeof n === "number" && Number.isFinite(n);
const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length === 0 ? Number.NaN : sorted.length % 2 ? sorted[sorted.length >> 1] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
};

/** Frames that measured something (a probe that failed is left out). */
const usable = (frames: readonly XrayFrame[]) => frames.filter((f) => !f.disabled && Object.keys(f.layers).length > 0);

/** The weighted layers' nodes in the order of the graph (the order the frame lists them in). */
function weightedOrder(frame: XrayFrame, nodes: readonly GraphNodeLike[]): { name: string; node: GraphNodeLike }[] {
  return Object.entries(frame.layers).filter(([, layer]) => finite(layer.grad)).flatMap(([name]) => {
    const node = nodeOf(name, nodes);
    return node ? [{ name, node }] : [];
  });
}

export function findXray(input: XrayInput): XrayFinding[] {
  const frames = usable(input.frames);
  const nodes = input.graph.nodes;
  const findings: XrayFinding[] = [];
  const live = input.final !== true;
  const out = (f: Omit<XrayFinding, "live">) => findings.push({ ...f, live });
  /** An update ratio per step, from the one between two probes. Null when the steps in an epoch are not known. */
  const perStep = (ratio: number | null | undefined, frame?: XrayFrame): number | null => {
    const steps = frame?.steps ?? input.stepsPerEpoch;
    return finite(ratio) && finite(steps) && steps > 0 ? ratio / steps : null;
  };
  const after = (node: GraphNodeLike) => input.graph.connections.find((c) => c.fromNode === node.id);

  // X3, first: a NaN or an infinite loss, a gradient that grew tenfold twice, an update that is a tenth of the weight.
  let diverged = false;
  const lossBad = input.history.find((p) => p.loss !== undefined && !Number.isFinite(p.loss)) ?? frames.find((f) => f.loss !== null && !Number.isFinite(f.loss));
  if (lossBad) {
    diverged = true;
    out({
      id: "X3:loss",
      rule: "X3",
      severity: "error",
      nodeIds: [],
      title: `The loss became ${String(("loss" in lossBad ? lossBad.loss : null) ?? "not a number")} at epoch ${lossBad.epoch}`,
      why: "Once the loss is not a number nothing useful can follow: every weight after it is not a number too. The run cannot recover.",
      evidence: { series: [{ label: "loss", values: input.history.map((p) => p.loss ?? Number.NaN) }], text: `Last finite epoch: ${[...input.history].reverse().find((p) => Number.isFinite(p.loss))?.epoch ?? "none"}.` },
      fixes: [{ kind: "training", label: "Lower the learning rate by ×0.1", key: "learningRate", value: (input.learningRate ?? 0.001) * 0.1 }],
    });
  }
  const layerNames = frames.length ? Object.keys(frames[0].layers) : [];
  for (const name of layerNames) {
    const series = frames.map((f) => f.layers[name]?.grad).filter(finite);
    let grew = 0;
    for (let i = 1; i < series.length; i++) grew = series[i - 1] > 0 && series[i] / series[i - 1] > THRESHOLDS.explodingGrowth ? grew + 1 : 0;
    const update = perStep(frames.at(-1)?.layers[name]?.update, frames.at(-1));
    const node = nodeOf(name, nodes);
    if (!node) continue;
    if (grew >= 2 || (finite(update) && update > THRESHOLDS.explodingUpdate)) {
      diverged = true;
      out({
        id: `X3:${node.id}`,
        rule: "X3",
        severity: "warning",
        nodeIds: [node.id],
        title: grew >= 2 ? `The gradient at ${title(node, 0, nodes)} grew more than tenfold twice in a row` : `${title(node, 0, nodes)} changes by ${(update! * 100).toFixed(0)}% of its size in a step`,
        why: "A gradient or an update that large throws the weights about instead of nudging them. Training is likely to diverge.",
        evidence: { series: [{ label: `gradient norm, ${title(node, 0, nodes)}`, values: series }], text: finite(update) ? `Update ratio now ${update.toExponential(1)}.` : "" },
        fixes: [{ kind: "training", label: "Lower the learning rate by ×0.1", key: "learningRate", value: (input.learningRate ?? 0.001) * 0.1 }],
      });
    }
  }

  // X1: dead ReLUs, at two probes in a row after the first epoch.
  const later = frames.filter((f) => f.epoch >= 2);
  for (const name of layerNames) {
    const node = nodeOf(name, nodes);
    if (!node) continue;
    const layer = frames[0].layers[name];
    if (!isReluFamily(node, layer.class) || node.type === "leaky_relu" || node.config.activation === "leaky_relu") continue;
    const dead = later.map((f) => f.layers[name]?.act.dead).filter(finite);
    if (dead.length < 2) continue;
    const lastTwo = dead.slice(-2);
    const worst = Math.min(...lastTwo);
    if (worst > THRESHOLDS.dead.warning) {
      out({
        id: `X1:${node.id}`,
        rule: "X1",
        severity: worst > THRESHOLDS.dead.error ? "error" : "warning",
        nodeIds: [node.id],
        title: `${Math.round(worst * 100)}% of the units of ${title(node, 0, nodes)} are dead`,
        why: "A ReLU unit that is zero for every row passes no gradient, so it can never recover: it is a unit the model has lost.",
        evidence: { series: [{ label: "dead units", values: dead }], text: `Dead for all ${frames[0] ? "probe rows" : "rows"} at the last two probes.` },
        fixes: [
          { kind: "set", label: "Switch to LeakyReLU", nodeId: node.id, key: "activation", value: "leaky_relu" },
          ...(after(node) ? [{ kind: "insert" as const, label: "Add BatchNorm after it", connectionId: after(node)!.id, layer: "batch_norm" }] : []),
          { kind: "training", label: "Lower the learning rate by ×0.3", key: "learningRate", value: (input.learningRate ?? 0.001) * 0.3 },
        ],
      });
    }
  }

  // X2: gradients fade towards the input.
  const withGradients = frames.filter((f) => weightedOrder(f, nodes).length >= 3);
  if (withGradients.length >= 2 && !diverged) {
    const lastTwo = withGradients.slice(-2);
    const fires = lastTwo.every((frame) => {
      const order = weightedOrder(frame, nodes);
      const first = frame.layers[order[0].name];
      const last = frame.layers[order[order.length - 1].name];
      const step = perStep(first.update, frame);
      return finite(first.grad) && finite(last.grad) && last.grad! > 0 && first.grad! / last.grad! < THRESHOLDS.vanishingRatio && (step === null ? true : step < THRESHOLDS.vanishingUpdate);
    });
    if (fires) {
      const frame = lastTwo[1];
      const order = weightedOrder(frame, nodes);
      const saturated = Object.entries(frame.layers).filter(([, layer]) => finite(layer.act.saturated) && layer.act.saturated! > THRESHOLDS.saturated).flatMap(([name]) => nodeOf(name, nodes) ?? []);
      out({
        id: "X2:depth",
        rule: "X2",
        severity: "warning",
        nodeIds: order.slice(0, Math.max(1, Math.ceil(order.length / 2))).map((o) => o.node.id),
        title: `The gradient is ${(frame.layers[order[order.length - 1].name].grad! / Math.max(frame.layers[order[0].name].grad!, 1e-30)).toExponential(0)}× smaller at the first layer than at the last`,
        why: `Layers near the input are learning almost nothing: their weights move by less than one part in 100,000 a step.${saturated.length ? ` ${saturated.map((n) => title(n, 0, nodes)).join(", ")} ${saturated.length === 1 ? "is" : "are"} saturated, which is the likely cause.` : ""}`,
        evidence: { series: [{ label: "gradient norm, input to output", values: order.map((o) => frame.layers[o.name].grad as number) }], text: saturated.length ? `Saturated: ${saturated.map((n) => title(n, 0, nodes)).join(", ")}.` : "" },
        fixes: [
          ...saturated.filter((n) => ["sigmoid", "tanh_act"].includes(n.type) || ["sigmoid", "tanh"].includes(String(n.config.activation))).map((n): XrayFix => (n.config.activation ? { kind: "set", label: `Use ReLU in ${title(n, 0, nodes)}`, nodeId: n.id, key: "activation", value: "relu" } : { kind: "remove", label: `Take out ${title(n, 0, nodes)}`, nodeId: n.id })),
          ...order.slice(0, 2).filter((o) => after(o.node)).map((o): XrayFix => ({ kind: "insert", label: `Add BatchNorm after ${title(o.node, 0, nodes)}`, connectionId: after(o.node)!.id, layer: "batch_norm" })),
        ],
      });
    }
  }

  // X4: overfitting, from the curves.
  const h = input.history.filter((p) => finite(p.loss) && finite(p.valLoss));
  if (h.length >= 4) {
    const tail = h.slice(-3);
    const valRising = tail[1].valLoss! > tail[0].valLoss! && tail[2].valLoss! > tail[1].valLoss!;
    const trainFalling = tail[2].loss! < tail[0].loss!;
    const gap = (tail[2].valLoss! - tail[2].loss!) / Math.max(tail[2].loss!, 1e-12);
    if (valRising && trainFalling && gap > THRESHOLDS.overfitGap) {
      const widest = [...nodes].filter((n) => n.type === "dense").sort((a, b) => Number(b.config.units ?? 0) - Number(a.config.units ?? 0))[0];
      out({
        id: "X4:gap",
        rule: "X4",
        severity: "warning",
        nodeIds: widest ? [widest.id] : [],
        title: `Validation loss has risen for 2 epochs while training loss falls: the gap is ${Math.round(gap * 100)}% of the training loss`,
        why: "The model is fitting the training rows more closely and the held-out rows less well: it is learning the rows, not the pattern.",
        evidence: { series: [{ label: "training loss", values: h.map((p) => p.loss!) }, { label: "validation loss", values: h.map((p) => p.valLoss!) }], text: input.rows ? `${input.rows.toLocaleString("en-US")} training rows.` : "" },
        fixes: [
          ...(widest && after(widest) ? [{ kind: "insert" as const, label: `Add Dropout (0.3) after ${title(widest, 0, nodes)}`, connectionId: after(widest)!.id, layer: "dropout", config: { p: 0.3 } }] : []),
          { kind: "training", label: "Stop early when validation loss stops improving", key: "earlyStoppingEnabled", value: true },
          { kind: "training", label: "Use weight decay 1e-4", key: "weightDecay", value: 1e-4 },
        ],
      });
    }
  }

  // X5: the learning rate, from the loss and the update ratios.
  const losses = input.history.map((p) => p.loss).filter(finite);
  const updates = frames.at(-1) ? Object.values(frames.at(-1)!.layers).map((l) => perStep(l.update, frames.at(-1))).filter(finite) : [];
  const medianUpdate = median(updates);
  if (!diverged && losses.length >= 3) {
    const early = losses.slice(0, 5);
    let flips = 0;
    for (let i = 2; i < early.length; i++) if ((early[i] - early[i - 1]) * (early[i - 1] - early[i - 2]) < 0) flips++;
    const rises = early.some((v, i) => i > 0 && v > early[i - 1] * 1.05);
    const oscillates = flips >= 3 && early.length >= 5;
    const climbs = rises && early[early.length - 1] > early[0];
    const bigUpdates = finite(medianUpdate) && medianUpdate > THRESHOLDS.lrHighUpdate;
    if (oscillates || climbs || bigUpdates) {
      // what made it say so, in the order of how much it shows: a median over layers can be tiny when most units have died, so the largest layer is given too
      const maxUpdate = updates.length > 0 ? Math.max(...updates) : Number.NaN;
      const reasons = [
        oscillates ? "The loss went up and down in the first epochs." : climbs ? `The loss rose in the first epochs, from ${early[0].toPrecision(3)} to ${early[early.length - 1].toPrecision(3)}.` : "",
        bigUpdates ? `Median update ratio ${medianUpdate.toExponential(1)}.` : "",
        finite(maxUpdate) ? `Largest layer's update ratio ${maxUpdate.toExponential(1)}.` : "",
      ].filter(Boolean);
      out({
        id: "X5:high",
        rule: "X5",
        severity: "warning",
        nodeIds: [],
        title: "The learning rate looks too high",
        why: "The loss goes up and down, or the weights move by a large share of their size each step. A healthy update is about one part in a thousand of the weight.",
        evidence: { series: [{ label: "loss", values: losses }], text: reasons.join(" ") },
        fixes: [{ kind: "training", label: "Lower the learning rate by ×0.1", key: "learningRate", value: (input.learningRate ?? 0.001) * 0.1 }],
      });
    } else if (losses.length >= 4 && finite(medianUpdate) && medianUpdate < THRESHOLDS.lrLowUpdate) {
      const last = losses.slice(-4);
      const perEpoch = (last[0] - last[3]) / Math.max(Math.abs(last[0]), 1e-12) / 3;
      if (perEpoch < THRESHOLDS.lrLowImprovement) {
        out({
          id: "X5:low",
          rule: "X5",
          severity: "warning",
          nodeIds: [],
          title: "The learning rate looks too low",
          why: "The weights barely move, and the loss falls less than 1% an epoch. Training will take very long to get anywhere.",
          evidence: { series: [{ label: "loss", values: losses }], text: `Median update ratio ${medianUpdate.toExponential(1)}.` },
          fixes: [{ kind: "training", label: "Raise the learning rate ×5", key: "learningRate", value: (input.learningRate ?? 0.001) * 5 }],
        });
      }
    }
  }

  // X6: inputs on very different scales.
  const inputs = frames.find((f) => f.inputs && f.inputs.length > 0)?.inputs;
  if (inputs) {
    const stds = inputs.map((c) => c.std).filter((s) => s > 0);
    const spread = stds.length >= 2 ? Math.max(...stds) / Math.min(...stds) : 1;
    const offset = inputs.some((c) => c.std > 0 && Math.abs(c.mean) > THRESHOLDS.inputMeanOverStd * c.std);
    if (spread > THRESHOLDS.inputSpread || offset) {
      const first = nodes.find((n) => n.type === "input");
      const connection = first ? input.graph.connections.find((c) => c.fromNode === first.id) : undefined;
      out({
        id: "X6:inputs",
        rule: "X6",
        severity: "warning",
        nodeIds: first ? [first.id] : [],
        title: spread > THRESHOLDS.inputSpread ? `The inputs differ in scale by a factor of ${spread.toExponential(0)}` : "An input column has a mean far larger than its spread",
        why: "A column in the thousands next to one in fractions drowns it: the first layer's weights have to be tiny for one and large for the other, and plain gradient steps cannot manage both.",
        evidence: { series: [{ label: "standard deviation of each input", values: inputs.map((c) => c.std) }], text: "" },
        fixes: connection ? [{ kind: "insert", label: "Add BatchNorm right after the input", connectionId: connection.id, layer: "batch_norm" }] : [],
      });
    }
  }

  // X7: not learning at all.
  const acc = input.history.map((p) => p.accuracy).filter(finite);
  if (!diverged && acc.length >= 3 && finite(input.majorityRate) && acc[acc.length - 1] <= input.majorityRate + THRESHOLDS.notLearningMargin && Math.max(...acc) <= input.majorityRate + THRESHOLDS.notLearningMargin && !findings.some((f) => f.rule === "X5")) {
    out({
      id: "X7:flat",
      rule: "X7",
      severity: "error",
      nodeIds: [],
      title: `After ${acc.length} epochs the model does no better than always guessing the commonest class (${(input.majorityRate * 100).toFixed(1)}%)`,
      why: "Nothing has been learned. A learning rate that is wrong, labels that do not match the rows, or inputs that carry no signal all look like this.",
      evidence: { series: [{ label: "accuracy", values: acc }], text: `The commonest class is ${(input.majorityRate * 100).toFixed(1)}% of the training rows.` },
      fixes: [{ kind: "training", label: "Try a learning rate ×5 higher", key: "learningRate", value: (input.learningRate ?? 0.001) * 5 }],
    });
  }

  // One root cause, one finding: a divergence explains a "learning rate too high" and a not-learning report.
  const result = diverged ? findings.filter((f) => !(f.rule === "X5" && f.id === "X5:high") && f.rule !== "X7") : findings;
  const order: Record<XraySeverity, number> = { error: 0, warning: 1, info: 2 };
  return result.sort((a, b) => order[a.severity] - order[b.severity] || a.id.localeCompare(b.id));
}
