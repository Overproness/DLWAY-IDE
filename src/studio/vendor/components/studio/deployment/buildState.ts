// What a build of a deployment has come to, for a deployment of either kind: a model trained here, or a Hugging Face model. The sections that only make sense for one kind narrow the
// bundle with `isHubBundle`.

import type { BuiltBundle } from "@/lib/deploy/bundle/build";
import type { BundleFile } from "@/lib/deploy/bundle/files";
import type { CheckReport } from "@/lib/deploy/checks/run";
import type { AnyBundle } from "@/lib/deploy/hub/bundle";
import type { RoomForBuild } from "@/lib/deploy/storage";

export type { AnyBundle };

/** The other forms of a trained model's bundle that its targets are made from, when they differ from the bundle in view. */
export interface BuildVariants {
  /** The bundle the Python targets are made from: the ONNX one, when the model was exported and the Python apps are to run on ONNX Runtime. Absent, they are made from `bundle` (on Keras). */
  python: BuiltBundle | null;
  /** The model as an ONNX file, for the Model files target. Absent when the model could not be exported or the export did not pass. */
  onnxFile: BundleFile | null;
}

export const NO_VARIANTS: BuildVariants = { python: null, onnxFile: null };

export interface BuildState {
  status: "idle" | "building" | "ready" | "error" | "refused" | "blocked";
  bundle: AnyBundle | null;
  report: CheckReport | null;
  error: string | null;
  refused: RoomForBuild | null;
  variants?: BuildVariants;
}

export const IDLE_BUILD: BuildState = { status: "idle", bundle: null, report: null, error: null, refused: null };
export const BLOCKED_BUILD: BuildState = { status: "blocked", bundle: null, report: null, error: null, refused: null };
