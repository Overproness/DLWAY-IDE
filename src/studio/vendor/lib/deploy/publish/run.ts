// What pressing Publish does, for each destination: take the connection the person made, send the release there, and record where it went. The
// destinations themselves are one file each (huggingface.ts, github.ts, projectFolder.ts); this joins them to the deployment's records, so a published
// release is a release in the list, is kept when older ones are let go, and can be sent again (a rollback).

import { bumpCounter, getGitHubCredentials, logActivity } from "@/lib/account-store";
import { getHfConnection, setHfAccount, type HfConnection } from "@/lib/huggingface/token";
import type { AppSpec } from "../app/spec";
import type { PythonRuntimeFiles } from "../bundle/runtimeFiles";
import type { CardFacts } from "../card";
import { buildTarget, type TargetVariants } from "../targets";
import { PYTHON_PINS, pythonSupport, type PythonTargetId } from "../targets/python";
import { isHubBundle, type AnyBundle } from "../hub/bundle";
import type { BundleFile } from "../bundle/files";
import type { CheckReport } from "../checks/run";
import { clearPublication, getDeployment, markPublished, readReleaseFiles, saveRelease, trimReleases, type Deployment, type Publication, type ReleaseRecord } from "../records";
import { GitHubPublishError, inspectGitHubToken, publishGitHubPages, repoSlug, unpublishGitHubPages } from "./github";
import { deleteModelRepo, deleteStaticSpace, HfPublishError, inspectHfToken, modelRepoSettingsUrl, publishModelRepo, publishPythonSpace, publishStaticSpace, spaceSlug, type SpaceKind } from "./huggingface";
import { writeBundleToProjectFolder } from "./projectFolder";

export type Destination = Publication["destination"];

/** What a publish needs to know about the deployment it is for. */
export interface PublishContext {
  projectId: string;
  deploymentId: string;
  /** The model's stored copy, for the release record. */
  modelHash: string | null;
  app: AppSpec;
  /** What the model card says about the training, for a model repository's README. */
  facts?: CardFacts;
  /** The Python runtime, for the Python targets. */
  python?: PythonRuntimeFiles;
  /** The other forms of the build that its targets are made from: the ONNX bundle the Python apps run, the ONNX file a model repository carries. */
  variants?: TargetVariants;
}

/** The release to send: a build just made, or one kept from before (a rollback). */
export type Sendable = { kind: "build"; bundle: AnyBundle; report: CheckReport } | { kind: "release"; release: ReleaseRecord };

export interface PublishOptions {
  /** Which Python target a Space or repository is made of. */
  target?: PythonTargetId;
  /** The Space's or repository's name. Defaults from the page's title. */
  name?: string;
  onProgress?: (message: string) => void;
}

async function filesOf(context: PublishContext, what: Sendable): Promise<BundleFile[]> {
  if (what.kind === "build") return what.bundle.files;
  const files = await readReleaseFiles(context.projectId, what.release);
  if (!files) throw new Error("A file of that release is missing from this browser's storage, so it cannot be sent again. Build it again.");
  return files;
}

/** Records the release at the destination (making it if it is a new build) and makes it the one that is live there. */
async function recordSent(context: PublishContext, what: Sendable, destination: Destination, publication: Omit<Publication, "releaseId" | "publishedAt" | "destination">): Promise<Publication> {
  let releaseId: string;
  if (what.kind === "build") {
    const release = await saveRelease(context.projectId, context.deploymentId, what.bundle, what.report, { modelHash: context.modelHash, destination, url: publication.url });
    if (!release) throw new Error("The deployment is no longer in the project.");
    releaseId = release.id;
  } else {
    releaseId = what.release.id;
  }
  markPublished(context.projectId, context.deploymentId, releaseId, { ...publication, destination });
  await trimReleases(context.projectId, context.deploymentId, getDeployment(context.projectId, context.deploymentId)?.trim);
  const live = getDeployment(context.projectId, context.deploymentId)?.publications[destination];
  if (!live) throw new Error("The deployment is no longer in the project.");
  return live;
}

const countedAsDeployed = (what: Sendable, previous: Publication | undefined) => !(what.kind === "release" && previous);

// ── Hugging Face ─────────────────────────────────────────────────────────────

/** The connection to publish with, and the account it is for; says what to do when there is none. */
async function usableHfConnection(): Promise<{ connection: HfConnection; account: string }> {
  const connection = await getHfConnection();
  if (!connection) throw new HfPublishError("token-rejected", "Hugging Face is not connected.", "Sign in with Hugging Face, or paste a token.");
  if (connection.via === "signin" && connection.expiresAt !== undefined && connection.expiresAt <= Date.now()) {
    throw new HfPublishError("token-rejected", "Your Hugging Face sign-in has expired.", "Sign in again.");
  }
  let account = connection.account?.name;
  if (!account) {
    // A pasted token has not said whose it is until it has been asked.
    const inspected = await inspectHfToken(connection.token, connection.via);
    account = inspected.account.name;
    await setHfAccount(inspected.account);
  }
  return { connection, account };
}

