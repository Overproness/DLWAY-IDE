// A deployment built and sent to a place, in one call, with no screen: what the Publish section does when its button is pressed, for a pipeline step and for the Copilot to make. It builds
// from what is set on the deployment (buildDeployment.ts), runs every check, and only when they pass sends the build to the place, with the connection kept in this browser. Whatever
// goes wrong comes back as words and what to do about it, and leaves what is live as it was.

import type { EngineHandle } from "@/lib/dataHub/engine/types";
import type { ModelArtifactFile } from "@/lib/ml/modelArtifact";
import { getHfConnection, getHfToken } from "@/lib/huggingface/token";
import { loadPythonRuntime, type ReadRuntimeFile } from "./bundle/runtimeFiles";
import { buildDeployable } from "./buildDeployment";
import { GitHubPublishError } from "./publish/github";
import { HfPublishError } from "./publish/huggingface";
import { publishToGitHubPages, publishToGitHubRepo, publishToHuggingFace, publishToHuggingFaceApp, publishToHuggingFaceModel, publishToProjectFolder, type Destination, type PublishContext, type Sendable } from "./publish/run";
import { hasServiceToAsk, waitUntilHealthy, type Health } from "./publish/health";
import { getDeployment, type Deployment } from "./records";
import { pythonSupport } from "./targets/python";
import { track } from "@/lib/analytics/track";

export const PUBLISH_PLACES = ["huggingface-space", "huggingface-model", "huggingface-app", "github-pages", "github-repo", "project-folder"] as const satisfies readonly Destination[];

/** Words for each place, for what is said about it. */
export const DESTINATION_WORDS: Record<Destination, string> = {
  "huggingface-space": "a Hugging Face Space",
  "huggingface-model": "a Hugging Face model repository",
  "huggingface-app": "a Hugging Face Space running Python",
  "github-pages": "GitHub Pages",
  "github-repo": "a GitHub repository",
  "project-folder": "the project folder",
};

export const needsHuggingFace = (destination: Destination): boolean => destination.startsWith("huggingface");

/** Whether the Hugging Face connection kept in this browser can publish now. */
export async function hfConnectionUsable(): Promise<{ ok: boolean; reason: string }> {
  const connection = await getHfConnection();
  if (!connection) return { ok: false, reason: "Hugging Face is not connected." };
  if (connection.via === "signin" && connection.expiresAt !== undefined && connection.expiresAt <= Date.now()) return { ok: false, reason: "The Hugging Face sign-in has run out." };
  return { ok: true, reason: "" };
}

export interface PublishDeploymentInput {
  projectId: string;
  deployment: Deployment;
  /** The model to publish: the deployment's own, or the newer one that is to take its place. */
  modelAssetId: string;
  artifact: ModelArtifactFile;
  /** The stored copy's hash, for the release record. */
  modelHash: string | null;
  destination: Destination;
  /** For a Python Space: which app. */
  app?: "gradio" | "streamlit" | "api";
  name?: string;
  readRuntime?: ReadRuntimeFile;
  /** The query engine to read held-out rows with, where the caller has one (a pipeline step does). Default: the Data Hub's own. */
  engine?: EngineHandle;
  onProgress?: (message: string) => void;
  /** After sending it, ask the place whether it is actually up (a Space that builds, a Pages site that deploys), and if it says it is not, either leave it or put the earlier release back. */
  verify?: VerifyOptions;
}

export interface VerifyOptions {
  /** How long to keep asking while the place is still building. */
  waitMs: number;
  onUnhealthy: "keep" | "rollBack";
  signal?: AbortSignal;
  /** Test seams. */
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  intervalMs?: number;
}

export type PublishedDeployment =
  | { ok: true; url: string; /** Things worth telling the person, such as ONNX being asked for and not available. */ notes: string[]; bundleHash: string; runsOn?: "onnx" | "keras"; /** What the place said when asked whether it is up, when it was asked. */ health?: Health }
  | { ok: false; reason: string; /** The place said it was not up, and the release before it was put back. */ rolledBack?: boolean; health?: Health };

