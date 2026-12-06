// What a project remembers about deploying a model: one `deploymentConfig` asset per model (metadata.source === "deploy"), listing
// its releases. A release is one built bundle, kept in the content-addressed blob store file by file, so two releases that share a
// file (the same weights, the same runtime) store it once, and an identical rebuild is recognised by its hash.
//
// A bundle takes one reference on each of its files and gives back exactly those when it is dropped. The blob store's own
// collection frees a file only when nothing references it any more, so dropping a release never breaks another.
//
// Pipeline packages (metadata.source === "pipeline", lib/ml/deploymentPackages.ts) are a different kind of record and are not
// touched here.

import { getBlobByHash, putBlob, releaseBlob } from "@/lib/dataHub/storage/opfs";
import { getAsset, getProjectAssets, removeAsset, upsertAsset, type ProjectAsset } from "@/lib/project-store";
import type { BundleFile } from "./bundle/files";
import type { CheckReport } from "./checks/run";
import { readHubSource, type HubSource } from "./hub/source";
import type { OnnxFileInfo } from "./import/onnxReader";
import type { SignatureCorrections } from "./signature/types";
import type { TargetId } from "./targets";

/** What a release needs of a bundle to be kept: its files, its hash and the runtime it carries. A trained model's bundle and a Hugging Face model's bundle both have these. */
export interface ReleasableBundle {
  files: BundleFile[];
  hash: string;
  manifest: { runtime: { version: string } };
}

export interface ReleaseFileEntry {
  path: string;
  /** The blob store's hash of the file. */
  hash: string;
  size: number;
  contentType: string;
}

export interface ReleaseChecks {
  ok: boolean;
  summary: string;
}

/** Where a release has been sent. `build` is a bundle that has been built and not sent anywhere. */
export type ReleaseDestination = "build" | "download" | "huggingface-space" | "huggingface-model" | "huggingface-app" | "github-pages" | "github-repo" | "project-folder";

export interface ReleaseRecord {
  id: string;
  /** "sha256-<hex>" of the bundle's dlway.json, which names every file by hash. It names the bundle. */
  bundleHash: string;
  /** The runtime build the bundle carries. */
  runtimeVersion: string;
  /** Which stored copy of the model the bundle was made from (the model asset's blob hash). */
  modelHash: string | null;
  builtAt: number;
  /** When this release was last sent to its destination. A release that is rolled back to is sent again, so this, not `builtAt`, says which is current. */
  publishedAt?: number;
  destination: ReleaseDestination;
  /** The address of a published release. */
  url?: string;
  checks: ReleaseChecks;
  files: ReleaseFileEntry[];
  totalBytes: number;
}

/** Where a deployment is live: one place per destination, and which release is there. */
export interface Publication {
  destination: Exclude<ReleaseDestination, "build" | "download">;
  /** The release that is live. */
  releaseId: string;
  /** The address a visitor opens. */
  url: string;
  /** Where the files are kept on the host: "ana-ml/churn-net" for a Space or a repository, a folder for the project folder. */
  target: string;
  /** How the person was connected when they published: a sign-in, or a token of their own. A site published with one connection cannot always be updated with the other. */
  connection: "signin" | "token";
  /** The account the host knows them as. */
  account?: string;
  /** Which Python target a Space or repository holds ("gradio", "streamlit", "api"), where it is one. */
  variant?: string;
  /** What runs the model in a Python app that is live: ONNX Runtime (no TensorFlow) or Keras. Absent in records made before the choice existed, which are Keras. */
  runsOn?: "onnx" | "keras";
  publishedAt: number;
}

/** What a deployment of a Hugging Face model holds besides what every deployment does. Such a deployment has no model asset of its own: the model stays on the Hub. */
export interface HubDeployment {
  source: HubSource;
  /** The person's wording for the words only a Hub page has. */
  strings?: Record<string, string>;
}

/** How the weights of a model's TensorFlow.js files are stored: as they are trained (32-bit numbers), or cut to 16-bit floats or 8-bit integers. */
export type WeightPrecision = "float32" | "float16" | "uint8";

