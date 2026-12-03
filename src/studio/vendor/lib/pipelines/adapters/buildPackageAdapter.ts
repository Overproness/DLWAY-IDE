// Builds a deployment package from a trained model: a standalone browser page that runs it, and/or the
// model file itself, plus a manifest with every file's hash. The model is first checked with one
// input in a TF.js worker (unless the check is turned off), and when a quality-gate decision is
// connected it must be an approval for this very model. The result is a `deploymentConfig` asset the
// Deployment view lists — a ready-to-use file set, not a running endpoint.
//
// The page is built by the deployment module (lib/deploy/): the model's signature, the runtime that
// ships, and the sample inputs the page must answer as the Studio did, folded into one HTML file.

import { putBlob } from "@/lib/dataHub/storage/opfs";
import { getAsset, getProjectAssets } from "@/lib/project-store";
import { upsertStepAsset } from "../assets/commitProvenance";
import { loadModelArtifact } from "@/lib/ml/modelArtifactStore";
import { classicalDeploymentRefusal, isClassicalModelAsset } from "@/lib/ml/classical/register";
import { safeFileName } from "@/lib/deploy/targets/html";
import { buildSingleFilePage, PageNotBuildable, type SingleFilePage } from "@/lib/deploy/targets/page";
import type { ReadRuntimeFile } from "@/lib/deploy/bundle/runtimeFiles";
import { judgeSmokeHeads, judgeSmokeOutput, smokeInput, type SmokeCheckResult } from "@/lib/ml/packageSmokeCheck";
import { PACKAGE_NOTE, type PackageFileEntry, type PackageManifest, type PackageTarget } from "@/lib/ml/deploymentPackages";
import type { TfjsWorkerLike } from "@/lib/runtime/tfjsClient";
import { modelReadsImages } from "@/lib/ml/modelHeads";
import { predictBlankImage, predictRows } from "../ml/predictRows";
import { isTransientTfjsFailure, TfjsRunCancelled } from "../ml/tfjsRun";
import { buildPackageAdapterConfigSchema } from "../schemas";
import type { ArtifactReference, ExecuteContext, ExecuteResult, OperationAdapter, ValidateResult } from "../types";
import { operationLabel } from "@/lib/pipelines/operations/operationInfo";

export interface BuildPackageAdapterConfig {
  projectId: string;
  targets: PackageTarget[];
  packageName?: string;
  smokeCheck: boolean;
}

