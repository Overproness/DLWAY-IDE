// A saved model as the standard TF.js layers files: `model.json` and binary weight shards. The weights are binary, not base64
// inside a page: a third smaller, cacheable by the browser, and loadable by `tf.loadLayersModel("model/model.json")` with no
// DLWAY runtime at all.

import type { ModelArtifactFile } from "@/lib/ml/modelArtifact";
import { bytesFromBase64 } from "../runtime/files";
import { jsonFile, type BundleFile } from "./files";

/** The largest a weight file is. TF.js's own converter uses 4 MB so that browsers fetch shards in parallel and cache them. */
export const SHARD_BYTES = 4 * 1024 * 1024;

export const MODEL_JSON_PATH = "model/model.json";

export function modelFiles(artifact: ModelArtifactFile): BundleFile[] {
  const weights = bytesFromBase64(artifact.weightDataBase64);
  const count = Math.ceil(weights.length / SHARD_BYTES);
  const names = Array.from({ length: count }, (_, i) => `group1-shard${i + 1}of${count}.bin`);
  const shards: BundleFile[] = names.map((name, i) => ({
    path: `model/${name}`,
    bytes: weights.subarray(i * SHARD_BYTES, (i + 1) * SHARD_BYTES),
    contentType: "application/octet-stream",
  }));
  const modelJson = {
    format: "layers-model",
    generatedBy: "DLWAY",
    convertedBy: null,
    modelTopology: artifact.topology,
    weightsManifest: [{ paths: names, weights: artifact.weightSpecs }],
  };
  return [jsonFile(MODEL_JSON_PATH, modelJson), ...shards];
}