/** What runs the model, and how its weights are stored: set per deployment in the Targets section. */
export interface ModelFormat {
  /** What runs the model in the web app: TensorFlow.js, or ONNX Runtime once the export has been held to TensorFlow.js's numbers. */
  web: "tfjs" | "onnx";
  /** What runs it in the Python apps: ONNX Runtime wherever the model can be exported and the export passed the gate ("auto"), or Keras. */
  python: "auto" | "keras";
  weights: WeightPrecision;
  /** The web app runs the model on its library's WebGPU build where a visitor's browser has WebGPU, and as usual everywhere else (lib/deploy/runtime/gpu.ts). Off unless the person turns it on. */
  webgpu: boolean;
}

export const DEFAULT_FORMAT: ModelFormat = { web: "tfjs", python: "auto", weights: "float32", webgpu: false };

export function readFormat(raw: unknown): ModelFormat {
  const m = (raw && typeof raw === "object" ? raw : {}) as Partial<Record<keyof ModelFormat, unknown>>;
  return {
    web: m.web === "onnx" ? "onnx" : DEFAULT_FORMAT.web,
    python: m.python === "keras" ? "keras" : DEFAULT_FORMAT.python,
    weights: m.weights === "float16" || m.weights === "uint8" ? m.weights : DEFAULT_FORMAT.weights,
    webgpu: m.webgpu === true,
  };
}

/** What a deployment of an ONNX file made elsewhere holds: the file (kept in the project's blob store by its hash, which the deployment holds a reference on) and what was read of it. */
export interface OnnxDeployment {
  fileName: string;
  hash: string;
  size: number;
  info: OnnxFileInfo;
  /** Set when the file is the one a native run exported itself: the run's own recorded answers then hold every build to them (lib/deploy/native.ts). */
  runAssetId?: string;
}

export interface Deployment {
  asset: ProjectAsset;
  name: string;
  /** The project's asset for the model that was trained. Empty for a Hugging Face model, which has `hub` instead. */
  modelAssetId: string;
  modelName: string;
  hub?: HubDeployment;
  /** Set for an ONNX file that was brought in: such a deployment has no TensorFlow.js model, and its model is this file. */
  onnx?: OnnxDeployment;
  corrections: SignatureCorrections;
  /** What the web app shows: an app description as the person last left it. Absent until they change something. */
  app?: unknown;
  /** The targets ticked in the Targets section. */
  targets: TargetId[];
  /** What runs the model and how its weights are stored. */
  format: ModelFormat;
  /** How many releases are kept, when the person changed the defaults. */
  trim?: TrimPolicy;
  /** Newest first. */
  releases: ReleaseRecord[];
  /** Where it is live. */
  publications: Partial<Record<Publication["destination"], Publication>>;
}

export const DEFAULT_TARGETS: TargetId[] = ["webApp"];

/** When a release is counted from: the last time it was sent somewhere, else when it was built. */
export const orderOf = (release: ReleaseRecord): number => release.publishedAt ?? release.builtAt;

export function isDeploymentAsset(asset: ProjectAsset | null | undefined): asset is ProjectAsset {
  return !!asset && asset.type === "deploymentConfig" && asset.metadata?.source === "deploy" && Array.isArray(asset.metadata?.releases);
}

function hubOf(metadata: Record<string, unknown>): { hub: HubDeployment } | Record<string, never> {
  const raw = metadata.hub as { source?: unknown; strings?: unknown } | undefined;
  const source = raw ? readHubSource(raw.source) : null;
  if (!source) return {};
  const strings = raw?.strings && typeof raw.strings === "object" && !Array.isArray(raw.strings) ? Object.fromEntries(Object.entries(raw.strings).filter(([, v]) => typeof v === "string")) as Record<string, string> : undefined;
  return { hub: { source, ...(strings ? { strings } : {}) } };
}

function onnxOf(metadata: Record<string, unknown>): { onnx: OnnxDeployment } | Record<string, never> {
  const raw = metadata.onnx as Partial<OnnxDeployment> | undefined;
  if (!raw || typeof raw.hash !== "string" || typeof raw.fileName !== "string" || !raw.info || !Array.isArray(raw.info.inputs) || !Array.isArray(raw.info.outputs)) return {};
  return { onnx: { fileName: raw.fileName, hash: raw.hash, size: Number(raw.size) || 0, info: raw.info, ...(typeof raw.runAssetId === "string" ? { runAssetId: raw.runAssetId } : {}) } };
}

