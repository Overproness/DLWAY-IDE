// Starting points for a pipeline: the shapes people build again and again, wired up from the project assets they pick. A template
// declares the slots it needs (a dataset, a saved model graph…); building it checks each pick is usable and returns the steps, the wires
// and where to put them. It never invents an asset, never embeds a credential, and never runs or saves anything — the result is a draft
// the person opens, adjusts and runs.

import { getAsset, type ProjectAsset } from "@/lib/project-store";
import { listPrepFlowSources } from "../assets/prepFlowSources";
import { getOperationAdapter } from "../adapters/registry";
import { nodeFromAsset } from "../operations/nodeFromAsset";
import { STEP_PALETTE } from "../operations/stepPalette";
import type { PipelineEdge, PipelineNode } from "../types";

export interface TemplateSlot {
  id: string;
  label: string;
  /** What the slot is for, in a sentence. */
  help: string;
  /** The kinds of project asset that can go here. */
  types: string[];
  optional?: boolean;
  /** Narrows what is offered among those kinds (a deployment of a model that was trained here, not a package a pipeline built). */
  accepts?: (asset: ProjectAsset) => boolean;
}

export interface PipelineTemplate {
  id: string;
  name: string;
  /** What it does, in a sentence. */
  description: string;
  /** The steps, in order, for a person deciding. */
  outline: string[];
  slots: TemplateSlot[];
  /** A name for the new pipeline, from what was picked (asset names by slot id). */
  suggestedName: (picked: Record<string, string>) => string;
}

const DATASET = ["dataSource"];

