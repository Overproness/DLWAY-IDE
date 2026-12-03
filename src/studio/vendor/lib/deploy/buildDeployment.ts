// A deployment's newest build, made with no screen: what the Deployment section does when it builds a page, as one call a pipeline step or the Copilot can make. It reads what the person
// set on the deployment (the corrections to the signature, the page, how the model runs and how its weights are stored), works out what the model takes and gives from the model and the
// data it was trained on, builds the bundle (and its ONNX form where the export passes the check), and runs every check. Nothing is published or stored here.

import type { ModelArtifactFile } from "@/lib/ml/modelArtifact";
import { getAsset } from "@/lib/project-store";
import { defaultAppSpec } from "./app/defaults";
import { resolveAppSpec, type AppSpec } from "./app/spec";
import { buildBundle, type BuiltBundle } from "./bundle/build";
import { loadRuntimeFiles, type ReadRuntimeFile } from "./bundle/runtimeFiles";
import type { CardFacts } from "./card";
import { checkResult, runChecks, type CheckReport, type CheckResult } from "./checks/run";
import { gatherCardFacts } from "./facts";
import { recordedAnswersOf } from "./native";
import { runOnnxCheck, type GateState } from "./onnx/check";
import type { EngineHandle } from "@/lib/dataHub/engine/types";
import { gatherHeldOut } from "./heldOut/gather";
import type { HeldOutInput } from "./heldOut/score";
import { findPrep } from "./prep/find";
import { lowerPrep } from "./prep/lower";
import { tokenizerFromPrep } from "./prep/tokenizer";
import { profileForModel } from "./profile";
import { quantizeArtifact } from "./quantize";
import type { Deployment } from "./records";
import type { Tf } from "./runtime/prep";
import { resolveSignature } from "./signature/resolve";
import type { ResolvedSignature } from "./signature/types";
import type { TargetVariants } from "./targets";

export interface DeployableInput {
  projectId: string;
  deployment: Deployment;
  /** The model to build, which is the deployment's own unless a newer one is being put in its place. */
  modelAssetId: string;
  artifact: ModelArtifactFile;
  /** Reads the runtime's files. Defaults to fetching them from the Studio's own origin. */
  readRuntime?: ReadRuntimeFile;
  /** The TF.js to run the sample inputs with. Defaults to loading TF.js. */
  tf?: Tf;
  /** Whether to ask ONNX Runtime Web (in a frame) about the export. Needs a page; without one the model stays on TensorFlow.js and Keras. Default: when the deployment's settings ask for ONNX. */
  onnx?: "check" | "skip";
  /** The Data Hub's query engine, or how to start one, to read held-out rows with. Default: the Data Hub's own, started when a model has an evaluation to be held to. */
  engine?: EngineHandle | (() => Promise<EngineHandle>);
  /** "skip" leaves out the check that scores the bundle on held-out rows (it reads the data and runs the model on a thousand rows). */
  heldOut?: "check" | "skip";
  /** What the build is for, so that the export is only checked when something will use it: the Python apps and the model repository are the places that carry an ONNX file besides the page. Default: everything. */
  forPython?: boolean;
  onProgress?: (message: string) => void;
}

export type Deployable =
  | {
      ok: true;
      bundle: BuiltBundle;
      report: CheckReport;
      variants: TargetVariants;
      app: AppSpec;
      facts: CardFacts;
      resolved: ResolvedSignature;
      /** What ONNX Runtime Web said about the export, when it was asked. */
      onnx: GateState;
      /** Things worth telling the person: ONNX asked for and not available, for one. */
      notes: string[];
    }
  | { ok: false; reason: string; report?: CheckReport };