export function describeDeployment(asset: ProjectAsset): Deployment | null {
  if (!isDeploymentAsset(asset)) return null;
  const m = asset.metadata;
  return {
    asset,
    name: typeof m.name === "string" ? m.name : asset.name,
    modelAssetId: String(m.modelAssetId ?? ""),
    modelName: typeof m.modelName === "string" ? m.modelName : "",
    ...hubOf(m),
    ...onnxOf(m),
    corrections: (m.corrections as SignatureCorrections | undefined) ?? {},
    app: m.app,
    targets: Array.isArray(m.targets) && m.targets.length > 0 ? (m.targets as TargetId[]) : DEFAULT_TARGETS,
    format: readFormat(m.format),
    trim: m.trim as TrimPolicy | undefined,
    releases: [...(m.releases as ReleaseRecord[])].sort((a, b) => orderOf(b) - orderOf(a)),
    publications: (m.publications as Deployment["publications"] | undefined) ?? {},
  };
}

/** A project's deployments, most recently changed first. */
export function listDeployments(projectId: string): Deployment[] {
  return getProjectAssets(projectId)
    .map(describeDeployment)
    .filter((d): d is Deployment => d !== null)
    .sort((a, b) => b.asset.updatedAt - a.asset.updatedAt);
}

export function getDeployment(projectId: string, deploymentId: string): Deployment | null {
  const asset = getAsset(deploymentId, projectId);
  return asset ? describeDeployment(asset) : null;
}

export function findDeploymentForModel(projectId: string, modelAssetId: string): Deployment | null {
  if (!modelAssetId) return null;
  return listDeployments(projectId).find((d) => d.modelAssetId === modelAssetId) ?? null;
}

/** The deployment of a Hugging Face model for a task, if the project has one. */
export function findHubDeployment(projectId: string, modelId: string, task: string): Deployment | null {
  return listDeployments(projectId).find((d) => d.hub && d.hub.source.modelId === modelId && d.hub.source.task === task) ?? null;
}

/** The deployment of a Hugging Face model for a task, made if it has none. The model is not copied into the project: the deployment holds what to load and how. */
export function ensureHubDeployment(projectId: string, input: { source: HubSource; name?: string }): Deployment | null {
  const existing = findHubDeployment(projectId, input.source.modelId, input.source.task);
  if (existing) return existing;
  const name = input.name?.trim() || input.source.modelId.split("/").pop() || input.source.modelId;
  const asset = upsertAsset(
    {
      type: "deploymentConfig",
      name,
      status: "draft",
      module: "deployment",
      inputs: [],
      metadata: { source: "deploy", name, modelAssetId: "", modelName: input.source.modelId, corrections: {}, releases: [], hub: { source: input.source } },
    },
    projectId,
  );
  return asset ? describeDeployment(asset) : null;
}

/** Keeps what a person changed about a Hugging Face deployment: the model's settings, and the words only its page has. */
export function saveHubSettings(projectId: string, deploymentId: string, patch: { source?: HubSource; strings?: Record<string, string> }): boolean {
  const asset = getAsset(deploymentId, projectId);
  if (!isDeploymentAsset(asset)) return false;
  const current = hubOf(asset.metadata).hub;
  if (!current) return false;
  return !!upsertAsset({ ...asset, metadata: { hub: { source: patch.source ?? current.source, strings: patch.strings ?? current.strings } } }, projectId);
}

/** The deployment of an ONNX file (by the file's hash), if the project has one. */
export function findOnnxDeployment(projectId: string, hash: string): Deployment | null {
  return listDeployments(projectId).find((d) => d.onnx?.hash === hash) ?? null;
}

/**
 * The deployment of an ONNX file brought in, made if the project has none for that very file. The file is kept in the project's blob store, and the deployment holds a reference on
 * it until it is removed. An earlier build of the same bytes (the model file of a release) is the same blob, so it is stored once.
 */
