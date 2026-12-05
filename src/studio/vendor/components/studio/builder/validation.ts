// What is wrong with a model graph, checked continuously as it is edited. An error means the graph
// is incomplete or cannot be turned into code; a warning means it will generate, but training is
// likely to fail or to do something other than what the canvas suggests. Checks that compare the
// graph with the bound dataset use the code generator's own helpers, so they describe the code
// that will actually run.

import { CLASSICAL_ALGORITHM_TYPES, isClassicalGraph } from "./classicalCodeGenerator";
import { fedFeatureColumns, isImageManifest, needsTarget, nonNumericInputs, textColumnsMessage, textReading } from "./datasetHints";
import { headDatasetShell, headGraphToModelGraph, hubFamily, hubGraphProblems, isHubGraph, type HubContext } from "./hubGraph";
import { getLayerDef } from "./layerRegistry";
import { nodeTitle } from "./nodeMeta";
import { inferGraphShapes, shapeContextFor, type GraphFix, type ShapeReport } from "./shapes";
import { collectOutputHeads, computeLabelValues, topoSort } from "./tfCodeGenerator";
import type { BuilderNodeData, ModelGraph, RuntimeTarget, SharedDataset } from "./types";

export interface GraphProblem {
  id: string;
  severity: "error" | "warning";
  message: string;
  /** A run of the code this graph generates is expected to fail, or to train on the wrong thing.
   *  Asked about before training, whatever the severity. */
  fails?: boolean;
  /** The layer the problem is about; selecting the problem selects it. */
  nodeId?: string;
  /** A one-field repair the list can apply. Kept for the checks that predate the shape engine; `fixes` is the whole list. */
  fix?: { label: string; nodeId: string; key: string; value: string | number };
  /** The ways to mend it by editing the graph, best first: set a field, let a field follow its input, put a layer on a connection, take one out. */
  fixes?: GraphFix[];
  /** The shape engine's code (E1 to E9), when the problem is one of its. */
  code?: string;
  /** The connection that carries what is wrong: it turns red on the canvas. */
  connectionId?: string;
  /** A second line of why. */
  detail?: string;
}

/** Every way a problem can be mended: its `fixes`, or the one-field `fix` as a fix of its own. */
export function fixesOf(problem: GraphProblem): GraphFix[] {
  if (problem.fixes && problem.fixes.length > 0) return problem.fixes;
  return problem.fix ? [{ kind: "set", label: problem.fix.label, nodeId: problem.fix.nodeId, key: problem.fix.key, value: problem.fix.value }] : [];
}

/** The shape engine's issues as problems: the same list, badges and pre-train question as every other. */
function shapeProblems(report: ShapeReport): GraphProblem[] {
  return report.issues.map((issue) => {
    const first = issue.fixes.find((fix) => fix.kind === "set" || fix.kind === "auto");
    return {
      id: issue.id,
      severity: issue.severity,
      message: issue.message,
      fails: issue.fails,
      nodeId: issue.nodeId,
      code: issue.code,
      ...(issue.connectionId ? { connectionId: issue.connectionId } : null),
      ...(issue.detail ? { detail: issue.detail } : null),
      ...(issue.fixes.length > 0 ? { fixes: issue.fixes } : null),
      ...(first && (first.kind === "set" || first.kind === "auto") ? { fix: { label: first.label, nodeId: first.nodeId, key: first.key, value: first.value } } : null),
    };
  });
}

/** The layer whose output the single Output head's expectations apply to: the last layer with a
 *  `units` field among the layers the sequential path stacks. Mirrors tfCodeGenerator.ts's own
 *  moduleNodes construction. */
function finalUnitsLayer({ nodes, connections }: ModelGraph): BuilderNodeData | undefined {
  const stacked = topoSort(nodes, connections).filter((node) => {
    if (node.type === "input" || node.type === "output") return false;
    const category = getLayerDef(node.type)?.category;
    return category !== "Loss" && category !== "Optimizer" && category !== "Utility";
  });
  return [...stacked].reverse().find((node) => getLayerDef(node.type)?.fields.some((field) => field.key === "units"));
}

function parseShape(value: unknown): number[] {
  return String(value ?? "")
    .split(",")
    .map((part) => parseInt(part.trim(), 10))
    .filter((n) => !isNaN(n) && n > 0);
}