export const PIPELINE_TEMPLATES: PipelineTemplate[] = [
  {
    id: "cleanup-report",
    name: "Clean data, then refresh the dashboard",
    description: "Reads a dataset, optionally applies a saved cleanup recipe, checks it, and refreshes the dashboard from the result.",
    outline: ["Read the dataset", "Apply a recipe (if you pick one)", "Validate the data", "Refresh the dashboard"],
    slots: [
      { id: "data", label: "Data to clean", help: "The dataset this pipeline starts from.", types: DATASET },
      { id: "recipe", label: "Cleanup recipe", help: "A saved Data Hub recipe to apply. Leave it out to skip cleaning.", types: ["transformRecipe"], optional: true },
      { id: "dashboard", label: "Dataset the dashboard reads", help: "The dashboard's data; it is refreshed with the new version.", types: DATASET },
    ],
    suggestedName: (n) => `${n.data ?? "Data"} → dashboard`,
  },
  {
    id: "retrain-evaluate",
    name: "Retrain and evaluate a model",
    description: "Splits a dataset into train, validation and test rows, trains a saved model graph on the training rows, and scores it on the test rows.",
    outline: ["Read the dataset", "Split it", "Train the model graph", "Evaluate on the test rows"],
    slots: [
      { id: "data", label: "Training data", help: "The dataset to learn from.", types: DATASET },
      { id: "graph", label: "Model graph", help: "A saved Model Builder graph (a neural network).", types: ["modelGraph"] },
    ],
    suggestedName: (n) => `Retrain ${n.graph ?? "model"}`,
  },
  {
    id: "batch-score",
    name: "Score new data with a saved model",
    description: "Reads a dataset and a trained model and writes the model's predictions as a new dataset.",
    outline: ["Read the dataset", "Read the model", "Predict for every row"],
    slots: [
      { id: "data", label: "Data to score", help: "The rows to predict for. It needs the columns the model was trained on.", types: DATASET },
      { id: "model", label: "Model", help: "A trained model kept in this browser.", types: ["modelArtifact"] },
    ],
    suggestedName: (n) => `Score ${n.data ?? "data"}`,
  },
  {
    id: "train-gate-package",
    name: "Train, check and package a model",
    description: "Trains a model, evaluates it, approves it only if it meets a threshold you can change, and builds a package from an approved model.",
    outline: ["Read the dataset", "Split it", "Train the model graph", "Evaluate on the test rows", "Quality gate", "Build a package"],
    slots: [
      { id: "data", label: "Training data", help: "The dataset to learn from.", types: DATASET },
      { id: "graph", label: "Model graph", help: "A saved Model Builder graph (a neural network).", types: ["modelGraph"] },
    ],
    suggestedName: (n) => `Package ${n.graph ?? "model"}`,
  },
  {
    id: "train-gate-publish",
    name: "Retrain a model and keep a live page up to date",
    description:
      "Trains a model, evaluates it, approves it only if it meets a threshold you can change, and then builds a deployment you already made with it and sends it to where it is live (a Space, a repository, GitHub Pages or the project folder). Nothing is sent if the checks fail or the gate says no, and what is live stays as it was. Schedule it to keep the page fresh: a pasted Hugging Face token lets a scheduled run publish with no one there.",
    outline: ["Read the dataset", "Split it", "Train the model graph", "Evaluate on the test rows", "Quality gate", "Publish the deployment"],
    slots: [
      { id: "data", label: "Training data", help: "The dataset to learn from.", types: DATASET },
      { id: "graph", label: "Model graph", help: "A saved Model Builder graph (a neural network).", types: ["modelGraph"] },
      { id: "deployment", label: "Deployment", help: "A deployment of a model you trained, made in the Deployment section. It keeps the page, the settings and where it is live.", types: ["deploymentConfig"], accepts: (asset) => asset.metadata?.source === "deploy" && !asset.metadata?.hub && !asset.metadata?.onnx },
    ],
    suggestedName: (n) => `Publish ${n.graph ?? "model"}`,
  },
  {
    id: "source-refresh-upsert",
    name: "Keep a table up to date from a source",
    description:
      "Fetches a file from an address on a schedule, merges it into a table by key so a run again never duplicates anything, and checks the table. The source is left for you to set, swap the first step for a Kaggle, Hugging Face or database refresh if the data lives there.",
    outline: ["Fetch the source (you choose where from)", "Upsert into a table by key (you choose the key)", "Validate the table"],
    slots: [],
    suggestedName: () => "Refresh a table",
  },
  {
    id: "incremental-database",
    name: "Load only what changed from a database",
    description:
      "Reads from a saved database connection only the rows past where the last successful run got to, merges them into a table by key, checks the table, and refreshes the dashboard. You choose the connection, table, growing column and key.",
    outline: ["Refresh from the database (only what changed)", "Upsert into a table by key", "Validate the table", "Refresh the dashboard"],
    slots: [{ id: "dashboard", label: "Dataset the dashboard reads", help: "The dashboard's data; it is refreshed with the table.", types: DATASET }],
    suggestedName: () => "Incremental database load",
  },
  {
    id: "quality-gate",
    name: "Check a dataset before anything uses it",
    description:
      "Reads a dataset and checks it against the rules saved on it (and any you add). A broken rule stops the run, so nothing after it sees bad data. Optionally refreshes a dashboard from the checked data.",
    outline: ["Read the dataset", "Validate the data (stops the run on a broken rule)", "Refresh the dashboard (if you pick one)"],
    slots: [
      { id: "data", label: "Data to check", help: "The dataset whose rules are checked.", types: DATASET },
      { id: "dashboard", label: "Dataset the dashboard reads", help: "Refreshed only if the data passes. Leave it out to just check.", types: DATASET, optional: true },
    ],
    suggestedName: (n) => `Check ${n.data ?? "data"}`,
  },
  {
    id: "sql-report",
    name: "Summarise with SQL, then refresh the dashboard",
    description:
      "Reads a dataset, runs a SQL query over it (a rollup, a join with a second dataset) and refreshes the dashboard from the result. The query is part of the pipeline, so each revision records which SQL ran.",
    outline: ["Read the dataset", "Run your SQL query", "Refresh the dashboard"],
    slots: [
      { id: "data", label: "Data to query", help: 'It is the table "data" in your query.', types: DATASET },
      { id: "dashboard", label: "Dataset the dashboard reads", help: "The dashboard's data; it is refreshed with the query's result.", types: DATASET },
    ],
    suggestedName: (n) => `${n.data ?? "Data"} summary`,
  },
  {
    id: "champion-challenger",
    name: "Train a challenger and compare it with the current model",
    description:
      "Trains a new model, scores it and the model you pick (the champion) on the same held-out rows, approves the new one only if it is no worse than the champion, and builds a package from an approved model. The comparison is by accuracy; change it in the gate.",
    outline: [
      "Read the dataset and split it",
      "Train the challenger and score it on the test rows",
      "Score the champion on the same rows",
      "Quality gate: no worse than the champion",
      "Build a package",
    ],
    slots: [
      { id: "data", label: "Training data", help: "The dataset both models are scored on.", types: DATASET },
      { id: "graph", label: "Model graph for the challenger", help: "A saved Model Builder graph (a neural network) to train.", types: ["modelGraph"] },
      { id: "champion", label: "Current model (champion)", help: "A trained model kept in this browser, trained on the same columns.", types: ["modelArtifact"] },
    ],
    suggestedName: (n) => `Challenge ${n.champion ?? "model"}`,
  },
  {
    id: "nightly-scoring",
    name: "Score new data and refresh the dashboard",
    description: "Reads a dataset and a trained model, writes the predictions as a new dataset, and refreshes a dashboard from them. Schedule it to run on every new batch.",
    outline: ["Read the dataset", "Read the model", "Predict for every row", "Refresh the dashboard"],
    slots: [
      { id: "data", label: "Data to score", help: "The rows to predict for. It needs the columns the model was trained on.", types: DATASET },
      { id: "model", label: "Model", help: "A trained model kept in this browser.", types: ["modelArtifact"] },
      { id: "dashboard", label: "Dataset the dashboard reads", help: "The dashboard's data; it is refreshed with the predictions.", types: DATASET },
    ],
    suggestedName: (n) => `Score ${n.data ?? "data"} for the dashboard`,
  },
  {
    id: "sensor-record-train",
    name: "Record from a device, then train and evaluate",
    description:
      "Records a USB board (or a feed) for a set time, adds the recording to a table as a new session, splits the table into train, validation and test rows, trains a saved model graph and scores it on the test rows. The device, the baud rate and the table are set in the first step. To filter or summarise the recordings first, do it in PrepFlow's signal steps and train on the table it saves.",
    outline: ["Record from the device", "Split the table", "Train the model graph", "Evaluate on the test rows"],
    slots: [{ id: "graph", label: "Model graph", help: "A saved Model Builder graph (a neural network) whose inputs are the columns the board sends.", types: ["modelGraph"] }],
    suggestedName: (n) => `Record and train ${n.graph ?? "model"}`,
  },
  {
    id: "sensor-features-train",
    name: "Record from a device, make features, then train and evaluate",
    description:
      "Records a USB board (or a feed) for a set time and adds the recording to the table your PrepFlow flow reads. The flow then runs on that table, with the new recording in it: filters, spectra, window features, whatever you built. The result is split into train, validation and test rows, a saved model graph is trained on it, and it is scored on the test rows.",
    outline: ["Record from the device into the flow's table", "Run the PrepFlow flow on it", "Split the result", "Train the model graph", "Evaluate on the test rows"],
    slots: [
      { id: "flow", label: "PrepFlow flow", help: "A saved flow that reads one table, the table recordings are added to, and ends in the table to train on (for instance with the signal steps and Window features).", types: ["prepFlow"] },
      { id: "graph", label: "Model graph", help: "A saved Model Builder graph (a neural network) whose inputs are the columns the flow produces.", types: ["modelGraph"] },
    ],
    suggestedName: (n) => `Record, process and train ${n.graph ?? "model"}`,
  },
  {
    id: "export-cleaned",
    name: "Export a cleaned dataset to the project folder",
    description: "Reads a dataset, optionally applies a saved cleanup recipe, and saves the result as a file in the project folder (as CSV, whatever it was stored as).",
    outline: ["Read the dataset", "Apply a recipe (if you pick one)", "Save the file to the project folder"],
    slots: [
      { id: "data", label: "Data to export", help: "The dataset this pipeline starts from.", types: DATASET },
      { id: "recipe", label: "Cleanup recipe", help: "A saved Data Hub recipe to apply first. Leave it out to export the data as it is.", types: ["transformRecipe"], optional: true },
    ],
    suggestedName: (n) => `Export ${n.data ?? "data"}`,
  },
];