export async function ensureOnnxDeployment(projectId: string, input: { fileName: string; bytes: Uint8Array; info: OnnxFileInfo; name?: string; /** The native run that exported the file. */ runAssetId?: string; corrections?: SignatureCorrections }): Promise<Deployment | null> {
  const stored = await putBlob(projectId, new Blob([input.bytes as BlobPart], { type: "application/octet-stream" }));
  const existing = findOnnxDeployment(projectId, stored.hash);
  if (existing) {
    // The reference taken for the new copy is given back: the deployment that has the file already holds one.
    await releaseBlob(projectId, stored.hash).catch(() => {});
    // A file brought in by hand that a run turns out to have made: from now on it is held to the run's answers.
    if (input.runAssetId && existing.onnx && !existing.onnx.runAssetId) {
      const asset = upsertAsset({ ...existing.asset, metadata: { onnx: { ...existing.onnx, runAssetId: input.runAssetId } } }, projectId);
      return asset ? describeDeployment(asset) : existing;
    }
    return existing;
  }
  const name = input.name?.trim() || input.fileName.replace(/\.onnx$/i, "") || "imported-model";
  const asset = upsertAsset(
    {
      type: "deploymentConfig",
      name,
      status: "draft",
      module: "deployment",
      inputs: [],
      metadata: { source: "deploy", name, modelAssetId: "", modelName: input.fileName, corrections: input.corrections ?? {}, releases: [], onnx: { fileName: input.fileName, hash: stored.hash, size: stored.size, info: input.info, ...(input.runAssetId ? { runAssetId: input.runAssetId } : {}) } satisfies OnnxDeployment },
    },
    projectId,
  );
  if (!asset) {
    await releaseBlob(projectId, stored.hash).catch(() => {});
    return null;
  }
  return describeDeployment(asset);
}

/** The bytes of the ONNX file a deployment was made from, read back from browser storage. Null when they have gone missing. */
export async function readOnnxFileBytes(projectId: string, onnx: OnnxDeployment): Promise<Uint8Array | null> {
  const blob = await getBlobByHash(projectId, onnx.hash);
  return blob ? new Uint8Array(await blob.arrayBuffer()) : null;
}

/** The deployment of a model, made if it has none. A model has one deployment, with as many releases as it has been built. */
export function ensureDeployment(projectId: string, input: { modelAssetId: string; modelName: string; name?: string }): Deployment | null {
  const existing = findDeploymentForModel(projectId, input.modelAssetId);
  if (existing) return existing;
  const name = input.name?.trim() || input.modelName;
  const asset = upsertAsset(
    {
      type: "deploymentConfig",
      name,
      status: "draft",
      module: "deployment",
      inputs: getAsset(input.modelAssetId, projectId) ? [input.modelAssetId] : [],
      metadata: { source: "deploy", name, modelAssetId: input.modelAssetId, modelName: input.modelName, corrections: {}, releases: [] },
    },
    projectId,
  );
  return asset ? describeDeployment(asset) : null;
}

/** Keeps what a person edited about the signature. */
export function saveCorrections(projectId: string, deploymentId: string, corrections: SignatureCorrections): boolean {
  const asset = getAsset(deploymentId, projectId);
  if (!isDeploymentAsset(asset)) return false;
  return !!upsertAsset({ ...asset, metadata: { corrections } }, projectId);
}

/** Keeps what a person set on a deployment: the app description, the targets they ticked, how many releases to keep. */
export function saveSettings(projectId: string, deploymentId: string, patch: { app?: unknown; targets?: TargetId[]; trim?: TrimPolicy; name?: string; format?: Partial<ModelFormat> }): boolean {
  const asset = getAsset(deploymentId, projectId);
  if (!isDeploymentAsset(asset)) return false;
  const { name, format, ...metadata } = patch;
  return !!upsertAsset({ ...asset, ...(name ? { name } : {}), metadata: { ...metadata, ...(name ? { name } : {}), ...(format ? { format: { ...readFormat(asset.metadata.format), ...format } } : {}) } }, projectId);
}

function writeReleases(projectId: string, asset: ProjectAsset, releases: ReleaseRecord[], status?: ProjectAsset["status"]): void {
  upsertAsset({ ...asset, ...(status ? { status } : {}), metadata: { releases } }, projectId);
}

/**
 * Stores a built bundle as a release of a deployment. A bundle that is already a release (same hash) is not stored again: the
 * release that exists is returned. Returns null when the deployment is gone.
 */
