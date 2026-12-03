export const OPEN_STUDIO_AGENT = "studio:openAgent";
export interface OpenStudioAgentRequest { assetId?: string; prompt?: string; }
export function askStudioAgent(request: OpenStudioAgentRequest = {}) { window.dispatchEvent(new CustomEvent(OPEN_STUDIO_AGENT, { detail: request })); }
