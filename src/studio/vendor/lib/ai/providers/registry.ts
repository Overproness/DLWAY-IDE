export const PROVIDERS = {
  anthropic: { label: "Anthropic", endpoint: "https://api.anthropic.com", protocol: "anthropic", structured: "native" },
  "anthropic-compatible": { label: "Anthropic-compatible", endpoint: "", protocol: "anthropic", structured: "validated-json" },
  openai: { label: "OpenAI", endpoint: "https://api.openai.com/v1", protocol: "responses", structured: "native" },
  gemini: { label: "Google Gemini", endpoint: "https://generativelanguage.googleapis.com/v1beta", protocol: "gemini", structured: "native" },
  deepseek: { label: "DeepSeek", endpoint: "https://api.deepseek.com", protocol: "chat", structured: "json-mode" },
  "openai-compatible": { label: "Custom OpenAI-compatible", endpoint: "https://api.openai.com/v1", protocol: "chat", structured: "validated-json" },
} as const;
export type ProviderId = keyof typeof PROVIDERS;
export const PROVIDER_IDS = Object.keys(PROVIDERS) as ProviderId[];
/** A server on this machine or its network: it speaks the OpenAI shape, takes a strict schema, and may be slow. */
export function isLocalEndpoint(provider: string, baseUrl: string | undefined): boolean {
  if (provider !== "openai-compatible" || !baseUrl) return false;
  let host: string;
  try {
    host = new URL(baseUrl).hostname.toLowerCase().replace(/^\[|\]$/g, "");
  } catch {
    return false;
  }
  return host === "localhost" || host === "::1" || host.endsWith(".local") || /^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host);
}
export function providerEndpoint(provider: ProviderId, override?: string): string {
  const endpoint = (override?.trim() || PROVIDERS[provider].endpoint).replace(/\/+$/, "");
  const url = new URL(endpoint); if (url.username || url.password || url.search || url.hash) throw new Error("Provider endpoint must not contain credentials, query, or fragment.");
  return endpoint;
}