export async function saveRelease(
  projectId: string,
  deploymentId: string,
  bundle: ReleasableBundle,
  checks: CheckReport,
  options: { modelHash?: string | null; destination?: ReleaseDestination; url?: string } = {},
): Promise<ReleaseRecord | null> {
  const asset = getAsset(deploymentId, projectId);
  if (!isDeploymentAsset(asset)) return null;
  const releases = [...(asset.metadata.releases as ReleaseRecord[])];
  const destination = options.destination ?? "build";
  const existing = releases.find((r) => r.bundleHash === bundle.hash && r.destination === destination);
  if (existing) return existing;

  // Each file takes one reference. If storing one fails (a full disk), the references already taken are given back.
  const files: ReleaseFileEntry[] = [];
  try {
    for (const file of bundle.files) {
      const stored = await putBlob(projectId, new Blob([file.bytes as BlobPart], { type: file.contentType }));
      files.push({ path: file.path, hash: stored.hash, size: stored.size, contentType: file.contentType });
    }
  } catch (error) {
    for (const entry of files) await releaseBlob(projectId, entry.hash).catch(() => {});
    throw error;
  }

  const release: ReleaseRecord = {
    id: `rel_${bundle.hash.slice("sha256-".length, "sha256-".length + 10)}_${destination}`,
    bundleHash: bundle.hash,
    runtimeVersion: bundle.manifest.runtime.version,
    modelHash: options.modelHash ?? null,
    builtAt: Date.now(),
    destination,
    ...(options.url ? { url: options.url } : {}),
    checks: { ok: checks.ok, summary: checks.summary },
    files,
    totalBytes: files.reduce((sum, f) => sum + f.size, 0),
  };
  writeReleases(projectId, asset, [release, ...releases], checks.ok ? "ready" : "draft");
  return release;
}

/** A release's files, read back from browser storage. Null when any file has gone missing. */
export async function readReleaseFiles(projectId: string, release: ReleaseRecord): Promise<BundleFile[] | null> {
  const files: BundleFile[] = [];
  for (const entry of release.files) {
    const blob = await getBlobByHash(projectId, entry.hash);
    if (!blob) return null;
    files.push({ path: entry.path, bytes: new Uint8Array(await blob.arrayBuffer()), contentType: entry.contentType });
  }
  return files;
}

/** Drops a release and gives back the reference it held on each of its files. The files go when nothing else needs them. */
export async function dropRelease(projectId: string, deploymentId: string, releaseId: string): Promise<boolean> {
  const asset = getAsset(deploymentId, projectId);
  if (!isDeploymentAsset(asset)) return false;
  const releases = asset.metadata.releases as ReleaseRecord[];
  const release = releases.find((r) => r.id === releaseId);
  if (!release) return false;
  writeReleases(projectId, asset, releases.filter((r) => r.id !== releaseId));
  for (const entry of release.files) await releaseBlob(projectId, entry.hash).catch(() => {});
  return true;
}

/** How many releases of each kind a deployment keeps. The numbers are defaults; a deployment can change them. */
export interface TrimPolicy {
  /** Published releases kept per destination: the current one and the one before it, so a rollback is always possible. */
  publishedPerDestination: number;
  /** Unpublished builds kept: the latest. */
  unpublishedBuilds: number;
}
export const DEFAULT_TRIM_POLICY: TrimPolicy = { publishedPerDestination: 2, unpublishedBuilds: 1 };

/** Which releases a policy would drop (never one it needs to keep). Newest are kept first. Pure. */
export function releasesToTrim(releases: ReleaseRecord[], policy: TrimPolicy = DEFAULT_TRIM_POLICY, live: Iterable<string> = []): ReleaseRecord[] {
  const keep = new Set(live);
  const newestFirst = [...releases].sort((a, b) => orderOf(b) - orderOf(a));
  const seen = new Map<string, number>();
  const drop: ReleaseRecord[] = [];
  // What is live is kept whatever its age (a site that was rolled back to an older release must not lose the files it is serving from here), and it
  // takes its place in the quota first, so two releases made in the same instant cannot swap who is kept.
  for (const release of newestFirst) if (keep.has(release.id)) seen.set(release.destination, (seen.get(release.destination) ?? 0) + 1);
  for (const release of newestFirst) {
    if (keep.has(release.id)) continue;
    const kept = seen.get(release.destination) ?? 0;
    const allowed = release.destination === "build" ? policy.unpublishedBuilds : policy.publishedPerDestination;
    if (kept >= allowed) drop.push(release);
    else seen.set(release.destination, kept + 1);
  }
  return drop;
}

