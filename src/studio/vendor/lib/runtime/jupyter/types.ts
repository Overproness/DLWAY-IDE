export type RemoteRuntimeProvider = "jupyter" | "kaggle" | "colab";

export type RemoteTransport = "direct" | "relay";

export interface JupyterConnectionConfig {
  /** Normalized server root. Authentication query parameters are stored separately. */
  baseUrl: string;
  token: string;
  query: Array<[string, string]>;
  provider: RemoteRuntimeProvider;
  transport: RemoteTransport;
  kernelName: string;
  syncProject: boolean;
}

export interface JupyterKernelInfo {
  id: string;
  name: string;
  executionState?: string;
  connections?: number;
}

export type JupyterExecutionEvent =
  | { type: "output"; text: string }
  | { type: "error"; text: string }
  | { type: "image"; data: string; mediaType: string }
  | { type: "display"; data: Record<string, unknown> }
  | { type: "status"; state: string }
  /** A message as the kernel sent it, for the notebook editor. */
  | { type: "message"; msgType: string; content: Record<string, unknown> }
  | { type: "done" }
  | { type: "disconnected"; message: string };

export type RemoteRuntimeStatus =
  | "disconnected"
  | "connecting"
  | "ready"
  | "running"
  | "reconnecting"
  | "error";

