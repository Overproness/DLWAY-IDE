// The Studio Agent's hands on the Model Builder's canvas (module plan M12 §4.3). Three capabilities, all with no network use:
//   builder.describe  reads the open model design as text under its canvas names, with its problems;
//   builder.explain   answers a question about it from DLWAY's own checks (problems and fixes, a layer's shapes and weights, where the size is, why a run stopped);
//   builder.edit      changes it, as ONE reviewed edit: the same checks as the canvas's own command bar (the names must be on the canvas, the settings must be ones the layer has,
//                     the result must not add an error the shape engine finds), so an edit that would break the model is refused with the engine's message and the agent can
//                     correct itself once. What is written is a new version of the design asset, which the Builder adopts and the agent's Undo restores like any asset it wrote.
// Nothing here is for a particular model provider: it works with whichever one the agent uses, including a model on this computer.

import { z } from "zod";
import { registerStudioCapability } from "./catalog";
import { canvasEditItemSchema } from "../canvas/modelCommands";
import { getAsset, getProjectAssets, peekProject, type ProjectAsset } from "@/lib/project-store";

function designAsset(projectId: string, assetId?: string): ProjectAsset {
  const project = peekProject(projectId);
  const id = assetId ?? project?.active.modelGraphId ?? getProjectAssets(projectId).find((a) => a.type === "modelGraph")?.id;
  const asset = id ? getAsset(id, projectId) : undefined;
  if (!asset || asset.type !== "modelGraph") throw new Error("There is no model design in this project to work on. Create one first (models.save) or open one in the Model Builder.");
  if (asset.metadata?.researchAuthority === "code") throw new Error("This design is a Research architecture whose source code is authoritative. Edit it in Research, not here.");
  return asset;
}

