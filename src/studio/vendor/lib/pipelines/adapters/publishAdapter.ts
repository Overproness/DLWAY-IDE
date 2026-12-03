// Publishes a deployment's newest build to the place it is already published to, after a quality gate approves: the last step of a scheduled retrain that keeps a live page, Space or
// repository up to date with no one there. It is the Deployment section's Publish, run by a pipeline:
//
//  - It builds from what the person set on the deployment (the page, the corrections, how the model runs, how its weights are stored) with the model it is given, or with the deployment's
//    own when none is connected, and runs the same checks (lib/deploy/publishDeployment.ts). A failing check publishes nothing and says why; the page that is live stays as it is.
//  - A quality gate in front of it must approve this very model. A rejection ends the run as "gated", as for Build Package.
//  - It changes something OUTSIDE this project (a Hugging Face Space or repository, a GitHub repository, a folder), so like the database write it is never retried automatically and
//    never reused from a cache: running it again publishes again.
//  - Hugging Face is reached with the connection kept in this browser. A token the person pasted does not run out, so a scheduled run can use it; a sign-in lasts a few hours, and when it
//    has run out the step asks for one click to sign in again if somebody started the run by hand (publishApprovals), and otherwise stops and says what to do. GitHub uses the token
//    saved in Settings.
//  - Only when it has published does the deployment follow the new model (so the screen's "newer model" banner clears), and what went where is recorded as a release.
//
// What it passes on is a reference to the deployment, with the address it is live at.

import { getAsset } from "@/lib/project-store";
import { loadModelArtifact } from "@/lib/ml/modelArtifactStore";
import { classicalDeploymentRefusal, isClassicalModelAsset } from "@/lib/ml/classical/register";
import type { EngineHandle } from "@/lib/dataHub/engine/types";
import type { ReadRuntimeFile } from "@/lib/deploy/bundle/runtimeFiles";
import { DESTINATION_WORDS, hfConnectionUsable, needsHuggingFace, publishDeployment } from "@/lib/deploy/publishDeployment";
import type { Destination } from "@/lib/deploy/publish/run";
import { getDeployment, repointModel, trimReleases } from "@/lib/deploy/records";
import { getSignInHandler } from "../runtime/publishApprovals";
import { publishAdapterConfigSchema } from "../schemas";
import type { ArtifactReference, ExecuteContext, ExecuteResult, OperationAdapter, ValidateResult } from "../types";
import { isRunAttended } from "./writeDatabaseAdapter";

export interface PublishAdapterConfig {
  projectId: string;
  /** The deployment to publish: the page, the settings and where it is live are kept on it. */
  deploymentId: string;
  destination: Destination;
  /** For a Python Space: which app. */
  app?: "gradio" | "streamlit" | "api";
  /** The Space's or repository's name. Absent: the one it is already published as, else one made from the page's title. */
  name?: string;
  /** After sending it, ask the place whether it is up; when it says it is not, put the earlier release back (the default) or leave it. */
  verify?: { waitSeconds?: number; onUnhealthy?: "keep" | "rollBack" };
}

/** How long a Space or a Pages site is given to build before the step says it had not finished. */
export const DEFAULT_VERIFY_WAIT_SECONDS = 180;

export { DESTINATION_WORDS };