export async function publishToHuggingFace(context: PublishContext, what: Sendable, options: PublishOptions = {}): Promise<Publication> {
  const { connection, account } = await usableHfConnection();
  const deployment = getDeployment(context.projectId, context.deploymentId);
  const previous = deployment?.publications["huggingface-space"];
  const name = options.name ? spaceSlug(options.name) : previous?.target.split("/")[1] ?? spaceSlug(context.app.page.title);
  const update = previous?.target === `${account}/${name}`;
  const published = await publishStaticSpace({
    files: await filesOf(context, what),
    accessToken: connection.token,
    account,
    name,
    title: context.app.page.title,
    tagline: context.app.page.tagline,
    license: context.app.card.license,
    via: connection.via,
    update,
    onProgress: options.onProgress,
  });
  const publication = await recordSent(context, what, "huggingface-space", { url: published.siteUrl, target: `${account}/${name}`, connection: connection.via, account });
  if (countedAsDeployed(what, previous)) {
    bumpCounter("modelsDeployed");
    logActivity(`Published "${context.app.page.title}" to a Hugging Face Space`);
  }
  return publication;
}

/** Takes the Space down. A sign-in may not be allowed to; the error then carries the link to do it by hand, and the record stays until it is done. */
export async function unpublishFromHuggingFace(context: PublishContext): Promise<void> {
  const publication = getDeployment(context.projectId, context.deploymentId)?.publications["huggingface-space"];
  if (!publication) return;
  const [account, name] = publication.target.split("/");
  const connection = await getHfConnection();
  if (!connection) throw new HfPublishError("token-rejected", "Hugging Face is not connected.", "Sign in or paste a token to take the Space down from here, or do it on its settings page.", `https://huggingface.co/spaces/${publication.target}/settings`);
  await deleteStaticSpace({ account, name, accessToken: connection.token, via: connection.via });
  clearPublication(context.projectId, context.deploymentId, "huggingface-space");
  logActivity(`Took down the Hugging Face Space ${publication.target}`);
}

/** Makes (or updates) a model repository with the model's files and card: the model, not an app. It is made from a fresh build; Hugging Face keeps the earlier versions in the repository's history. */
export async function publishToHuggingFaceModel(context: PublishContext, what: Sendable, options: PublishOptions = {}): Promise<Publication> {
  if (what.kind !== "build") throw new HfPublishError("failed", "A model repository is made from a new build, not from an earlier release.", "Hugging Face keeps the repository's earlier versions in its history, where they can be restored.");
  if (isHubBundle(what.bundle)) throw new HfPublishError("failed", "This model is already on the Hugging Face Hub, so there is nothing to put in a repository.", `It lives at https://huggingface.co/${what.bundle.manifest.hub.modelId}.`);
  const { connection, account } = await usableHfConnection();
  const deployment = getDeployment(context.projectId, context.deploymentId);
  const previous = deployment?.publications["huggingface-model"];
  const name = options.name ? spaceSlug(options.name) : previous?.target.split("/")[1] ?? spaceSlug(context.app.page.title);
  const update = previous?.target === `${account}/${name}`;
  const published = await publishModelRepo({
    files: buildTarget("modelFiles", what.bundle, context.facts ?? {}, undefined, context.variants).files,
    accessToken: connection.token,
    account,
    name,
    license: context.app.card.license,
    via: connection.via,
    update,
    onProgress: options.onProgress,
  });
  const publication = await recordSent(context, what, "huggingface-model", { url: published.pageUrl, target: `${account}/${name}`, connection: connection.via, account });
  if (countedAsDeployed(what, previous)) {
    bumpCounter("modelsDeployed");
    logActivity(`Published "${context.app.page.title}" to a Hugging Face model repository`);
  }
  return publication;
}

/** Deletes the model repository. A sign-in may not be allowed to; the error then carries the link to do it by hand, and the record stays until it is done. */
export async function unpublishFromHuggingFaceModel(context: PublishContext): Promise<void> {
  const publication = getDeployment(context.projectId, context.deploymentId)?.publications["huggingface-model"];
  if (!publication) return;
  const [account, name] = publication.target.split("/");
  const connection = await getHfConnection();
  if (!connection) throw new HfPublishError("token-rejected", "Hugging Face is not connected.", "Sign in or paste a token to delete the repository from here, or do it on its settings page.", modelRepoSettingsUrl(account, name));
  await deleteModelRepo({ account, name, accessToken: connection.token, via: connection.via });
  clearPublication(context.projectId, context.deploymentId, "huggingface-model");
  logActivity(`Deleted the Hugging Face model repository ${publication.target}`);
}

