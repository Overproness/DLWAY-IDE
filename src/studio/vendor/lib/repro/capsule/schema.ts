// The capsule (M4): everything that decides what a training run did, and what it did, in one document that is hashed.
//
//   - Code. The exact script that ran, by hash (its text is a blob), not "what the design generates today": the generator changes with the app.
//   - Data. The dataset version, and a hash of the rows the run read. A version that changed since cannot be mistaken for the one the run used.
//   - Training. The settings and the seed. A seeded run (lib/repro/seed.ts) trains the same way again; one without a seed (an older run) cannot be repeated exactly.
//   - Environment. The app version and commit, the TensorFlow.js version and backend, the GPU. What explains a difference between two runs of the same capsule.
//   - Results. The epochs, the final metrics and the hash of the weights, so a run done again can be compared with it.
//
// A fact the run could not know is null, and `notRecorded` says why. It is never filled with a guess.

import { z } from "zod";

export const CAPSULE_VERSION = 1 as const;

const hash = z.string().regex(/^sha256:[0-9a-f]{64}$/, "a sha256: hash");
const optionalNumber = z.number().nullable();

export const RUN_KINDS = ["builder-tfjs", "builder-classical", "research", "pipeline-step", "finetune-kernel", "finetune-browser", "native-pytorch"] as const;
export type CapsuleRunKind = (typeof RUN_KINDS)[number];

const epochSchema = z.object({
  epoch: z.number(),
  loss: z.number().optional(),
  accuracy: z.number().optional(),
  valLoss: z.number().optional(),
  valAccuracy: z.number().optional(),
});

export const capsuleSchema = z.object({
  /** 1 for a run that recorded its own capsule; 0 for one built afterwards from what an older run kept (it says what it lacks). */
  capsuleVersion: z.union([z.literal(0), z.literal(1)]),
  run: z.object({
    id: z.string(),
    kind: z.enum(RUN_KINDS),
    projectId: z.string(),
    startedAt: optionalNumber,
    finishedAt: optionalNumber,
    status: z.enum(["completed", "stopped", "failed"]),
    /** The run this one is a verification of. Not part of the hash: a run done again must hash the same as the run it repeats. */
    verifyOf: z.string().nullable(),
  }),
  design: z
    .object({
      modelGraphId: z.string().nullable(),
      /** Hash of the graph (layers, connections, training settings) the run started from. */
      graphHash: hash,
      layers: z.number().int().nonnegative(),
      parameters: z.number().int().nonnegative().nullable(),
    })
    .nullable(),
  code: z
    .object({
      filename: z.string(),
      /** The script's text, kept in the project's blob store under this hash. */
      blob: hash,
      hash,
      /** Which app wrote the script, e.g. "tfCodeGenerator@1.54.3". */
      generator: z.string(),
    })
    .nullable(),
  data: z
    .object({
      datasetId: z.string().nullable(),
      name: z.string(),
      versionId: z.string().nullable(),
      versionNumber: z.number().int().nullable(),
      treeId: z.string().nullable(),
      /** Hash of the rows (columns in the order of `columns`) the run read. */
      /** Null for a run made before runs hashed their rows. */
      contentHash: hash.nullable(),
      rows: z.number().int().nonnegative(),
      columns: z.array(z.string()),
      features: z.array(z.string()),
      target: z.string().nullable(),
      classes: z.array(z.string()).nullable(),
      split: z.object({ method: z.enum(["column", "held-out", "none"]), seed: z.number().nullable(), fraction: z.number().nullable() }),
    })
    .nullable(),
  training: z.object({
    settings: z.record(z.string(), z.unknown()),
    /** The seed the run drew from. Null for a run that was not seeded. */
    seed: z.number().int().min(0).max(0xffffffff).nullable(),
    /** The worker confirmed it seeded the run (the seed was applied, not only written into the code). */
    seeded: z.boolean(),
    /** What the settings became, when the run had to change them to fit in memory (M7); null when it did not. */
    effective: z.record(z.string(), z.unknown()).nullable(),
    recoveries: z.array(z.record(z.string(), z.unknown())).nullable(),
  }),
  environment: z.object({
    dlway: z.object({ version: z.string(), commit: z.string().nullable(), buildTime: z.string().nullable() }),
    runtime: z.enum(["browser", "kernel", "native"]),
    browser: z.object({ brands: z.string().nullable(), platform: z.string().nullable(), deviceMemoryGB: z.number().nullable(), cores: z.number().nullable() }).nullable(),
    tfjs: z.object({ version: z.string().nullable(), backend: z.string().nullable(), flags: z.record(z.string(), z.unknown()) }).nullable(),
    gpu: z.object({ vendor: z.string().nullable(), architecture: z.string().nullable(), description: z.string().nullable(), kind: z.string().nullable() }).nullable(),
    python: z
      .object({ version: z.string().nullable(), packages: z.record(z.string(), z.string()), cuda: z.string().nullable(), device: z.string().nullable(), deterministicAlgorithms: z.boolean().nullable() })
      .nullable(),
  }),
  project: z.object({ git: z.object({ head: z.string(), dirty: z.boolean(), branch: z.string().nullable() }).nullable() }),
  results: z.object({
    history: z.array(epochSchema),
    metrics: z.record(z.string(), z.number()),
    /** The model's answers on up to 1,000 held-out rows, kept to compare a run done again with this one (a blob). */
    predictions: z.object({ rows: z.number().int().nonnegative(), blob: hash, hash }).nullable(),
  }),
  artifacts: z.object({
    model: z.object({ assetId: z.string().nullable(), path: z.string().nullable(), weightsHash: hash.nullable() }).nullable(),
  }),
  /** Each fact the run could not record, and why. */
  notRecorded: z.array(z.object({ field: z.string(), reason: z.string() })),
  /** Hash of everything above, except what differs between a run and the run that repeats it (ids, times, verifyOf). */
  hash,
});

export type Capsule = z.infer<typeof capsuleSchema>;
export type CapsuleEpoch = z.infer<typeof epochSchema>;

/** What a capsule needs before the run has a result: fixed when the run starts (lib/ml/runContext.ts carries it to the end). */
export interface CapsuleStart {
  filename: string;
  /** The script that runs. Moved into the blob store when the run ends; the capsule keeps its hash. */
  codeText: string;
  codeHash: string;
  generator: string;
  design: { modelGraphId: string | null; graphHash: string; layers: number } | null;
  data: NonNullable<Capsule["data"]> | null;
  settings: Record<string, unknown>;
  seed: number | null;
  kind: CapsuleRunKind;
  /** The run this one repeats, for a verification. */
  verifyOf: string | null;
}
