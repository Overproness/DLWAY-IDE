// A trained run's weights in an export (M6, §3.5): for the PyTorch script, the canonical safetensors (PyTorch layout, the names the script's model has), converted by the same
// code the runner's weights go through; as a TensorFlow.js model, the model.json and weights.bin that `tf.loadLayersModel` reads.

import type { BuiltProject } from "@/lib/portable/export";
import type { Ir } from "@/lib/portable/schema";
import { decodeBase64, tfjsToCanonical, weightsOfArtifact } from "@/lib/portable/weights/convert";
import { writeSafetensors } from "@/lib/portable/weights/safetensors";
import type { ModelArtifactFile } from "@/lib/ml/modelArtifact";

export type ExportedWeights = { ok: true; bytes: Uint8Array } | { ok: false; reason: string };

/** The trained weights as the safetensors file the exported script loads with --weights. Refused, naming what differs, when the run's model is not the design being exported. */
export function pytorchWeights(built: BuiltProject, artifact: ModelArtifactFile): ExportedWeights {
  const file = built.files.find((f) => f.path === `dlway/designs/${built.designSlug}/ir.json`);
  if (!file) return { ok: false, reason: "This design is not portable, so there is no PyTorch model to load weights into." };
  const ir = JSON.parse(new TextDecoder().decode(file.bytes)) as Pick<Ir, "ops" | "parameters">;
  const converted = tfjsToCanonical(weightsOfArtifact(artifact), ir);
  if (!converted.ok) return { ok: false, reason: `That run's weights do not fit the design as it is now (it may have been edited since): ${converted.problems.slice(0, 3).join("; ")}.` };
  return { ok: true, bytes: writeSafetensors(converted.tensors, { format: "pt", writer: "dlway" }) };
}

/** The model as TensorFlow.js saves it: model.json (layers and the list of weights) and weights.bin. */
export function tfjsModelFiles(artifact: ModelArtifactFile): { path: string; bytes: Uint8Array }[] {
  const model = { format: "layers-model", generatedBy: "DLWAY", convertedBy: null, modelTopology: artifact.topology, weightsManifest: [{ paths: ["weights.bin"], weights: artifact.weightSpecs }] };
  return [
    { path: "model.json", bytes: new TextEncoder().encode(JSON.stringify(model)) },
    { path: "weights.bin", bytes: decodeBase64(artifact.weightDataBase64) },
  ];
}