// ── A Python app on Hugging Face ─────────────────────────────────────────────

/** What kind of Space each Python target is: Gradio runs as Gradio; Streamlit and the API run as Docker, on the port their Dockerfile serves. */
export const SPACE_KIND: Record<"gradio" | "streamlit" | "api", Exclude<SpaceKind, { sdk: "static" }>> = {
  gradio: { sdk: "gradio", version: PYTHON_PINS.gradio, appFile: "app.py", pythonVersion: PYTHON_PINS.python },
  streamlit: { sdk: "docker", port: 7860 },
  api: { sdk: "docker", port: 8000 },
};

/** What runs the model in the Python app a build makes: ONNX Runtime when the app is made from the ONNX bundle. */
function runsOnOf(context: PublishContext, what: Sendable): "onnx" | "keras" {
  if (what.kind !== "build" || isHubBundle(what.bundle)) return "keras";
  return (context.variants?.python ?? what.bundle).manifest.model.format === "onnx" ? "onnx" : "keras";
}

/** The files of a Python target of a fresh build, or why it cannot be made. */
function pythonFilesOf(context: PublishContext, what: Sendable, target: PythonTargetId) {
  if (what.kind !== "build") throw new HfPublishError("failed", "A Python app is made from a new build, not from an earlier release.", "Build it again, then publish.");
  if (isHubBundle(what.bundle)) throw new HfPublishError("failed", "A Python app of a Hugging Face model is a download for you to run; it cannot be published to a Space from here yet.", "Publish the page to a static Space instead, or download the Python app.");
  if (!context.python) throw new HfPublishError("failed", "The Python runtime has not loaded yet.", "Try again in a moment.");
  const support = pythonSupport(what.bundle.manifest.signature);
  if (!support.ok) throw new HfPublishError("failed", support.reason ?? "This model cannot run in Python.");
  return buildTarget(target, what.bundle, context.facts ?? {}, context.python, context.variants).files;
}

/** Makes (or updates) a Gradio or Docker Space that runs the model in Python. These Spaces need a paid Hugging Face plan, which the screen says before it is tried. */
export async function publishToHuggingFaceApp(context: PublishContext, what: Sendable, options: PublishOptions = {}): Promise<Publication> {
  const target = options.target;
  if (target !== "gradio" && target !== "streamlit" && target !== "api") throw new HfPublishError("failed", "Choose which app to publish: Gradio, Streamlit or the API.");
  const files = pythonFilesOf(context, what, target);
  const { connection, account } = await usableHfConnection();
  const previous = getDeployment(context.projectId, context.deploymentId)?.publications["huggingface-app"];
  const name = options.name ? spaceSlug(options.name) : previous?.target.split("/")[1] ?? spaceSlug(`${context.app.page.title}-${target}`);
  const update = previous?.target === `${account}/${name}` && previous.variant === target;
  const published = await publishPythonSpace({
    files,
    accessToken: connection.token,
    account,
    name,
    title: context.app.page.title,
    tagline: context.app.page.tagline,
    license: context.app.card.license,
    via: connection.via,
    update,
    kind: SPACE_KIND[target],
    onProgress: options.onProgress,
  });
  const publication = await recordSent(context, what, "huggingface-app", { url: published.siteUrl, target: `${account}/${name}`, connection: connection.via, account, variant: target, runsOn: runsOnOf(context, what) });
  if (countedAsDeployed(what, previous)) {
    bumpCounter("modelsDeployed");
    logActivity(`Published "${context.app.page.title}" to a Hugging Face Space running ${target}`);
  }
  return publication;
}

/** Deletes the Space. A sign-in may not be allowed to; the error then carries the link to do it by hand, and the record stays until it is done. */
export async function unpublishFromHuggingFaceApp(context: PublishContext): Promise<void> {
  const publication = getDeployment(context.projectId, context.deploymentId)?.publications["huggingface-app"];
  if (!publication) return;
  const [account, name] = publication.target.split("/");
  const connection = await getHfConnection();
  if (!connection) throw new HfPublishError("token-rejected", "Hugging Face is not connected.", "Sign in or paste a token to delete the Space from here, or do it on its settings page.", `https://huggingface.co/spaces/${publication.target}/settings`);
  await deleteStaticSpace({ account, name, accessToken: connection.token, via: connection.via });
  clearPublication(context.projectId, context.deploymentId, "huggingface-app");
  logActivity(`Took down the Hugging Face Space ${publication.target}`);
}

