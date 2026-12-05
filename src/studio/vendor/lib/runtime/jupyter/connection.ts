import type {
  JupyterConnectionConfig,
  RemoteRuntimeProvider,
  RemoteTransport,
} from "./types";

function inferredProvider(url: URL): RemoteRuntimeProvider {
  const value = `${url.hostname}${url.pathname}`.toLowerCase();
  if (value.includes("kaggle")) return "kaggle";
  if (value.includes("colab") || value.includes("googleusercontent")) return "colab";
  return "jupyter";
}

export function isLocalJupyterHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host.startsWith("10.") ||
    host.startsWith("192.168.") ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host)
  );
}

function unwrapConnectionString(raw: string): { url: string; token?: string } {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error("Enter a Jupyter server URL.");
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      const url = String(parsed.url ?? parsed.serverUrl ?? parsed.baseUrl ?? "").trim();
      if (!url) throw new Error("The connection JSON has no url field.");
      return { url, token: typeof parsed.token === "string" ? parsed.token : undefined };
    } catch (error) {
      if (error instanceof SyntaxError) throw new Error("The connection JSON is not valid.");
      throw error;
    }
  }
  const urlMatch = trimmed.match(/https?:\/\/\S+/i);
  return { url: (urlMatch?.[0] ?? trimmed).replace(/["']$/, "") };
}

export function parseJupyterConnection(
  raw: string,
  explicitToken = "",
  transport?: RemoteTransport,
): JupyterConnectionConfig {
  const unwrapped = unwrapConnectionString(raw);
  let url: URL;
  try {
    url = new URL(unwrapped.url);
  } catch {
    throw new Error("Use a complete URL beginning with http:// or https://.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Only HTTP and HTTPS Jupyter URLs are supported.");
  }
  if (url.username || url.password) {
    throw new Error("Put the access token in the token field, not in URL credentials.");
  }

  const token = explicitToken.trim() || unwrapped.token?.trim() || url.searchParams.get("token")?.trim() || "";
  url.searchParams.delete("token");
  const query = [...url.searchParams.entries()];
  url.search = "";
  url.hash = "";

  let path = url.pathname.replace(/\/+$/, "");
  const uiPath = path.match(/\/(?:tree|lab|notebooks)(?:\/|$)/);
  if (uiPath?.index !== undefined) path = path.slice(0, uiPath.index);
  url.pathname = `${path || ""}/`;

  return {
    baseUrl: url.toString().replace(/\/$/, ""),
    token,
    query,
    provider: inferredProvider(url),
    transport: transport ?? (isLocalJupyterHost(url.hostname) ? "direct" : "relay"),
    kernelName: "python3",
    syncProject: true,
  };
}

export function jupyterEndpoint(
  config: Pick<JupyterConnectionConfig, "baseUrl" | "token" | "query">,
  apiPath: string,
): URL {
  const base = new URL(`${config.baseUrl.replace(/\/$/, "")}/`);
  const path = apiPath.replace(/^\//, "");
  const url = new URL(path, base);
  for (const [key, value] of config.query) url.searchParams.append(key, value);
  if (config.token && !url.searchParams.has("token")) url.searchParams.set("token", config.token);
  return url;
}

export function jupyterWebSocketEndpoint(
  config: Pick<JupyterConnectionConfig, "baseUrl" | "token" | "query">,
  kernelId: string,
  sessionId: string,
): URL {
  const url = jupyterEndpoint(config, `/api/kernels/${encodeURIComponent(kernelId)}/channels`);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.searchParams.set("session_id", sessionId);
  return url;
}

export function connectionLabel(config: JupyterConnectionConfig): string {
  if (config.provider === "kaggle") return "Kaggle";
  if (config.provider === "colab") return "Colab";
  try {
    return new URL(config.baseUrl).hostname;
  } catch {
    return "Jupyter";
  }
}

export function publicConnectionConfig(config: JupyterConnectionConfig) {
  return {
    baseUrl: config.baseUrl,
    token: config.token,
    query: config.query,
    kernelName: config.kernelName,
  };
}
