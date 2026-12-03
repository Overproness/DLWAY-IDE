import { registerDataCapabilities } from "./data-capabilities";
import { registerDocumentCapabilities } from "./document-capabilities";
import { registerPipelineCapabilities } from "./pipeline-capabilities";
import { registerProjectCapabilities } from "./project-capabilities";
import { registerServiceCapabilities } from "./service-capabilities";
import { registerDashboardCapabilities } from "./dashboard-capabilities";
import { registerBuilderCapabilities } from "./builder-capabilities";
let registered = false;
export function registerCoreCapabilities() {
  if (registered) return; registered = true;
  registerDataCapabilities(); registerDocumentCapabilities(); registerBuilderCapabilities(); registerDashboardCapabilities(); registerPipelineCapabilities(); registerProjectCapabilities(); registerServiceCapabilities();
}
