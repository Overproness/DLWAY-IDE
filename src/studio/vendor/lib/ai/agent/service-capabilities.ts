import { z } from "zod";
import { getAsset } from "@/lib/project-store";
import { registerStudioCapability } from "./catalog";
import { projectInputRevisions } from "./validation";
import { useAccountStore } from "@/lib/account-store";

export function registerServiceCapabilities() {
  registerStudioCapability({ id: "deployment.list", domain: "deployment", title: "Inspect deployments", description: "List editable deployment configurations and their actual release/check/publication state. Returns no credentials.", inputSchema: z.object({ deploymentId: z.string().optional() }).strict(), effects: "read", network: "none", cancellable: false, retryable: true,
    async execute(input, ctx) {
      const { listDeployments, stateOf } = await import("@/lib/deploy/records");
      const deployments = listDeployments(ctx.projectId).filter(item => !input.deploymentId || item.asset.id === input.deploymentId);
      return { outputs: { deployments: deployments.map(item => ({ id: item.asset.id, name: item.name, modelAssetId: item.modelAssetId, state: stateOf(item), targets: item.targets, format: item.format, corrections: item.corrections, releases: item.releases.map(release => ({ id: release.id, checks: release.checks, destination: release.destination, url: release.url })), publications: item.publications })) }, summary: "Read the actual deployment state." };
    },
  });
  registerStudioCapability({ id: "deployment.create", domain: "deployment", title: "Create deployment configuration", description: "Create an editable deployment for a trained supported neural model. Classical model web deployment is an existing runtime limitation; use its prediction pipeline instead. Does not publish.", inputSchema: z.object({ modelAssetId: z.string(), name: z.string().min(1).max(80) }).strict(), effects: "artifact", network: "none", cancellable: false, retryable: false,
    async execute(input, ctx) {
      const model = getAsset(String(input.modelAssetId), ctx.projectId); if (!model || typeof model.metadata.hash !== "string") throw new Error("A trained, locally stored model in this project is required.");
      const { isClassicalModelAsset, classicalDeploymentRefusal } = await import("@/lib/ml/classical/register");
      if (isClassicalModelAsset(model)) throw new Error(classicalDeploymentRefusal(model.name, model.metadata.algorithm));
      const { ensureDeployment } = await import("@/lib/deploy/records");
      const deployment = ensureDeployment(ctx.projectId, { modelAssetId: model.id, modelName: model.name, name: String(input.name) }); if (!deployment) throw new Error("Deployment configuration could not be saved.");
      return { outputs: { deploymentId: deployment.asset.id }, writtenRevisions: await projectInputRevisions(ctx.projectId, [deployment.asset.id]), artifacts: [{ label: deployment.name, assetId: deployment.asset.id, module: "deployment" }], summary: "Saved the deployment configuration without publishing." };
    },
  });
  registerStudioCapability({ id: "deployment.check", domain: "deployment", title: "Validate deployment", description: "Use the existing headless build and validation services to load a trained model, check its signature and test predictions, and build its deployment in memory. Reports unsupported model formats explicitly.", inputSchema: z.object({ deploymentId: z.string() }).strict(), effects: "execution", network: "none", heavy: true, cancellable: false, retryable: false,
    async execute(input, ctx) {
      const { getDeployment } = await import("@/lib/deploy/records"); const deployment = getDeployment(ctx.projectId, String(input.deploymentId)); if (!deployment) throw new Error("Deployment is unavailable in this project.");
      if (deployment.hub || deployment.onnx) throw new Error("Hub and imported ONNX deployment validation must currently use the Deployment screen.");
      const asset = getAsset(deployment.modelAssetId, ctx.projectId), hash = asset?.metadata.hash;
      const artifact = typeof hash === "string" ? await (await import("@/lib/ml/modelArtifactStore")).loadModelArtifact(ctx.projectId, hash) : null;
      if (!artifact || !asset) throw new Error("The trained model artifact is unavailable.");
      const built = await (await import("@/lib/deploy/buildDeployment")).buildDeployable({ projectId: ctx.projectId, deployment, modelAssetId: asset.id, artifact });
      if (!built.ok) throw new Error(`${built.reason} ${built.report?.summary ?? ""}`);
      return { outputs: { valid: built.report.ok, checks: built.report.results, bytes: built.bundle.files.reduce((total, file) => total + file.bytes.length, 0), notes: built.notes }, summary: built.report.summary };
    },
  });
  registerStudioCapability({ id: "connections.inspect", domain: "connections", title: "Discover connections and compute", description: "Inspect configured database connection names/engines and attached runtime status. Does not return secrets, database configuration or schemas; query schemas in a separately approved step.", inputSchema: z.object({ includeDatabases: z.boolean().default(false) }).strict(), effects: "read", network: "configured", cancellable: true, retryable: true,
    async execute(input, ctx) {
      const runtime = (await import("@/lib/runtime/remoteRuntimeStore")).useRemoteRuntimeStore.getState();
      let databases: unknown[] = [];
      if (input.includeDatabases) {
        const token = await useAccountStore.getState().getValidToken();
        const response = await fetch("/api/studio/database/connections", { headers: { Authorization: `Bearer ${token}` }, signal: ctx.signal });
        const body = await response.json(); if (!response.ok) throw new Error(body.error ?? "Connections are unavailable.");
        databases = (Array.isArray(body) ? body : body.connections ?? []).map((row: { id: string; name: string; engine: string }) => ({ id: row.id, name: row.name, engine: row.engine }));
      }
      return { outputs: { browser: { tabular: true, tensorflow: true, imageAudioPreprocessing: true }, attached: { status: runtime.status, kernel: runtime.kernel?.name, error: runtime.error }, databases }, summary: "Read connection metadata and current compute availability." };
    },
  });
  registerStudioCapability({ id: "connections.schema", domain: "connections", title: "Inspect approved database schema", description: "Read the schema of a selected existing connection through its authenticated execution service. Does not expose secrets or sample records.", inputSchema: z.object({ connectionId: z.string().min(1).max(200) }).strict(), effects: "read", network: "configured", cancellable: true, retryable: true,
    async execute(input, ctx) {
      const token = await useAccountStore.getState().getValidToken();
      const response = await fetch(`/api/studio/database/connections/${encodeURIComponent(String(input.connectionId))}/schema`, { headers: { Authorization: `Bearer ${token}` }, signal: ctx.signal });
      const body = await response.json(); if (!response.ok) throw new Error(body.error ?? "Schema is unavailable.");
      return { outputs: { schema: body }, summary: "Read the selected database schema." };
    },
  });
  registerStudioCapability({ id: "editor.diagnostics", domain: "code", title: "Inspect editor diagnostics", description: "Read existing Monaco error and warning markers for this project's open files. If the editor is not mounted, return an explicit unavailable state rather than claim compilation succeeded.", inputSchema: z.object({}).strict(), effects: "read", network: "none", cancellable: false, retryable: true,
    async execute(_, ctx) {
      const { getWorkspace, getMonacoInstance } = await import("@/lib/workspace-store"); const workspace = getWorkspace();
      const monaco = workspace.projectId === ctx.projectId ? getMonacoInstance() as typeof import("monaco-editor") | null : null;
      return { outputs: { available: !!monaco, diagnostics: monaco?.editor.getModelMarkers({}).slice(0, 100).map(marker => ({ path: marker.resource.path, severity: marker.severity, message: marker.message, line: marker.startLineNumber, column: marker.startColumn })) ?? [] }, summary: monaco ? "Read current editor diagnostics." : "Editor diagnostics are unavailable until the editor language service is mounted. No validation was claimed." };
    },
  });
}
