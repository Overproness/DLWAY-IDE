// The vocabulary of the shape engine: what a tensor's shape is, what the engine says about each layer and connection, and what is wrong and how to mend it.
// See docs/module-plans/M1-live-shape-inference.md.

/** A size after the batch axis. null = not known until data arrives (a sequence's length). */
export type Dim = number | null;
export type Shape = Dim[];

/** How the browser builds a node: as drawn, as a stand-in, not at all, or it is not a layer (a loss, an optimizer, a note). */
export type BuildState = "built" | "placeholder" | "skipped" | "not-a-layer";

/** Why a node has no output shape. */
export type Unknown = "error" | "upstream" | "unchecked" | "open-size";

export interface NodeShapes {
  /** One per input port, in port order; null = upstream is unknown or failed. */
  inputs: (Shape | null)[];
  /** null = cannot be computed (an error here or upstream). */
  output: Shape | null;
  /** Every weight, as TF.js's countParams() counts them for the layer the generator builds. */
  params: number;
  /** The weights training changes (a batch-norm's running averages are not). */
  trainable: number;
  /** Values a field takes from its input when left on "auto" (BatchNorm features, LayerNorm shape). */
  derived?: Record<string, number | string>;
  build: BuildState;
  /** Why `output` is null, when it is. "upstream" means an earlier layer has the problem, and this one gets no mark of its own. */
  unknown?: Unknown;
}

/** One way to mend an issue by editing the graph. Applied through the reducer as a single undoable action. */
export type GraphFix =
  /** Set one field (today's fix). */
  | { kind: "set"; label: string; nodeId: string; key: string; value: string | number }
  /** Let a field follow its input: the value is the one the layer takes from it. */
  | { kind: "auto"; label: string; nodeId: string; key: string; value: string | number }
  /** Put a layer on a connection. */
  | { kind: "insert"; label: string; connectionId: string; layer: string; config?: Record<string, string | number> }
  /** Take a layer out, joining what was before it to what was after it. */
  | { kind: "remove"; label: string; nodeId: string };

export type ShapeIssueCode = "E1" | "E2" | "E3" | "E4" | "E5" | "E6" | "E7" | "E8" | "E9";

export interface ShapeIssue {
  /** Stable (`${code}:${nodeId}[:${connectionId}]`), so a dismissed issue stays dismissed. */
  id: string;
  code: ShapeIssueCode;
  severity: "error" | "warning";
  /** The layer that cannot accept its input. */
  nodeId: string;
  /** The connection that carries the bad tensor: what turns red. */
  connectionId?: string;
  /** Plain language, in the layers' canvas names, sizes written with ×. */
  message: string;
  /** One line of why, for the tooltip's second line. */
  detail?: string;
  /** A run of the code this graph generates is expected to fail, or to train on the wrong thing. */
  fails: boolean;
  /** Best first. Each was tried on a copy of the graph and removes this issue (or replaces it by a later one). */
  fixes: GraphFix[];
}

export interface EdgeShape {
  /** What flows through the connection: the shape its source node outputs. */
  shape: Shape | null;
  issueIds: string[];
  /** The worst issue on this connection. */
  severity?: "error" | "warning";
}

export interface ShapeReport {
  nodes: Map<string, NodeShapes>;
  edges: Map<string, EdgeShape>;
  issues: ShapeIssue[];
  /** The tensor the model ends in: the layer before the Output head, or the last layer. */
  end: { nodeId: string; connectionId?: string; shape: Shape | null } | null;
  /** The engine did not check this graph (a classical or Hugging Face graph has its own checks). */
  unchecked?: "classical" | "hub" | "empty";
}

/** What the bound dataset says about the model's ends. Built by the caller with the same helpers the code generator uses. */
export interface ShapeContext {
  /** How many feature columns the generated code feeds a flat Input. Null when no table is bound. */
  fedFeatures?: number | null;
  /** The size of each picture, when the dataset is an image manifest. */
  imageShape?: [number, number, number] | null;
  /** The target the single head predicts, so the model's end can be checked against it. */
  head?: { targetColumn: string; taskType: "classification" | "binary" | "regression"; classes: number } | null;
  /** The dataset's name, for messages. */
  datasetName?: string;
  /** Train runs on PyTorch (the desktop app's choice): the layers the browser has no TF.js layer for are built, and checked by the portable format's own shape rules. */
  pytorch?: boolean;
}