/** Builds a deployment and sends it. The connection must be usable already: asking a person to sign in is for whoever calls this. */
export async function publishDeployment(input: PublishDeploymentInput): Promise<PublishedDeployment> {
  const { projectId, deployment, destination } = input;
  const unchanged = "Nothing was published, and the page that is live is unchanged.";
  if (deployment.hub || deployment.onnx) return { ok: false, reason: "This publishes a model you trained. A model from Hugging Face or a file you brought in is published from the Deployment section." };
  if (destination === "huggingface-app" && !input.app) return { ok: false, reason: "Choose which app to publish: Gradio, Streamlit or the API." };
  if (needsHuggingFace(destination)) {
    const usable = await hfConnectionUsable();
    if (!usable.ok) return { ok: false, reason: `${usable.reason} ${unchanged} Sign in or paste a token in Deployment → Publish, then try again.` };
  }

  // Only a Python app and a model repository carry the ONNX file besides the page, so only they have a use for the export being checked.
  const forPython = destination === "huggingface-app" || destination === "github-repo" || destination === "huggingface-model";
  const built = await buildDeployable({ projectId, deployment, modelAssetId: input.modelAssetId, artifact: input.artifact, readRuntime: input.readRuntime, engine: input.engine, onProgress: input.onProgress, forPython });
  if (!built.ok) return { ok: false, reason: `${built.reason} ${unchanged}` };

  const python = destination === "huggingface-app" || destination === "github-repo";
  if (python) {
    const support = pythonSupport(built.bundle.manifest.signature);
    if (!support.ok) return { ok: false, reason: `${support.reason ?? "This model cannot run in Python."} Nothing was published.` };
  }
  const context: PublishContext = {
    projectId,
    deploymentId: deployment.asset.id,
    modelHash: input.modelHash,
    app: built.app,
    facts: built.facts,
    python: python ? await loadPythonRuntime(input.readRuntime) : undefined,
    variants: built.variants,
  };
  const what = { kind: "build" as const, bundle: built.bundle, report: built.report };
  const options = { name: input.name, onProgress: input.onProgress };
  const send = (sendable: Sendable) =>
    destination === "huggingface-space"
      ? publishToHuggingFace(context, sendable, options)
      : destination === "huggingface-model"
        ? publishToHuggingFaceModel(context, sendable, options)
        : destination === "huggingface-app"
          ? publishToHuggingFaceApp(context, sendable, { ...options, target: input.app })
          : destination === "github-pages"
            ? publishToGitHubPages(context, sendable, options)
            : destination === "github-repo"
              ? publishToGitHubRepo(context, sendable, options)
              : publishToProjectFolder(context, sendable, options);

  // What is live now, so it can be put back if the new one turns out not to work.
  const before = getDeployment(projectId, deployment.asset.id);
  const earlier = before?.publications[destination];
  const previousRelease = earlier ? before?.releases.find((release) => release.id === earlier.releaseId) : undefined;

  input.onProgress?.(`Publishing to ${DESTINATION_WORDS[destination]}…`);
  try {
    const publication = await send(what);
    let health: Health | undefined;
    if (input.verify && hasServiceToAsk(destination)) {
      input.onProgress?.(`Checking that it is up…`);
      health = await waitUntilHealthy(destination, { target: publication.target, url: publication.url }, {
        timeoutMs: input.verify.waitMs,
        intervalMs: input.verify.intervalMs,
        token: needsHuggingFace(destination) ? await getHfToken() : null,
        fetchImpl: input.verify.fetchImpl,
        sleep: input.verify.sleep,
        signal: input.verify.signal,
        onProgress: input.onProgress,
      });
      if (health.state === "unhealthy") {
        const published = `It was published to ${DESTINATION_WORDS[destination]}, but ${health.detail.charAt(0).toLowerCase()}${health.detail.slice(1)}`;
        if (input.verify.onUnhealthy === "rollBack" && previousRelease) {
          input.onProgress?.("Putting the earlier release back…");
          try {
            await send({ kind: "release", release: previousRelease });
            return { ok: false, rolledBack: true, health, reason: `${published} The release before it (made ${new Date(previousRelease.builtAt).toLocaleString()}) was put back, so what is live is what was there before.` };
          } catch (error) {
            return { ok: false, health, reason: `${published} Putting the earlier release back failed too: ${error instanceof Error ? error.message : String(error)} ${publication.url} is not working, so open Deployment and send an earlier release from its list.` };
          }
        }
        return {
          ok: false,
          health,
          reason: `${published} ${input.verify.onUnhealthy === "rollBack" ? "There was no earlier release to put back, so it is still there." : "This step is set to leave it in place."} Open Deployment to see its releases.`,
        };
      }
    }
    track("deployment_published", { target: destination });
    return { ok: true, url: publication.url, notes: [...built.notes, ...(health && health.state !== "healthy" ? [`Not confirmed up: ${health.detail}`] : [])], bundleHash: built.bundle.hash, runsOn: publication.runsOn, ...(health ? { health } : {}) };
  } catch (error) {
    const fix = error instanceof HfPublishError || error instanceof GitHubPublishError ? error.fix : undefined;
    return { ok: false, reason: `Publishing to ${DESTINATION_WORDS[destination]} failed: ${error instanceof Error ? error.message : String(error)}${fix ? ` ${fix}` : ""} The page that is live is unchanged.` };
  }
}
