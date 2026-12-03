// Scoring a run that was read back from the project folder, so it shows up in Compare models like a run trained here.
//
// Compare reads the `evaluationRun` records that an Evaluate step, or the end of a Model Builder run, leaves. An imported run has none, and the Data Hub's
// copy of its data may not be in this browser. But the project folder holds the dataset version the run used, with the split it used, so the imported model
// is scored on that: its own train, validation and test rows, exactly as a run trained here is scored on its own. The same function writes the same records
// (lib/ml/runEvaluation.ts), so Compare cannot tell them apart.
//
// It is an extra and never fails an import: a model that reads pictures, data that is too large to be in the folder, data that is not the data the run
// read, or a scoring that fails is reported in the result and the run stays imported, unscored.

import type { ModelArtifactFile } from "@/lib/ml/modelArtifact";
import { deserializeModelArtifact } from "@/lib/ml/modelArtifact";
import { recordNeuralRunEvaluations } from "@/lib/ml/runEvaluation";
import { readTabularVersion } from "./data/readVersion";
import type { ImportedRun, ProjectFiles } from "./read";
import type { Project } from "./schema";

export interface ScoreImportInput {
  projectId: string;
  files: ProjectFiles;
  index: Project;
  imported: ImportedRun;
  artifact: ModelArtifactFile;
  /** The asset the model was registered as. */
  modelAssetId: string;
  /** Assets the evaluation derives from, for lineage. */
  inputs: string[];
}

export interface ScoreImportResult {
  ok: boolean;
  message: string;
}

/** Rows scored per call, so a large table does not hold the page for long. */
const BATCH = 1000;
const nextTurn = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** Predicts on this thread, a batch at a time with a turn given back to the page between batches. */
async function predictorFor(artifact: ModelArtifactFile): Promise<{ predict: (features: number[][], headIndex: number) => Promise<number[][]>; dispose: () => void }> {
  const [tf, model] = await Promise.all([import("@tensorflow/tfjs"), deserializeModelArtifact(artifact)]);
  return {
    predict: async (features, headIndex) => {
      const out: number[][] = [];
      for (let i = 0; i < features.length; i += BATCH) {
        const x = tf.tensor2d(features.slice(i, i + BATCH));
        const y = model.predict(x) as import("@tensorflow/tfjs").Tensor | import("@tensorflow/tfjs").Tensor[];
        const outputs = Array.isArray(y) ? y : [y];
        try {
          out.push(...((await outputs[headIndex].array()) as number[][]));
        } finally {
          x.dispose();
          outputs.forEach((t) => t.dispose());
        }
        await nextTurn();
      }
      return out;
    },
    dispose: () => model.dispose(),
  };
}

export async function scoreImportedRun(input: ScoreImportInput): Promise<ScoreImportResult> {
  const { imported, index } = input;
  const none = (message: string): ScoreImportResult => ({ ok: false, message });
  if (!imported.ir) return none("the design could not be read");
  const version = index.datasets.flatMap((d) => d.versions).find((v) => v.id === imported.datasetVersionId);
  if (!version) return none("the project does not list the dataset version this run read");
  let predictor: Awaited<ReturnType<typeof predictorFor>> | null = null;
  try {
    const table = await readTabularVersion(input.files, version, imported.ir, imported.dataContentHash);
    if (!table.ok) return none(table.note);
    predictor = await predictorFor(input.artifact);
    const result = await recordNeuralRunEvaluations({
      projectId: input.projectId,
      modelAssetId: input.modelAssetId,
      artifact: input.artifact,
      records: table.records,
      headers: table.headers,
      inputs: input.inputs,
      predict: predictor.predict,
    });
    return { ok: result.ok, message: result.message };
  } catch (error) {
    return none(`scoring failed: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    predictor?.dispose();
  }
}