/** Pushes the Streamlit app to a repository in the person's GitHub account, for Streamlit Community Cloud to deploy from. Streamlit has no way to create an app from here: the person does that on its own page. */
export async function publishToGitHubRepo(context: PublishContext, what: Sendable, options: PublishOptions = {}): Promise<Publication> {
  const credentials = gitHubConnection();
  if (!credentials) throw new GitHubPublishError("token-rejected", "No GitHub token is saved.", "Add one in Settings → Source Control.");
  const files = pythonFilesOf(context, what, "streamlit");
  const { login } = await inspectGitHubToken(credentials.token);
  const previous = getDeployment(context.projectId, context.deploymentId)?.publications["github-repo"];
  const repo = options.name ? repoSlug(options.name) : previous?.target.split("/")[1] ?? repoSlug(`${context.app.page.title}-streamlit`);
  const update = previous?.target === `${login}/${repo}`;
  const published = await publishGitHubPages({
    token: credentials.token,
    owner: login,
    repo,
    files,
    message: update ? "Update the app from DLWAY" : "Add the app from DLWAY",
    description: context.app.page.tagline || `${context.app.page.title}, a Streamlit app made with DLWAY`,
    update,
    pages: false,
    onProgress: options.onProgress,
  });
  const publication = await recordSent(context, what, "github-repo", { url: published.repoUrl, target: `${login}/${repo}`, connection: "token", account: login, variant: "streamlit", runsOn: runsOnOf(context, what) });
  if (countedAsDeployed(what, previous)) logActivity(`Pushed the Streamlit app for "${context.app.page.title}" to GitHub`);
  return publication;
}

// ── GitHub Pages ─────────────────────────────────────────────────────────────

export function gitHubConnection(): { token: string; username: string } | null {
  const { token, username } = getGitHubCredentials();
  return token.trim() ? { token: token.trim(), username: username.trim() } : null;
}

export async function publishToGitHubPages(context: PublishContext, what: Sendable, options: PublishOptions = {}): Promise<Publication> {
  const credentials = gitHubConnection();
  if (!credentials) throw new GitHubPublishError("token-rejected", "No GitHub token is saved.", "Add one in Settings → Source Control.");
  const { login } = await inspectGitHubToken(credentials.token);
  const deployment = getDeployment(context.projectId, context.deploymentId);
  const previous = deployment?.publications["github-pages"];
  const repo = options.name ? repoSlug(options.name) : previous?.target.split("/")[1] ?? repoSlug(context.app.page.title);
  const update = previous?.target === `${login}/${repo}`;
  const published = await publishGitHubPages({
    token: credentials.token,
    owner: login,
    repo,
    files: await filesOf(context, what),
    message: update ? "Update the model from DLWAY" : "Add the model from DLWAY",
    description: context.app.page.tagline || `${context.app.page.title}, a model made with DLWAY`,
    update,
    onProgress: options.onProgress,
  });
  const publication = await recordSent(context, what, "github-pages", { url: published.siteUrl, target: `${login}/${repo}`, connection: "token", account: login });
  if (countedAsDeployed(what, previous)) {
    bumpCounter("modelsDeployed");
    logActivity(`Published "${context.app.page.title}" to GitHub Pages`);
  }
  return publication;
}

/** Switches Pages off. The repository stays. */
export async function unpublishFromGitHubPages(context: PublishContext): Promise<void> {
  const publication = getDeployment(context.projectId, context.deploymentId)?.publications["github-pages"];
  if (!publication) return;
  const credentials = gitHubConnection();
  if (!credentials) throw new GitHubPublishError("token-rejected", "No GitHub token is saved.", "Add one in Settings → Source Control, or switch Pages off in the repository's settings.", `https://github.com/${publication.target}/settings/pages`);
  const [owner, repo] = publication.target.split("/");
  await unpublishGitHubPages({ token: credentials.token, owner, repo });
  clearPublication(context.projectId, context.deploymentId, "github-pages");
  logActivity(`Switched GitHub Pages off for ${publication.target}`);
}

// ── The project folder ───────────────────────────────────────────────────────

export async function publishToProjectFolder(context: PublishContext, what: Sendable, options: PublishOptions = {}): Promise<Publication> {
  const deployment = getDeployment(context.projectId, context.deploymentId);
  const name = options.name ?? deployment?.name ?? context.app.page.title;
  options.onProgress?.("Writing the files…");
  const written = await writeBundleToProjectFolder(context.projectId, name, await filesOf(context, what));
  return recordSent(context, what, "project-folder", { url: written.path, target: written.path, connection: "token" });
}

export function publicationsOf(deployment: Deployment): Publication[] {
  return Object.values(deployment.publications);
}