/** Builds a deployment's page and everything its targets are made from, and checks it. Never throws for something a person can act on: that is `{ ok: false, reason }`. */
export async function buildDeployable(input: DeployableInput): Promise<Deployable> {
  const { projectId, deployment, modelAssetId, artifact } = input;
  const notes: string[] = [];
  const metadata = getAsset(modelAssetId, projectId)?.metadata;
  const profile = await profileForModel(projectId, modelAssetId).catch(() => null);
  const foundPrep = await findPrep(projectId, modelAssetId, artifact).catch(() => null);
  const lowered = foundPrep && artifact.featureNames?.length && artifact.modality.input === "tabular" ? lowerPrep(foundPrep.source, artifact.featureNames) : null;
  const tokenizer = foundPrep && artifact.modality.input === "text" ? tokenizerFromPrep(foundPrep.source) : null;
  const prep = lowered?.ok || tokenizer ? { lowered: lowered?.ok ? lowered : undefined, rawProfile: foundPrep?.rawProfile, tokenizer: tokenizer ?? undefined } : undefined;
  const resolved = resolveSignature({ artifact, metadata, profile: profile?.profile, corrections: deployment.corrections, prep });
  if (!resolved.ready) {
    const blocking = resolved.findings.find((f) => f.severity === "blocking");
    return { ok: false, reason: `This model cannot be deployed yet: ${blocking?.message ?? "what it takes and gives is not known."}${blocking?.fix ? ` ${blocking.fix}` : ""}` };
  }

  const name = deployment.name;
  const app = resolveAppSpec(deployment.app, defaultAppSpec(resolved.signature, name));
  const builtArtifact = (() => {
    try {
      return quantizeArtifact(artifact, deployment.format.weights);
    } catch {
      return artifact;
    }
  })();

  input.onProgress?.("Building the page…");
  const tf = input.tf ?? ((await import("@tensorflow/tfjs")) as unknown as Tf);
  const runtime = await loadRuntimeFiles(input.readRuntime);
  const base = { artifact: builtArtifact, signature: resolved.signature, name, app, runtime };

  // ONNX: asked about when the deployment wants it, and only where there is a page for the frame to live in.
  const wantsOnnx = deployment.format.web === "onnx" || (deployment.format.python === "auto" && input.forPython !== false);
  let onnx: GateState = { status: "off" };
  if (wantsOnnx && input.onnx !== "skip" && resolved.signature.input.kind !== "audio") {
    if (typeof document === "undefined") notes.push("ONNX Runtime was not asked about this model, because nothing here can open the frame it runs in. The page runs on TensorFlow.js and the Python apps on Keras.");
    else {
      input.onProgress?.("Holding the ONNX export to TensorFlow.js…");
      onnx = await runOnnxCheck({ artifact: builtArtifact, signature: resolved.signature, name, runtime, tf });
      if (onnx.status === "failed") notes.push(`${onnx.message} The page runs on TensorFlow.js and the Python apps on Keras.`);
      if (onnx.status === "unavailable") notes.push(`This model cannot be written as ONNX (${onnx.unsupported.map((u) => `${u.layer}: ${u.reason}`).join("; ")}), so the page runs on TensorFlow.js and the Python apps on Keras.`);
    }
  }
  const onnxPassed = onnx.status === "passed";
  const webOnnx = deployment.format.web === "onnx" && onnxPassed;
  const pythonOnnx = deployment.format.python === "auto" && onnxPassed;

  const bundle = await buildBundle({ ...base, backend: webOnnx ? "onnx" : "tfjs", webgpu: deployment.format.webgpu }, tf);
  const checked = webOnnx ? await buildBundle(base, tf) : bundle;
  const onnxBundle = onnxPassed ? (webOnnx ? bundle : await buildBundle({ ...base, backend: "onnx" }, tf)) : null;
  const used = [webOnnx ? "the web app" : "", pythonOnnx ? "the Python apps" : ""].filter(Boolean);
  const extra: CheckResult[] = onnx.status === "passed" && used.length > 0 ? [checkResult("onnx", "ONNX Runtime gives TensorFlow.js's numbers", "passed", `${onnx.verdict.message} ${used.join(" and ").replace(/^./, (c) => c.toUpperCase())} run${used.length > 1 ? "" : "s"} on it.`)] : [];

  input.onProgress?.("Checking it…");
  const usingRaw = resolved.signature.input.kind === "tabular" && !!resolved.signature.input.prep;
  let heldOut: HeldOutInput | string | undefined;
  if (input.heldOut !== "skip") {
    input.onProgress?.("Scoring it on rows it was not trained on…");
    const gathered = await gatherHeldOut({ projectId, modelAssetId, artifact, signature: resolved.signature, rawVersionId: usingRaw ? foundPrep?.rawVersionId : undefined, changedTargets: usingRaw && lowered?.ok ? lowered.changedTargets : undefined, engine: input.engine }).catch((error) => ({ ok: false as const, reason: `The held-out rows could not be read: ${error instanceof Error ? error.message : String(error)}`, quiet: false }));
    heldOut = gathered.ok ? gathered.input : gathered.quiet ? undefined : gathered.reason;
  }
  const report = await runChecks({ bundle: checked, tf, findings: resolved.findings, prep: usingRaw ? foundPrep?.source : undefined, heldOut, recorded: usingRaw ? null : recordedAnswersOf(projectId, modelAssetId, deployment.format.weights), extra });
  if (!report.ok) return { ok: false, reason: `The checks did not pass: ${report.summary}`, report };
  return {
    ok: true,
    bundle,
    report,
    variants: { python: pythonOnnx ? onnxBundle : null, onnxFile: onnxBundle?.files.find((f) => f.path === "model/model.onnx") ?? null },
    app,
    facts: gatherCardFacts(projectId, modelAssetId),
    resolved,
    onnx,
    notes,
  };
}