export function registerBuilderCapabilities() {
  registerStudioCapability({
    id: "builder.describe",
    domain: "modelBuilder",
    title: "Describe the model design on the canvas",
    description:
      "Read a Model Builder design as text: its layers in order under their canvas names (\"Dense 1\"), their settings, the shape each produces, the problems the checker finds and the training settings. Use the canvas names in builder.edit.",
    inputSchema: z.object({ assetId: z.string().optional() }).strict(),
    effects: "read",
    network: "none",
    cancellable: false,
    retryable: true,
    async execute(input, ctx) {
      const asset = designAsset(ctx.projectId, input.assetId as string | undefined);
      const [{ describeCanvas }, { inferGraphShapes, shapeContextFor }, { validateGraph }] = await Promise.all([
        import("@/components/studio/builder/canvasDescribe"),
        import("@/components/studio/builder/shapes"),
        import("@/components/studio/builder/validation"),
      ]);
      const persisted = asset.metadata.graph as { nodes?: unknown[]; connections?: unknown[]; training?: { epochs?: number; batchSize?: number; modelName?: string } } | undefined;
      if (!persisted?.nodes || !persisted.connections) throw new Error("This design has no graph yet.");
      const graph = { nodes: persisted.nodes, connections: persisted.connections } as import("@/components/studio/builder/types").ModelGraph;
      const report = inferGraphShapes(graph, shapeContextFor(null, graph.nodes));
      const problems = validateGraph(graph, null, {}, report);
      const text = describeCanvas({ graph, modelName: asset.name, report, problems, training: persisted.training && typeof persisted.training.epochs === "number" && typeof persisted.training.batchSize === "number" ? { epochs: persisted.training.epochs, batchSize: persisted.training.batchSize } : undefined });
      return { outputs: { assetId: asset.id, name: asset.name, text, problems: problems.slice(0, 20).map((p) => ({ severity: p.severity, message: p.message })) }, summary: text.slice(0, 29000) };
    },
  });

  registerStudioCapability({
    id: "builder.explain",
    domain: "modelBuilder",
    title: "Explain a problem, a layer or the model's size from DLWAY's own checks",
    description:
      "Answer a question about a Model Builder design from DLWAY's own checks, with their evidence: what is wrong (and the fixes), what a layer is and does here (shapes in and out, weights), why the model is big or slow, why the last run stopped. Ask in words, naming layers by their canvas names (\"what is wrong with Dense 2?\", \"explain the first Dense layer\"). Use its text as the source of an answer, not a guess.",
    inputSchema: z.object({ question: z.string().min(1).max(500), assetId: z.string().optional() }).strict(),
    effects: "read",
    network: "none",
    cancellable: false,
    retryable: true,
    async execute(input, ctx) {
      const asset = designAsset(ctx.projectId, input.assetId as string | undefined);
      const [{ explainCanvas }, { inferGraphShapes, shapeContextFor }, { validateGraph }] = await Promise.all([
        import("@/components/studio/builder/canvasExplain"),
        import("@/components/studio/builder/shapes"),
        import("@/components/studio/builder/validation"),
      ]);
      const persisted = asset.metadata.graph as { nodes?: unknown[]; connections?: unknown[] } | undefined;
      if (!persisted?.nodes || !persisted.connections) throw new Error("This design has no graph yet.");
      const graph = { nodes: persisted.nodes, connections: persisted.connections } as import("@/components/studio/builder/types").ModelGraph;
      const report = inferGraphShapes(graph, shapeContextFor(null, graph.nodes));
      const question = String(input.question);
      // The checks answer questions; an instruction phrased as one ("explain …") is read the same way.
      const answer = explainCanvas(/[?]$/.test(question.trim()) || /^(why|what|how|is|are|does|explain|describe|tell me)/i.test(question.trim()) ? question : `${question}?`, { graph, report, problems: validateGraph(graph, null, {}, report) });
      if (!answer) return { outputs: { assetId: asset.id, answered: false }, summary: "DLWAY's checks do not answer this question. Read the design with builder.describe and answer from it." };
      const text = `${answer.title}. ${answer.text}${answer.evidence.length ? `\nEvidence:\n${answer.evidence.map((line) => `- ${line}`).join("\n")}` : ""}`;
      return { outputs: { assetId: asset.id, answered: true, title: answer.title, text: answer.text, evidence: answer.evidence }, summary: text.slice(0, 8000) };
    },
  });

  registerStudioCapability({
    id: "builder.edit",
    domain: "modelBuilder",
    title: "Edit the model design on the canvas",
    description:
      "Change a Model Builder design with up to eight edits, each in the canvas's names: add (a kind of layer, with settings, after/before/between layers or at start/end), block (conv, residual or head), remove, set (settings of a layer), connect, disconnect, rename, training (epochs, batchSize, learningRate, seed). Read builder.describe first. The whole list is checked on a copy and applied together or not at all; an edit that would add an error is refused with the reason.",
    inputSchema: z.object({ assetId: z.string().optional(), commands: z.array(canvasEditItemSchema).min(1).max(8) }).strict(),
    effects: "artifact",
    network: "none",
    cancellable: false,
    retryable: false,
    async execute(input, ctx) {
      const asset = designAsset(ctx.projectId, input.assetId as string | undefined);
      const [{ readModelAnswer }, { canvasVocabulary }, { proposeCommands }, { layerNames, isAnnotation }, { saveModelGraph }, { DEFAULT_TRAINING }] = await Promise.all([
        import("../canvas/modelCommands"),
        import("../canvas/vocabulary"),
        import("@/components/studio/builder/canvasProposal"),
        import("@/components/studio/builder/nodeMeta"),
        import("@/lib/ml/modelDesigns"),
        import("@/components/studio/builder/types"),
      ]);
      const persisted = asset.metadata.graph as { nodes?: unknown[]; connections?: unknown[]; viewport?: { pan?: { x: number; y: number }; zoom?: number; gridSnap?: boolean }; training?: Partial<import("@/components/studio/builder/types").TrainingSettings> } | undefined;
      if (!persisted?.nodes || !persisted.connections) throw new Error("This design has no graph yet.");
      const graph = { nodes: persisted.nodes, connections: persisted.connections } as import("@/components/studio/builder/types").ModelGraph;
      const names = layerNames(graph.nodes);
      const layers = graph.nodes.filter((n) => !isAnnotation(n.type)).map((n) => ({ id: n.id, name: names.get(n.id) ?? n.type, type: n.type }));
      const read = readModelAnswer({ commands: input.commands }, layers, canvasVocabulary());
      if (read.status !== "commands") throw new Error(read.status === "invalid" ? read.problems.join(" ") : "No edit was given.");
      const training = { ...DEFAULT_TRAINING, ...persisted.training };
      const outcome = proposeCommands(graph, read.commands, { dataset: null, training });
      if (!outcome.ok) throw new Error(outcome.reason);
      const { proposal } = outcome;
      const saved = saveModelGraph(
        ctx.projectId,
        asset.id,
        { graph: proposal.graph, training: { ...training, ...(proposal.training ?? {}) }, gridSnap: persisted.viewport?.gridSnap ?? true, viewport: persisted.viewport?.pan ? { x: persisted.viewport.pan.x, y: persisted.viewport.pan.y, zoom: persisted.viewport.zoom ?? 1 } : undefined },
        { activate: false },
      );
      if (!saved) throw new Error("The edited design could not be saved.");
      const summary = proposal.lines.join(" ") + (proposal.warnings.length ? ` Warnings: ${proposal.warnings.join(" ")}` : "");
      return { outputs: { assetId: saved.id, lines: proposal.lines, warnings: proposal.warnings, added: proposal.added.length }, artifacts: [{ label: saved.name, module: "modelBuilder", assetId: saved.id }], summary: summary || "Edited the design." };
    },
  });
}