export type BuiltTemplate = { ok: true; name: string; nodes: PipelineNode[]; edges: PipelineEdge[]; layout: Record<string, { x: number; y: number }> } | { ok: false; message: string };

const COLUMN = 300;
const ROW = 140;

function paletteConfig(projectId: string, operationId: string): unknown {
  const step = STEP_PALETTE.find((s) => s.operationId === operationId);
  if (!step) throw new Error(`The step ${operationId} isn't available.`);
  return step.defaultConfig(projectId);
}

/** A step at the version of the operation this DLWAY runs (the validator refuses a step made for another one). */
const node = (id: string, operationId: string, config: unknown): PipelineNode => ({
  id,
  operationId,
  operationVersion: getOperationAdapter(operationId)?.operationVersion ?? 1,
  config,
  inputs: [],
  outputs: [],
});
const wire = (sourceNodeId: string, sourcePort: string, targetNodeId: string, targetPort: string): PipelineEdge => ({ sourceNodeId, sourcePort, targetNodeId, targetPort, kind: "data" });

/** Steps placed in columns: each id with its column and row. */
function placed(spots: Record<string, [number, number]>): Record<string, { x: number; y: number }> {
  return Object.fromEntries(Object.entries(spots).map(([id, [col, row]]) => [id, { x: 40 + col * COLUMN, y: 60 + row * ROW }]));
}

