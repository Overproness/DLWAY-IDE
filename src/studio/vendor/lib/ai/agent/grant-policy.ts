// Isomorphic authorization metadata; no module engines or project storage in the control plane.
import { OPERATION_LABELS } from "@/lib/pipelines/operations/operationInfo";
import { policyOffReason, approvedOrigin, type EffectiveAiPolicy } from "../policy";
const CORE: Record<string, string[]> = {
  studio: ["studio.discover", "project.inventory", "project.inspectAsset"],
  code: ["files.list", "files.read", "files.write", "editor.diagnostics"],
  dataHub: ["data.profile", "transform.tools", "transform.saveRecipe"], prepFlow: ["prepflow.tools", "prepflow.save"],
  modelBuilder: ["models.catalog", "models.save", "builder.describe", "builder.explain", "builder.edit"], visuals: ["dashboard.read", "dashboard.catalog", "dashboard.addPage", "dashboard.configure", "dashboard.updateWidget", "report.create"],
  pipelines: ["pipelines.list", "pipelines.runs", "pipelines.inspect", "pipelines.save", "pipelines.execute"], research: ["research.sessions", "research.create", "research.importPaper", "research.analyze", "research.generate", "research.publish", "research.run"],
  deployment: ["deployment.list", "deployment.create", "deployment.check"], connections: ["connections.inspect", "connections.schema"],
};
export function grantCapabilityDomain(id: string): string | null {
  const core = Object.entries(CORE).find(([, ids]) => ids.includes(id)); if (core) return core[0];
  if (!id.startsWith("operation.") || !Object.hasOwn(OPERATION_LABELS, id.slice(10))) return null;
  const operation = id.slice(10);
  if (/fineTune|exportFineTune|trainHead/.test(operation)) return "fineTune";
  const prefix = operation.split(".")[0];
  return ({ ml: "modelBuilder", deploy: "deployment", report: "visuals", data: "dataHub", dataHub: "dataHub", prepFlow: "prepFlow", code: "code", files: "code", control: "pipelines", pipeline: "pipelines" } as Record<string, string>)[prefix] ?? null;
}
export function assertGrantScope(policy: EffectiveAiPolicy, projectId: string, capabilities: string[], destinations: string[]) {
  const reason = policyOffReason(policy, "globalAgent", projectId); if (reason) throw new Error(reason);
  for (const id of capabilities) {
    const domain = grantCapabilityDomain(id); if (!domain) throw new Error(`Unknown capability ${id}.`);
    if (policy.controls.disabledDomains.includes(domain)) throw new Error(`Agent access to ${domain} is disabled.`);
    if (domain === "research") { const disabled = policyOffReason(policy, "research", projectId); if (disabled) throw new Error(disabled); }
    if (policy.mode !== "normal" && (id === "research.run" || id === "research.importPaper" || id === "operation.code.runScript" || /operation\.(data\.(fetchUrl|callApi|refreshKaggle|refreshHuggingFace|refreshDrive)|ml.scoreEndpoint|deploy.publish)/.test(id))) throw new Error("Industry policy blocks external or arbitrary-code capabilities.");
  }
  if (policy.mode !== "normal" && destinations.some(destination => !approvedOrigin(destination, policy.networkOrigins))) throw new Error("A destination is outside the approved company boundary.");
}
