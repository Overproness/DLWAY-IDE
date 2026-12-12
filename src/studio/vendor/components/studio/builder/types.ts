// The model graph's data shapes. They live apart from the canvas component so the code generators,
// the estimator and the tests can use them without loading the editor.

import type { DatasetMLSchema } from "@/lib/dataHub/schema/mlSchema";

export interface BuilderNodeData {
  id: string;
  type: string;
  x: number;
  y: number;
  config: Record<string, string | number>;
}

export interface Connection {
  id: string;
  fromNode: string;
  fromPort: number;
  toNode: string;
  toPort: number;
}

export interface SharedDataset {
  name: string;
  /** The Data Hub dataset these rows are from, and which version of it. A run records both, so a model says what it was trained on. */
  datasetId?: string;
  versionId?: string;
  versionNumber?: number;
  /** The number of the dataset's current version (the one the rest of the Studio sees), so a run on any other can be named for it (lib/ml/runContext.ts, modelNameForVersion). */
  currentVersionNumber?: number;
  headers: string[];
  rows: (string | number)[][];
  records: Record<string, string | number>[];
  queryBacked?: boolean;
  databaseToken?: string;
  serverDatasetId?: string;
  /** Target column(s)/image shape carried through from PrepFlow (see lib/dataHub/materialize.ts).
   *  DataSource (components/studio/StudioShell.tsx's activeDataset) structurally satisfies this — sharedDataset
   *  is always really a DataSource under the hood. */
  modelMeta?: {
    targetColumns?: string[];
    imageShape?: [number, number, number];
  };
  /** The Schema Editor's saved ML column roles (lib/dataHub/schema/mlSchema.ts) — see
   *  DataSource.mlSchema's own doc comment. Used to suggest a default target column when
   *  PrepFlow's modelMeta hasn't already set one, and by tfCodeGenerator.ts/classicalCodeGenerator.ts
   *  to exclude id/timestamp/group/ignore/unresolved columns from the auto-computed feature set. */
  mlSchema?: DatasetMLSchema;
  /** The sorted distinct values of a classification target, by column, worked out by the data engine for a table whose rows are not in the page (`records` is empty): what
   *  `computeLabelValues` would read from the rows. Only the whole-table export (lib/portable/data/exportFromEngine.ts) and whole-table training (lib/ml/wholeTableRun.ts) set it. */
  labelValues?: Record<string, string[]>;
  /** How many rows the table has, for a table whose rows are not in the page (`records` is empty); the generated code's comment says it. */
  totalRows?: number;
}

export interface ModelGraph {
  nodes: BuilderNodeData[];
  connections: Connection[];
}

/** How the generated training code fits the model — the Training dialog's fields. */
export interface TrainingSettings {
  modelName: string;
  /** Epoch interval of the rolling checkpoint; 0 writes none. */
  checkpointFrequency: number;
  resume: boolean;
  epochs: number;
  batchSize: number;
  shuffle: boolean;
  earlyStoppingEnabled: boolean;
  earlyStoppingPatience: number;
  /** A saved model whose weights training begins from (its path in the model list); null starts from random weights. */
  startFrom: string | null;
  /** The run's seed. It decides which rows are held out for validation, and is recorded with every run and written into a portable project's runner
   *  settings. Left unset, the hold-out uses 42 (what it always used) and a portable project uses its own default. */
  seed?: number;
  /** How many runs one Train makes: the run and (repeats - 1) more with the next seeds, as a group whose mean and interval the Runs tab shows. 1 when unset. */
  repeats?: number;
  /** With several runs: hold out the same rows in every one of them, so the seeds change only the starting weights, dropout and shuffle (neural networks, data without a split column). */
  sameSplit?: boolean;
  /** Measure what each layer does after every epoch (lib/xray) and say what looks wrong. Costs a little time per epoch; training is unchanged. Off when unset. */
  xray?: boolean;
  /** With X-ray: probe about four times an epoch. */
  xrayDetailed?: boolean;
}

export const DEFAULT_TRAINING: TrainingSettings = {
  modelName: "my-model",
  checkpointFrequency: 1,
  resume: false,
  epochs: 10,
  batchSize: 32,
  shuffle: true,
  earlyStoppingEnabled: false,
  earlyStoppingPatience: 3,
  startFrom: null,
};

/** The settings a stored model keeps, with the defaults for what it does not say. Every setting must be read back here: the canvas takes the stored settings again whenever the project
 *  changes, so one left out is silently switched off. */
export function trainingFromSaved(saved: Partial<TrainingSettings> | undefined): TrainingSettings {
  return {
    modelName: saved?.modelName || DEFAULT_TRAINING.modelName,
    checkpointFrequency: typeof saved?.checkpointFrequency === "number" ? saved.checkpointFrequency : DEFAULT_TRAINING.checkpointFrequency,
    resume: saved?.resume ?? DEFAULT_TRAINING.resume,
    epochs: saved?.epochs || DEFAULT_TRAINING.epochs,
    batchSize: saved?.batchSize || DEFAULT_TRAINING.batchSize,
    shuffle: saved?.shuffle ?? DEFAULT_TRAINING.shuffle,
    earlyStoppingEnabled: saved?.earlyStoppingEnabled ?? DEFAULT_TRAINING.earlyStoppingEnabled,
    earlyStoppingPatience: saved?.earlyStoppingPatience || DEFAULT_TRAINING.earlyStoppingPatience,
    startFrom: typeof saved?.startFrom === "string" && saved.startFrom ? saved.startFrom : null,
    ...(typeof saved?.seed === "number" ? { seed: saved.seed } : null),
    ...(typeof saved?.repeats === "number" ? { repeats: saved.repeats } : null),
    ...(saved?.sameSplit === true ? { sameSplit: true } : null),
    ...(saved?.xray === true ? { xray: true } : null),
    ...(saved?.xray === true && saved?.xrayDetailed === true ? { xrayDetailed: true } : null),
  };
}

/** What a modelGraph project asset keeps in metadata.graph. */
export interface PersistedModelGraph extends ModelGraph {
  viewport: {
    pan: { x: number; y: number };
    zoom: number;
    gridSnap: boolean;
  };
  training: Pick<TrainingSettings, "modelName" | "checkpointFrequency" | "resume"> & Partial<TrainingSettings>;
  datasetId?: string;
}

export type RuntimeTarget = "browser" | "remote";
export type RemoteRuntimeStatus = "disconnected" | "connecting" | "ready" | "running" | "reconnecting" | "error";