/** What a graph pick turns into, or why it can't be used where a template needs a neural-network graph. */
async function trainStep(projectId: string, graphId: string): Promise<{ ok: true; step: PipelineNode } | { ok: false; message: string }> {
  const graph = getAsset(graphId, projectId)?.metadata?.graph as { nodes?: unknown[] } | undefined;
  if (!graph || !Array.isArray(graph.nodes) || graph.nodes.length === 0)
    return { ok: false, message: "That model graph can't be used. It was removed, or it has no layers yet. Build it in Model Builder first." };
  const made = await nodeFromAsset(projectId, "modelGraph", graphId);
  if (!made) return { ok: false, message: "That model graph can't be used. It may have been removed." };
  if (made.operationId !== "ml.trainModelGraph") {
    return {
      ok: false,
      message:
        "That model graph is built on a classical-ML algorithm. Those are scored rather than trained into a saved model, so this template can't package one, drag the graph onto the canvas instead.",
    };
  }
  return { ok: true, step: node("train", made.operationId, made.config) };
}

/**
 * The steps and wires of a template, from the assets picked (asset ids by slot id). Refused with a plain reason when a required slot is
 * empty or a pick can't be used; nothing is saved either way.
 */
export async function buildTemplate(projectId: string, templateId: string, picks: Record<string, string>, names: Record<string, string> = {}): Promise<BuiltTemplate> {
  const template = PIPELINE_TEMPLATES.find((t) => t.id === templateId);
  if (!template) return { ok: false, message: "That template doesn't exist." };
  for (const slot of template.slots) {
    if (!slot.optional && !picks[slot.id]) return { ok: false, message: `Choose ${slot.label.toLowerCase()} first.` };
  }
  const name = template.suggestedName(names);

  try {
    if (templateId === "cleanup-report") {
      const read = await nodeFromAsset(projectId, "dataSource", picks.data);
      const dashboard = await nodeFromAsset(projectId, "dataSource", picks.dashboard);
      if (!read || !dashboard) return { ok: false, message: "One of the datasets can't be used. It may have been removed." };
      const nodes: PipelineNode[] = [node("read", read.operationId, read.config)];
      const edges: PipelineEdge[] = [];
      let previous = { id: "read", port: "output" };
      let column = 1;
      const spots: Record<string, [number, number]> = { read: [0, 0] };
      if (picks.recipe) {
        const recipe = await nodeFromAsset(projectId, "transformRecipe", picks.recipe);
        if (!recipe) return { ok: false, message: "That recipe can't be used. It may have been removed, or have no readable settings." };
        nodes.push(node("clean", recipe.operationId, recipe.config));
        edges.push(wire(previous.id, previous.port, "clean", "primary"));
        previous = { id: "clean", port: "output" };
        spots.clean = [column++, 0];
      }
      nodes.push(node("check", "data.validateDataset", paletteConfig(projectId, "data.validateDataset")));
      edges.push(wire(previous.id, previous.port, "check", "data"));
      spots.check = [column++, 0];
      nodes.push(node("refresh", "report.refreshDashboard", { ...(paletteConfig(projectId, "report.refreshDashboard") as object), datasetId: picks.dashboard }));
      edges.push(wire("check", "data", "refresh", "data"));
      spots.refresh = [column, 0];
      return { ok: true, name, nodes, edges, layout: placed(spots) };
    }

    if (templateId === "retrain-evaluate" || templateId === "train-gate-package" || templateId === "train-gate-publish") {
      const deployment = templateId === "train-gate-publish" ? getAsset(picks.deployment, projectId) : null;
      if (templateId === "train-gate-publish" && (!deployment || deployment.metadata?.source !== "deploy" || deployment.metadata?.hub || deployment.metadata?.onnx)) {
        return { ok: false, message: "That deployment can't be used. It was removed, or it is not a deployment of a model you trained." };
      }
      const read = await nodeFromAsset(projectId, "dataSource", picks.data);
      if (!read) return { ok: false, message: "That dataset can't be used. It may have been removed." };
      const train = await trainStep(projectId, picks.graph);
      if (!train.ok) return train;
      const nodes = [
        node("read", read.operationId, read.config),
        node("split", "ml.splitDataset", paletteConfig(projectId, "ml.splitDataset")),
        train.step,
        node("evaluate", "ml.evaluateModel", paletteConfig(projectId, "ml.evaluateModel")),
      ];
      const edges = [
        wire("read", "output", "split", "data"),
        wire("split", "partitions", "train", "data"),
        wire("train", "model", "evaluate", "model"),
        wire("split", "partitions", "evaluate", "data"),
      ];
      const spots: Record<string, [number, number]> = { read: [0, 0], split: [1, 0], train: [2, 0], evaluate: [3, 1] };
      if (templateId === "train-gate-package") {
        nodes.push(node("gate", "ml.qualityGate", paletteConfig(projectId, "ml.qualityGate")), node("package", "deploy.buildPackage", paletteConfig(projectId, "deploy.buildPackage")));
        edges.push(wire("evaluate", "metrics", "gate", "metrics"), wire("train", "model", "package", "model"), wire("gate", "decision", "package", "decision"));
        spots.gate = [4, 1];
        spots.package = [5, 0];
      }
      if (templateId === "train-gate-publish") {
        nodes.push(node("gate", "ml.qualityGate", paletteConfig(projectId, "ml.qualityGate")), node("publish", "deploy.publish", { ...(paletteConfig(projectId, "deploy.publish") as object), deploymentId: picks.deployment }));
        edges.push(wire("evaluate", "metrics", "gate", "metrics"), wire("train", "model", "publish", "model"), wire("gate", "decision", "publish", "decision"));
        spots.gate = [4, 1];
        spots.publish = [5, 0];
      }
      return { ok: true, name, nodes, edges, layout: placed(spots) };
    }

    if (templateId === "sensor-record-train") {
      // The recording is the data: nothing is read from a project asset, and the device is left for the person to set (a port needs a click on the run).
      const train = await trainStep(projectId, picks.graph);
      if (!train.ok) return train;
      return {
        ok: true,
        name,
        nodes: [
          node("record", "data.captureDevice", paletteConfig(projectId, "data.captureDevice")),
          node("split", "ml.splitDataset", paletteConfig(projectId, "ml.splitDataset")),
          train.step,
          node("evaluate", "ml.evaluateModel", paletteConfig(projectId, "ml.evaluateModel")),
        ],
        edges: [wire("record", "output", "split", "data"), wire("split", "partitions", "train", "data"), wire("train", "model", "evaluate", "model"), wire("split", "partitions", "evaluate", "data")],
        layout: placed({ record: [0, 0], split: [1, 0], train: [2, 0], evaluate: [3, 1] }),
      };
    }

    if (templateId === "sensor-features-train") {
      // The recording is added to the table the flow reads, and the flow's own step takes the version that run made (its "after" input), so the order is the data's.
      const sources = listPrepFlowSources(getAsset(picks.flow, projectId)?.metadata?.graph);
      if (!sources) return { ok: false, message: "That flow can't be used. It was removed, it has no output step chosen, or it reads no table." };
      const tables = new Set(sources.map((s) => s.datasetId));
      if (tables.size !== 1) return { ok: false, message: "That flow reads more than one table, so it is not clear which one the recording belongs to. Choose a flow that reads just the table recordings go into." };
      const features = await nodeFromAsset(projectId, "prepFlow", picks.flow);
      if (!features) return { ok: false, message: "That flow can't be used. It may have been removed." };
      const train = await trainStep(projectId, picks.graph);
      if (!train.ok) return train;
      return {
        ok: true,
        name,
        nodes: [
          node("record", "data.captureDevice", { ...(paletteConfig(projectId, "data.captureDevice") as object), output: { mode: "existing", datasetId: sources[0].datasetId } }),
          node("features", features.operationId, features.config),
          node("split", "ml.splitDataset", paletteConfig(projectId, "ml.splitDataset")),
          train.step,
          node("evaluate", "ml.evaluateModel", paletteConfig(projectId, "ml.evaluateModel")),
        ],
        edges: [
          wire("record", "output", "features", "after"),
          wire("features", "output", "split", "data"),
          wire("split", "partitions", "train", "data"),
          wire("train", "model", "evaluate", "model"),
          wire("split", "partitions", "evaluate", "data"),
        ],
        layout: placed({ record: [0, 0], features: [1, 0], split: [2, 0], train: [3, 0], evaluate: [4, 1] }),
      };
    }

    if (templateId === "source-refresh-upsert") {
      // Nothing here comes from a project asset: the source and the key are choices the person makes in the steps, so they start empty rather than invented.
      return {
        ok: true,
        name,
        nodes: [
          node("source", "data.fetchUrl", paletteConfig(projectId, "data.fetchUrl")),
          node("table", "data.upsertRows", paletteConfig(projectId, "data.upsertRows")),
          node("check", "data.validateDataset", paletteConfig(projectId, "data.validateDataset")),
        ],
        edges: [wire("source", "output", "table", "data"), wire("table", "output", "check", "data")],
        layout: placed({ source: [0, 0], table: [1, 0], check: [2, 0] }),
      };
    }

    if (templateId === "incremental-database") {
      const dashboard = await nodeFromAsset(projectId, "dataSource", picks.dashboard);
      if (!dashboard) return { ok: false, message: "That dataset can't be used. It may have been removed." };
      return {
        ok: true,
        name,
        nodes: [
          // "Only what changed" is on, with the column left for the person to name — the template can't know which column of their table only grows.
          node("pull", "data.refreshDatabase", { ...(paletteConfig(projectId, "data.refreshDatabase") as object), incremental: { column: "", overlap: 60 } }),
          node("table", "data.upsertRows", paletteConfig(projectId, "data.upsertRows")),
          node("check", "data.validateDataset", paletteConfig(projectId, "data.validateDataset")),
          node("refresh", "report.refreshDashboard", { ...(paletteConfig(projectId, "report.refreshDashboard") as object), datasetId: picks.dashboard }),
        ],
        edges: [wire("pull", "output", "table", "data"), wire("table", "output", "check", "data"), wire("check", "data", "refresh", "data")],
        layout: placed({ pull: [0, 0], table: [1, 0], check: [2, 0], refresh: [3, 0] }),
      };
    }

    if (templateId === "quality-gate") {
      const read = await nodeFromAsset(projectId, "dataSource", picks.data);
      if (!read) return { ok: false, message: "That dataset can't be used. It may have been removed." };
      const nodes: PipelineNode[] = [node("read", read.operationId, read.config), node("check", "data.validateDataset", paletteConfig(projectId, "data.validateDataset"))];
      const edges: PipelineEdge[] = [wire("read", "output", "check", "data")];
      const spots: Record<string, [number, number]> = { read: [0, 0], check: [1, 0] };
      if (picks.dashboard) {
        const dashboard = await nodeFromAsset(projectId, "dataSource", picks.dashboard);
        if (!dashboard) return { ok: false, message: "That dataset can't be used. It may have been removed." };
        nodes.push(node("refresh", "report.refreshDashboard", { ...(paletteConfig(projectId, "report.refreshDashboard") as object), datasetId: picks.dashboard }));
        edges.push(wire("check", "data", "refresh", "data"));
        spots.refresh = [2, 0];
      }
      return { ok: true, name, nodes, edges, layout: placed(spots) };
    }

    if (templateId === "sql-report") {
      const read = await nodeFromAsset(projectId, "dataSource", picks.data);
      const dashboard = await nodeFromAsset(projectId, "dataSource", picks.dashboard);
      if (!read || !dashboard) return { ok: false, message: "One of the datasets can't be used. It may have been removed." };
      return {
        ok: true,
        name,
        nodes: [
          node("read", read.operationId, read.config),
          node("query", "data.runSql", paletteConfig(projectId, "data.runSql")),
          node("refresh", "report.refreshDashboard", { ...(paletteConfig(projectId, "report.refreshDashboard") as object), datasetId: picks.dashboard }),
        ],
        edges: [wire("read", "output", "query", "data"), wire("query", "output", "refresh", "data")],
        layout: placed({ read: [0, 0], query: [1, 0], refresh: [2, 0] }),
      };
    }

    if (templateId === "champion-challenger") {
      const read = await nodeFromAsset(projectId, "dataSource", picks.data);
      if (!read) return { ok: false, message: "That dataset can't be used. It may have been removed." };
      const train = await trainStep(projectId, picks.graph);
      if (!train.ok) return train;
      const champion = await nodeFromAsset(projectId, "modelArtifact", picks.champion);
      if (!champion) return { ok: false, message: "That model can't be used. It may have been removed." };
      return {
        ok: true,
        name,
        nodes: [
          node("read", read.operationId, read.config),
          node("split", "ml.splitDataset", paletteConfig(projectId, "ml.splitDataset")),
          train.step,
          node("evaluate", "ml.evaluateModel", paletteConfig(projectId, "ml.evaluateModel")),
          node("champion", champion.operationId, champion.config),
          node("evaluate-champion", "ml.evaluateModel", paletteConfig(projectId, "ml.evaluateModel")),
          // Approved only if the challenger is no worse than the champion on the same rows: accuracy minus the champion's accuracy is at least zero.
          node("gate", "ml.qualityGate", { ...(paletteConfig(projectId, "ml.qualityGate") as object), conditions: [{ metric: "accuracy", op: ">=", value: 0, against: "baseline" }] }),
          node("package", "deploy.buildPackage", paletteConfig(projectId, "deploy.buildPackage")),
        ],
        edges: [
          wire("read", "output", "split", "data"),
          wire("split", "partitions", "train", "data"),
          wire("train", "model", "evaluate", "model"),
          wire("split", "partitions", "evaluate", "data"),
          wire("champion", "model", "evaluate-champion", "model"),
          wire("split", "partitions", "evaluate-champion", "data"),
          wire("evaluate", "metrics", "gate", "metrics"),
          wire("evaluate-champion", "metrics", "gate", "baseline"),
          wire("train", "model", "package", "model"),
          wire("gate", "decision", "package", "decision"),
        ],
        layout: placed({ read: [0, 0], split: [1, 0], train: [2, 0], evaluate: [3, 0], champion: [2, 1], "evaluate-champion": [3, 1], gate: [4, 0], package: [5, 0] }),
      };
    }

    if (templateId === "nightly-scoring") {
      const read = await nodeFromAsset(projectId, "dataSource", picks.data);
      const model = await nodeFromAsset(projectId, "modelArtifact", picks.model);
      const dashboard = await nodeFromAsset(projectId, "dataSource", picks.dashboard);
      if (!read || !dashboard) return { ok: false, message: "One of the datasets can't be used. It may have been removed." };
      if (!model) return { ok: false, message: "That model can't be used. It may have been removed." };
      return {
        ok: true,
        name,
        nodes: [
          node("read", read.operationId, read.config),
          node("model", model.operationId, model.config),
          node("predict", "ml.batchPredict", paletteConfig(projectId, "ml.batchPredict")),
          node("refresh", "report.refreshDashboard", { ...(paletteConfig(projectId, "report.refreshDashboard") as object), datasetId: picks.dashboard }),
        ],
        edges: [wire("read", "output", "predict", "data"), wire("model", "model", "predict", "model"), wire("predict", "predictions", "refresh", "data")],
        layout: placed({ read: [0, 0], model: [0, 1], predict: [1, 0], refresh: [2, 0] }),
      };
    }

    if (templateId === "export-cleaned") {
      const read = await nodeFromAsset(projectId, "dataSource", picks.data);
      if (!read) return { ok: false, message: "That dataset can't be used. It may have been removed." };
      const nodes: PipelineNode[] = [node("read", read.operationId, read.config)];
      const edges: PipelineEdge[] = [];
      let previous = { id: "read", port: "output" };
      const spots: Record<string, [number, number]> = { read: [0, 0] };
      let column = 1;
      if (picks.recipe) {
        const recipe = await nodeFromAsset(projectId, "transformRecipe", picks.recipe);
        if (!recipe) return { ok: false, message: "That recipe can't be used. It may have been removed, or have no readable settings." };
        nodes.push(node("clean", recipe.operationId, recipe.config));
        edges.push(wire(previous.id, previous.port, "clean", "primary"));
        previous = { id: "clean", port: "output" };
        spots.clean = [column++, 0];
      }
      // Saved as a CSV file whatever the data was stored as: what a person opening the folder can read.
      nodes.push(node("save", "files.saveToFolder", { ...(paletteConfig(projectId, "files.saveToFolder") as object), dataFormat: "csv" }));
      edges.push(wire(previous.id, previous.port, "save", "data"));
      spots.save = [column, 0];
      return { ok: true, name, nodes, edges, layout: placed(spots) };
    }

    if (templateId === "batch-score") {
      const read = await nodeFromAsset(projectId, "dataSource", picks.data);
      const model = await nodeFromAsset(projectId, "modelArtifact", picks.model);
      if (!read) return { ok: false, message: "That dataset can't be used. It may have been removed." };
      if (!model) return { ok: false, message: "That model can't be used. It may have been removed." };
      return {
        ok: true,
        name,
        nodes: [node("read", read.operationId, read.config), node("model", model.operationId, model.config), node("predict", "ml.batchPredict", paletteConfig(projectId, "ml.batchPredict"))],
        edges: [wire("read", "output", "predict", "data"), wire("model", "model", "predict", "model")],
        layout: placed({ read: [0, 0], model: [0, 1], predict: [1, 0] }),
      };
    }
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
  return { ok: false, message: "That template can't be built." };
}