/** Drops the releases a policy says are no longer needed. Returns what it dropped. */
export async function trimReleases(projectId: string, deploymentId: string, policy: TrimPolicy = DEFAULT_TRIM_POLICY): Promise<ReleaseRecord[]> {
  const deployment = getDeployment(projectId, deploymentId);
  if (!deployment) return [];
  const dropped = releasesToTrim(deployment.releases, policy, Object.values(deployment.publications).map((p) => p.releaseId));
  for (const release of dropped) await dropRelease(projectId, deploymentId, release.id);
  return dropped;
}

/** Removes a deployment and every release it held. */
export async function removeDeployment(projectId: string, deploymentId: string): Promise<boolean> {
  const deployment = getDeployment(projectId, deploymentId);
  if (!deployment) return false;
  for (const release of deployment.releases) await dropRelease(projectId, deploymentId, release.id);
  if (deployment.onnx) await releaseBlob(projectId, deployment.onnx.hash).catch(() => {});
  return removeAsset(deploymentId, projectId);
}

/** Where a deployment stands, for the list: nothing built yet, a build whose checks failed, a build that is ready, or one that has been sent to a site. */
export type DeploymentState = "draft" | "failing" | "ready" | "published";

const SITE_DESTINATIONS: ReleaseDestination[] = ["huggingface-space", "huggingface-app", "github-pages"];

export function stateOf(deployment: Deployment): DeploymentState {
  const { releases } = deployment;
  if (releases.length === 0) return "draft";
  if (Object.keys(deployment.publications).some((d) => SITE_DESTINATIONS.includes(d as ReleaseDestination))) return "published";
  return releases[0].checks.ok ? "ready" : "failing";
}

/**
 * Records that a release is now live at a destination: stamps it, notes where and how, and makes it the destination's current release. A release that
 * is published again (a rollback) becomes current by being newer in this sense, not by being rebuilt.
 */
export function markPublished(projectId: string, deploymentId: string, releaseId: string, publication: Omit<Publication, "releaseId" | "publishedAt"> & { publishedAt?: number }): boolean {
  const asset = getAsset(deploymentId, projectId);
  if (!isDeploymentAsset(asset)) return false;
  const releases = asset.metadata.releases as ReleaseRecord[];
  if (!releases.some((r) => r.id === releaseId)) return false;
  const publishedAt = publication.publishedAt ?? Date.now();
  const next = releases.map((r) => (r.id === releaseId ? { ...r, publishedAt, url: publication.url } : r));
  const publications = { ...((asset.metadata.publications as Deployment["publications"] | undefined) ?? {}), [publication.destination]: { ...publication, releaseId, publishedAt } };
  return !!upsertAsset({ ...asset, metadata: { releases: next, publications } }, projectId);
}

/** Takes a destination off the deployment's record after the site there was removed. Its releases stay, so it can be published again. */
export function clearPublication(projectId: string, deploymentId: string, destination: Publication["destination"]): boolean {
  const asset = getAsset(deploymentId, projectId);
  if (!isDeploymentAsset(asset)) return false;
  const publications = { ...((asset.metadata.publications as Deployment["publications"] | undefined) ?? {}) };
  delete publications[destination];
  return !!upsertAsset({ ...asset, metadata: { publications } }, projectId);
}

/** Points a deployment at a newer model of the same line. Its releases and where it is live stay; the next build is of the new model. */
export function repointModel(projectId: string, deploymentId: string, model: { modelAssetId: string; modelName: string }): boolean {
  const asset = getAsset(deploymentId, projectId);
  if (!isDeploymentAsset(asset)) return false;
  return !!upsertAsset({ ...asset, inputs: getAsset(model.modelAssetId, projectId) ? [model.modelAssetId] : asset.inputs, metadata: { modelAssetId: model.modelAssetId, modelName: model.modelName } }, projectId);
}