/** What a head on an encoder is told of the encoder: whether it can run here, and how many numbers it makes of a text. */
export interface HubValidation extends HubContext {
  /** The size of the encoder's vectors, once known (from its config, or from running it). */
  dimension?: number | null;
}

/** `report` is the shape engine's answer for this graph when the caller already has it (the canvas does, for the connections); otherwise it is worked out here.
 *  `runtime` is where the run would train: the two runtimes read a column of text differently. */
export function validateGraph(graph: ModelGraph, dataset?: SharedDataset | null, encoder: HubValidation = {}, report?: ShapeReport, runtime: RuntimeTarget = "browser"): GraphProblem[] {
  const { nodes, connections } = graph;
  if (nodes.length === 0) return [];
  // A head on an encoder is two checks. The blocks (a Text input, a Pretrained model) and how they meet the data are hubGraph.ts's; the
  // layers after the model are the builder's own, and are checked as any model's are, on the graph training will run: the encoder's
  // vector as the Input, and a table of vectors for the data.
  if (isHubGraph(nodes) && hubFamily(nodes) === "head") {
    const dimension = encoder.dimension && encoder.dimension > 0 ? encoder.dimension : 1;
    const ordinary = headGraphToModelGraph(graph, dimension);
    return [...hubGraphProblems(graph, dataset, encoder), ...validateGraph(ordinary, headDatasetShell(dataset, graph, dimension))];
  }
  const problems: GraphProblem[] = [];

  // A graph of Hugging Face blocks starts at its Text input and is checked by hubGraph.ts's own rules.
  const hub = isHubGraph(nodes);
  const inputs = nodes.filter((node) => node.type === "input");
  if (inputs.length === 0 && !hub) problems.push({ id: "no-input", severity: "error", message: "The model has no Input layer." });

  for (const node of nodes) {
    const def = getLayerDef(node.type);
    if (!def) {
      problems.push({ id: `unknown:${node.id}`, severity: "error", nodeId: node.id, message: `“${node.type}” is not a layer this builder knows, remove or replace it.` });
      continue;
    }
    if (def.inputs === 0) continue;
    const incoming = connections.filter((connection) => connection.toNode === node.id).length;
    if (incoming === 0) {
      problems.push({ id: `unconnected:${node.id}`, severity: "error", nodeId: node.id, message: `${nodeTitle(node)} has no input, connect a layer into it.` });
    } else if (incoming < def.inputs) {
      problems.push({ id: `partial:${node.id}`, severity: "warning", nodeId: node.id, message: `${nodeTitle(node)} takes ${def.inputs} inputs, but only ${incoming} is connected.` });
    }
  }

  if (topoSort(nodes, connections).length !== nodes.length) {
    problems.push({ id: "cycle", severity: "error", message: "The connections form a loop, so the layers have no order to run in." });
  }

  if (hub) return [...problems, ...hubGraphProblems(graph, dataset)];

  // What the layers do to the shape of what flows through them: a connection that cannot work, a layer the browser cannot build. Not on a cycle, which has no order.
  if (!problems.some((problem) => problem.id === "cycle")) problems.push(...shapeProblems(report ?? inferGraphShapes(graph, shapeContextFor(dataset, nodes))));

  if (!dataset) return problems;

  for (const node of nodes) {
    if (node.type !== "output") continue;
    const column = String(node.config.targetColumn ?? "").trim();
    if (!column) {
      problems.push({ id: `no-target:${node.id}`, severity: "warning", nodeId: node.id, message: `${nodeTitle(node)} has no target column, so it is not used as a prediction head.` });
    } else if (!dataset.headers.includes(column)) {
      problems.push({ id: `target-missing:${node.id}`, severity: "warning", fails: true, nodeId: node.id, message: `${nodeTitle(node)} targets “${column}”, which is not a column of ${dataset.name}.` });
    }
  }

  // With no Output head naming a target, the generated code takes the dataset's last column as
  // the label. When that column is the split column, the model would be trained to predict the
  // split — and until a target is chosen, which columns are features is not settled either.
  const heads = collectOutputHeads(nodes);
  const targetIsSplit = needsTarget(dataset, nodes);
  if (targetIsSplit) {
    problems.push({
      id: "split-target",
      severity: "warning",
      fails: true,
      nodeId: nodes.find((node) => node.type === "output")?.id,
      message: `No Output layer names a target, so the code would use the last column of ${dataset.name} as the label, and that is its split column. Add an Output layer and choose its target column.`,
    });
  }

  // Training works on numbers. A column that holds anything else is said before training, with
  // what the code would do with it. Until a target is chosen, which columns are inputs is not settled.
  const reading = targetIsSplit ? null : textReading(nodes, runtime);
  const textColumns = reading ? nonNumericInputs(dataset, nodes) : [];
  if (reading && textColumns.length > 0) {
    problems.push({
      id: "text-input",
      severity: "warning",
      fails: true,
      nodeId: (nodes.find((node) => CLASSICAL_ALGORITHM_TYPES.has(node.type)) ?? inputs[0])?.id,
      message: textColumnsMessage(textColumns, reading),
    });
  }

  // A neural graph's Input must match the features the generated code feeds it. Only a flat
  // (one-dimensional) Input over tabular data is checked: that is the case where both sides are
  // known exactly.
  if (!targetIsSplit && !isClassicalGraph(nodes) && !isImageManifest(dataset) && inputs.length === 1) {
    const shape = parseShape(inputs[0].config.shape);
    const fed = fedFeatureColumns(dataset, nodes).length;
    if (shape.length === 1 && fed > 0 && shape[0] !== fed) {
      problems.push({
        id: `input-shape:${inputs[0].id}`,
        severity: "warning",
        fails: true,
        nodeId: inputs[0].id,
        message: `Input is [${shape[0]}], but ${dataset.name} feeds ${fed} feature ${fed === 1 ? "column" : "columns"}, training would fail with a shape mismatch.`,
        fix: { label: `Set shape to ${fed}`, nodeId: inputs[0].id, key: "shape", value: String(fed) },
      });
    }
  }

  // Final layer vs. the Output head. The single-output sequential path never sizes the last layer
  // to the target column (only multi-output graphs get a Dense head per Output node), so a
  // hand-placed final layer has to match already, or model.fit() throws at Train time. Checked for
  // exactly one configured head, the only case where what the graph builds and what the data
  // needs are both known ahead of time.
  if (heads.length === 1 && dataset.headers.includes(heads[0].targetColumn)) {
    const head = heads[0];
    const layer = finalUnitsLayer(graph);
    if (layer) {
      const label = getLayerDef(layer.type)?.label ?? layer.type;
      const expectedUnits = head.taskType === "classification" ? computeLabelValues(dataset, head.targetColumn).length : 1;
      const actualUnits = Number(layer.config.units);
      if (Number.isFinite(actualUnits) && expectedUnits > 0 && actualUnits !== expectedUnits) {
        problems.push({
          id: `units:${layer.id}`,
          severity: "warning",
          fails: true,
          nodeId: layer.id,
          message: `${label} has ${actualUnits} units, but target “${head.targetColumn}” needs ${expectedUnits} (${head.taskType}), training would fail with a shape mismatch.`,
          fix: { label: `Set units to ${expectedUnits}`, nodeId: layer.id, key: "units", value: expectedUnits },
        });
      }
      // The registry spells a linear activation "none".
      const expected = head.taskType === "regression" ? "none" : head.taskType === "binary" ? "sigmoid" : "softmax";
      const actual = String(layer.config.activation ?? "");
      if (actual && actual !== expected) {
        const ends = actual === "none" ? "a linear activation" : actual;
        // A crossentropy loss reads the last layer's outputs as probabilities. Anything else there
        // and the loss measures nothing useful; a regression head is only a convention.
        const classifier = head.taskType !== "regression";
        problems.push({
          id: `activation:${layer.id}`,
          severity: "warning",
          fails: classifier,
          nodeId: layer.id,
          message: classifier
            ? `${label} ends in ${ends}, but a ${head.taskType} head's loss reads its outputs as probabilities. It needs ${expected}, or training is unlikely to learn the target.`
            : `${label} ends in ${ends}; regression normally ends in a linear activation.`,
          fix: { label: expected === "none" ? "Use linear" : `Use ${expected}`, nodeId: layer.id, key: "activation", value: expected },
        });
      }
    }
  }

  return problems;
}