export const publishAdapter: OperationAdapter<PublishAdapterConfig> = {
  operationId: "deploy.publish",
  operationVersion: 1,
  owningModule: "deployment",
  inputPorts: [
    { name: "model", kind: "ModelArtifact", required: false },
    { name: "decision", kind: "Decision", required: false },
  ],
  outputPorts: [{ name: "package", kind: "DeploymentPackage", required: true }],
  requiredCapabilities: ["manualExecution"],
  sideEffects: "external-write",
  usesEngine: false,
  capabilities: {
    cancellation: false,
    resume: false,
    batching: false,
    retries: false,
    samplePreview: false,
    deterministicCaching: false,
    fitApplyModes: false,
  },

  async validate(config: PublishAdapterConfig): Promise<ValidateResult> {
    const parsed = publishAdapterConfigSchema.safeParse(config);
    if (!parsed.success) return { ok: false, issues: parsed.error.issues.map((issue) => ({ severity: "error" as const, message: issue.message })) };
    const issues: ValidateResult["issues"] = [];
    const deployment = getDeployment(config.projectId, config.deploymentId);
    if (!deployment) issues.push({ severity: "error", message: "That deployment is no longer in the project. Choose another." });
    else if (deployment.hub || deployment.onnx) issues.push({ severity: "error", message: "This step publishes a model you trained. A model from Hugging Face or a file you brought in is published from the Deployment section." });
    return { ok: issues.length === 0, issues };
  },

  async execute(ctx: ExecuteContext<PublishAdapterConfig>): Promise<ExecuteResult> {
    const { config } = ctx;
    const fail = (reason: string): ExecuteResult => ({ ok: false, outputs: {}, diagnostics: [], reason });

    // ── The deployment ───────────────────────────────────────────────────────
    const deployment = getDeployment(config.projectId, config.deploymentId);
    if (!deployment) return fail("That deployment is no longer in the project.");
    if (deployment.hub || deployment.onnx) return fail("This step publishes a model you trained. A model from Hugging Face or a file you brought in is published from the Deployment section.");

    // ── The model: the one connected, or the deployment's own ────────────────
    const modelRef = ctx.inputs.model;
    const modelAsset = modelRef?.assetId ? getAsset(modelRef.assetId, config.projectId) : deployment.modelAssetId ? getAsset(deployment.modelAssetId, config.projectId) : null;
    if (modelRef && !modelAsset) return fail('The "model" input isn\'t connected to a step that produced a model.');
    if (!modelAsset) return fail("The deployment's model is no longer in this project, and no model is connected.");
    if (isClassicalModelAsset(modelAsset)) return fail(classicalDeploymentRefusal(modelAsset.name, modelAsset.metadata?.algorithm));
    const hash = modelAsset.metadata?.hash as string | undefined;
    if (!hash) return fail(`Model "${modelAsset.name}" has no stored copy in this browser, so it can't be published. Import or retrain it first.`);
    const artifact = await loadModelArtifact(config.projectId, hash);
    if (!artifact) return fail(`The stored copy of model "${modelAsset.name}" is missing or damaged. Train it again.`);

    // ── The gate ─────────────────────────────────────────────────────────────
    if (ctx.inputs.decision) {
      const decision = ctx.inputs.decision.assetId ? getAsset(ctx.inputs.decision.assetId, config.projectId) : null;
      if (!decision || decision.type !== "gateDecision") return fail('The "decision" input isn\'t connected to a quality gate.');
      if (decision.metadata?.approved !== true) return fail(`The quality gate rejected this model. Nothing was published. ${String(decision.metadata?.summary ?? "")}`.trim());
      const judged = decision.metadata?.modelAssetId as string | undefined;
      if (judged && judged !== modelAsset.id) return fail("The quality gate's approval is for a different model than the one being published.");
    }

    // ── Hugging Face: a connection that can publish, asked for if somebody is there ──
    const attended = await isRunAttended(ctx.runId);
    if (needsHuggingFace(config.destination)) {
      const usable = await hfConnectionUsable();
      if (!usable.ok) {
        const handler = attended ? getSignInHandler() : null;
        const answer = handler ? await handler({ service: "huggingface", reason: usable.reason, what: deployment.name }, ctx.cancellationSignal) : null;
        const again = answer?.signedIn ? await hfConnectionUsable() : usable;
        if (!again.ok) {
          return fail(
            `${usable.reason} Nothing was published, and the page that is live is unchanged. ${
              attended ? "Sign in again, or paste a token in Deployment → Publish (a token does not run out), and run the step again." : "A run nobody started by hand cannot sign in. Paste a token in Deployment → Publish (a token does not run out), or sign in there and run the step again."
            }`,
          );
        }
      }
    }

    // ── Build, check and send ────────────────────────────────────────────────
    ctx.onProgress?.(null, "Building it…");
    const published = await publishDeployment({
      projectId: config.projectId,
      deployment,
      modelAssetId: modelAsset.id,
      artifact,
      modelHash: hash,
      destination: config.destination,
      app: config.app,
      name: config.name,
      readRuntime: ctx.runtimeServices?.deployRuntimeReader as ReadRuntimeFile | undefined,
      engine: ctx.runtimeServices?.engine as EngineHandle | undefined,
      onProgress: (message) => ctx.onProgress?.(null, message),
      verify: config.verify
        ? {
            waitMs: (config.verify.waitSeconds ?? DEFAULT_VERIFY_WAIT_SECONDS) * 1000,
            onUnhealthy: config.verify.onUnhealthy ?? "rollBack",
            signal: ctx.cancellationSignal,
            fetchImpl: ctx.runtimeServices?.healthFetch as typeof fetch | undefined,
            sleep: ctx.runtimeServices?.healthSleep as ((ms: number) => Promise<void>) | undefined,
            intervalMs: ctx.runtimeServices?.healthIntervalMs as number | undefined,
          }
        : undefined,
    });
    if (!published.ok) {
      // A place that said it is not working is a failure of this step, with the reason the place gave and what was done about it: a run that goes on as if it had published would feed a broken page to whatever follows.
      return { ok: false, outputs: {}, diagnostics: published.health ? [`${published.rolledBack ? "Rolled back. " : ""}${published.health.detail}`] : [], reason: published.reason };
    }

    // The deployment follows the model it was just published with.
    if (modelAsset.id !== deployment.modelAssetId) repointModel(config.projectId, deployment.asset.id, { modelAssetId: modelAsset.id, modelName: modelAsset.name });
    await trimReleases(config.projectId, deployment.asset.id, getDeployment(config.projectId, deployment.asset.id)?.trim).catch(() => []);

    const output: ArtifactReference = {
      kind: "DeploymentPackage",
      projectId: config.projectId,
      assetId: deployment.asset.id,
      contentHash: published.bundleHash,
      producedByOperationId: "deploy.publish",
      completeness: "full",
      label: published.url,
    };
    return {
      ok: true,
      outputs: { package: output },
      diagnostics: [`Published "${deployment.name}" to ${DESTINATION_WORDS[config.destination]}: ${published.url}.`, ...(published.health?.state === "healthy" ? [`Checked: ${published.health.detail}`] : []), ...published.notes],
      ...(published.notes.length > 0 ? { warnings: published.notes } : {}),
      note: `${attended ? "" : "Unattended. "}Live at ${published.url}`,
    };
  },
};
