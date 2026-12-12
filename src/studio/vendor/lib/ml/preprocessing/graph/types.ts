import type { Node, Edge } from "@xyflow/react";
import type { DataFrame } from "../types";

export type PrepFlowNodeStatus = "not_configured" | "configured" | "executed" | "error";

export interface SourceNodeData extends Record<string, unknown> {
  kind: "source";
  datasetId: string;
  datasetName: string;
}

export interface StepNodeData extends Record<string, unknown> {
  kind: "step";
  transformId: string;
  /** Starts {} — no auto-populated defaults. The form shows each param's declared `default`
   *  as a visible placeholder/starting value, but nothing is silently baked into the node until
   *  the user hits Apply (PLAN §1 — "every parameter must be user-set at configuration time"). */
  params: Record<string, unknown>;
  enabled: boolean;
  label?: string;
  status: PrepFlowNodeStatus;
  errorMessage?: string;
}

export interface OutputNodeData extends Record<string, unknown> {
  kind: "output";
  name: string;
  materializedAssetId?: string;
}

export type PrepFlowNodeData = SourceNodeData | StepNodeData | OutputNodeData;

export type PrepFlowNode = Node<PrepFlowNodeData>;

export interface PreprocessingGraph {
  id: string;
  name: string;
  nodes: PrepFlowNode[];
  edges: Edge[];
  version: number;
  createdAt: number;
  updatedAt: number;
  /** Columns marked as the prediction target(s) for this workflow. Consumed by target-aware
   *  transforms (stratified split, SMOTE, target/WoE encoding — see graphRunner.ts's
   *  `_targetColumn` injection) and carried through materialize.ts into the output dataset's
   *  `modelMeta` so Model Builder can pre-populate Output node(s) without the user re-selecting. */
  targetColumns?: string[];
}

/** Per-node cached execution result — powers "live preview of any node" and lets a node's
 *  config panel resolve its live upstream schema (via dfToColumnMeta on the upstream result)
 *  without a separate schema-inference pass. */
export type NodeResult =
  | {
      status: "ok";
      df: DataFrame;
      log: string[];
      /** On a Source node: the dataset version that was read, so the canvas can say when the dataset has a newer one and a saved result knows what it was made from. */
      version?: { id: string; number?: number };
      /** A table too big for the page (engineSteps.ts): the whole result is this query in the data engine, and `df` holds its first rows only. */
      engine?: import("./engineSteps").EngineFrame;
    }
  | { status: "error"; error: string };

export function isStepNode(node: PrepFlowNode): node is Node<StepNodeData> {
  return node.data.kind === "step";
}

export function isSourceNode(node: PrepFlowNode): node is Node<SourceNodeData> {
  return node.data.kind === "source";
}

export function isOutputNode(node: PrepFlowNode): node is Node<OutputNodeData> {
  return node.data.kind === "output";
}