export const buildPackageAdapter: OperationAdapter<BuildPackageAdapterConfig> = {
  operationId: "deploy.buildPackage",
  operationVersion: 1,
  owningModule: "deployment",
  inputPorts: [
    { name: "model", kind: "ModelArtifact", required: true },
    { name: "decision", kind: "Decision", required: false },
  ],
  outputPorts: [{ name: "package", kind: "DeploymentPackage", required: true }],
  requiredCapabilities: ["manualExecution"],
  sideEffects: "writes-artifact",
  usesEngine: false,
  capabilities: {
    cancellation: true,
    resume: false,
    batching: false,
    retries: true,
    samplePreview: false,
    deterministicCaching: false,
    fitApplyModes: false,
  },

  async validate(config: BuildPackageAdapterConfig): Promise<ValidateResult> {
    const parsed = buildPackageAdapterConfigSchema.safeParse(config);
    if (!parsed.success) {
      return { ok: false, issues: parsed.error.issues.map((issue) => ({ severity: "error" as const, message: issue.message })) };
    }
    return { ok: true, issues: [] };
  },

  async execute(ctx: ExecuteContext<BuildPackageAdapterConfig>): Promise<ExecuteResult> {
    const { config } = ctx;
    const fail = (reason: string, transient = false): ExecuteResult => ({ ok: false, outputs: {}, diagnostics: [], reason, ...(transient ? { transient: true } : {}) });

    // ── The model ────────────────────────────────────────────────────────────
    const modelRef = ctx.inputs.model;
    const modelAsset = modelRef?.assetId ? getAsset(modelRef.assetId, config.projectId) : null;
    if (!modelAsset) return fail('The "model" input isn\'t connected to a step that produced a model.');
    if (isClassicalModelAsset(modelAsset)) return fail(classicalDeploymentRefusal(modelAsset.name, modelAsset.metadata?.algorithm));
    const hash = modelAsset.metadata?.hash as string | undefined;
    if (!hash) return fail(`Model "${modelAsset.name}" has no stored copy in this browser, so it can't be packaged, import or retrain it first.`);
    const artifact = await loadModelArtifact(config.projectId, hash);
    if (!artifact) return fail(`The stored copy of model "${modelAsset.name}" is missing or damaged, train it again.`);

    // ── The gate ─────────────────────────────────────────────────────────────
    let gateSummary: string | undefined;
    let decisionAssetId: string | undefined;
    if (ctx.inputs.decision) {
      const decision = ctx.inputs.decision.assetId ? getAsset(ctx.inputs.decision.assetId, config.projectId) : null;
      if (!decision || decision.type !== "gateDecision") return fail('The "decision" input isn\'t connected to a quality gate.');
      if (decision.metadata?.approved !== true) return fail(`The quality gate rejected this model. Nothing was packaged. ${String(decision.metadata?.summary ?? "")}`.trim());
      const judged = decision.metadata?.modelAssetId as string | undefined;
      if (judged && judged !== modelAsset.id) return fail("The quality gate's approval is for a different model than the one being packaged.");
      decisionAssetId = decision.id;
      gateSummary = typeof decision.metadata?.summary === "string" ? decision.metadata.summary : undefined;
    }

    // ── The smoke check ──────────────────────────────────────────────────────
    const heads = artifact.heads ?? [];
    let smoke: SmokeCheckResult = { status: "skipped", message: "The smoke check was turned off for this package." };
    if (config.smokeCheck) {
      // A model that reads pictures is checked with a blank one of its size; text and audio can't be made up, so they aren't checked.
      const images = modelReadsImages(artifact) && artifact.inputShape.length === 3;
      const input = images ? [] : smokeInput(artifact);
      if (!input) {
        return fail(`Model "${modelAsset.name}" takes ${artifact.modality.input} input, which a pipeline can't smoke-check. Turn the smoke check off to package it without one.`);
      }
      ctx.onProgress?.(null, images ? "Checking the model with a blank image…" : "Checking the model with one input…");
      try {
        const check = (headIndex: number) =>
          (images ? predictBlankImage : predictRows)({
            artifact,
            features: [input],
            headIndex,
            signal: ctx.cancellationSignal,
            workerFactory: ctx.runtimeServices?.tfjsWorkerFactory as (() => TfjsWorkerLike) | undefined,
            label: operationLabel("deploy.buildPackage"),
            onWaiting: (message) => ctx.onProgress?.(null, message),
            onOutput: (text, level) => ctx.onLog?.(level === "error" ? "error" : level === "warn" ? "warn" : "info", text),
          });
        if (heads.length > 1) {
          // Every output of a model with several is checked, one after the other.
          const answers: number[][] = [];
          for (let i = 0; i < heads.length; i++) answers.push((await check(i))[0] ?? []);
          smoke = judgeSmokeHeads(heads, answers);
        } else {
          smoke = judgeSmokeOutput(artifact, (await check(0))[0] ?? []);
        }
      } catch (err) {
        if (err instanceof TfjsRunCancelled) return fail("Cancelled.");
        return fail(`The smoke check couldn't run the model: ${err instanceof Error ? err.message : String(err)}`, isTransientTfjsFailure(err));
      }
      if (smoke.status === "failed") return fail(`Smoke check failed: ${smoke.message} No package was built.`);
      // The encoder is downloaded and run by whatever opens the package; a pipeline checks the small model on its own.
      if (artifact.encoder) smoke = { ...smoke, message: `${smoke.message} Only the head was checked, with an all-zero vector: the encoder ${artifact.encoder.modelId} is not run in a pipeline.` };
    }

    // ── The page ─────────────────────────────────────────────────────────────
    const name = config.packageName?.trim() || artifact.modelName || modelAsset.name;
    const stem = safeFileName(name);
    let page: SingleFilePage | null = null;
    if (config.targets.includes("browserDemo")) {
      if (ctx.cancellationSignal?.aborted) return fail("Cancelled.");
      ctx.onProgress?.(null, "Building the page…");
      try {
        page = await buildSingleFilePage({
          artifact,
          metadata: modelAsset.metadata,
          name,
          readRuntime: ctx.runtimeServices?.deployRuntimeReader as ReadRuntimeFile | undefined,
        });
      } catch (err) {
        const why = err instanceof PageNotBuildable ? err.message : `${err instanceof Error ? err.message : String(err)}`;
        return fail(`The page for "${modelAsset.name}" could not be built: ${why} Turn off the browser demo to package the model file alone.`);
      }
    }

    // ── The files ────────────────────────────────────────────────────────────
    ctx.onProgress?.(null, "Writing the package files…");
    const files: PackageFileEntry[] = [];
    const store = async (fileName: string, role: PackageFileEntry["role"], text: string, contentType: string) => {
      const stored = await putBlob(config.projectId, new Blob([text], { type: contentType }));
      files.push({ name: fileName, role, hash: stored.hash, size: stored.size, contentType });
    };
    if (page) await store(`${stem}-playground.html`, "browserDemo", page.html, "text/html");
    if (config.targets.includes("modelFile")) await store(`${stem}.dlway-model.json`, "modelFile", JSON.stringify(artifact), "application/json");

    const manifest: PackageManifest = {
      formatVersion: 1,
      kind: "dlway-deployment-package",
      name,
      readiness: "ready-to-use",
      note: PACKAGE_NOTE,
      model: { name: artifact.modelName, hash, modality: artifact.modality, featureNames: artifact.featureNames, classNames: artifact.classNames, ...(heads.length > 1 ? { heads } : {}) },
      files: files.map((f) => ({ name: f.name, hash: f.hash, size: f.size, contentType: f.contentType })),
      gate: gateSummary !== undefined ? { approved: true, summary: gateSummary } : undefined,
      smokeCheck: smoke,
      ...(page ? { page: { kind: "dlway-web-app" as const, bundleHash: page.bundle.hash, runtimeVersion: page.bundle.manifest.runtime.version, sampleInputs: page.bundle.testCount } } : {}),
    };
    await store("manifest.json", "manifest", JSON.stringify(manifest, null, 2), "application/json");
    const packageHash = files[files.length - 1].hash;

    // ── The asset (an identical rebuild reuses the earlier one) ──────────────
    const existing = getProjectAssets(config.projectId).find((a) => a.type === "deploymentConfig" && a.metadata?.source === "pipeline" && a.metadata?.packageHash === packageHash);
    const asset =
      existing ??
      upsertStepAsset(
        {
          type: "deploymentConfig",
          name: `${name}, package`,
          status: "ready",
          module: "deployment",
          inputs: [modelAsset.id, decisionAssetId].filter((id): id is string => !!id),
          metadata: {
            source: "pipeline",
            pipelineRunId: ctx.runId,
            nodeId: ctx.nodeId,
            packageHash,
            packageName: name,
            targets: config.targets,
            files,
            modelAssetId: modelAsset.id,
            modelName: modelAsset.name,
            decisionAssetId,
            gateSummary,
            smokeCheck: smoke,
            readiness: "ready-to-use",
            generatedAt: Date.now(),
          },
        },
        config.projectId,
        { runId: ctx.runId, nodeId: ctx.nodeId, attemptId: ctx.attemptId },
      );
    if (!asset) return fail("The package could not be registered in the project.");

    const output: ArtifactReference = {
      kind: "DeploymentPackage",
      projectId: config.projectId,
      assetId: asset.id,
      contentHash: packageHash,
      producedByOperationId: "deploy.buildPackage",
      completeness: "full",
      label: `${files.length - 1} file${files.length - 1 === 1 ? "" : "s"} · smoke check ${smoke.status}`,
    };
    return {
      ok: true,
      outputs: { package: output },
      diagnostics: [`${existing ? "An identical package already existed, reusing it. " : ""}Package "${name}" is ready: ${files.map((f) => f.name).join(", ")}.`],
    };
  },
};
