"use client";

import { create } from "zustand";
import { useAccountStore } from "@/lib/account-store";
import { applyFileChanges, getWorkspace } from "@/lib/workspace-store";
import { OWN_COMPUTE_LABEL } from "./computeOptions";
import {
  connectionLabel,
  jupyterEndpoint,
  jupyterWebSocketEndpoint,
  parseJupyterConnection,
  publicConnectionConfig,
} from "./jupyter/connection";
import {
  decodeJupyterMessage,
  encodeJupyterMessage,
  completeRequest,
  executeRequest,
  newMessageId,
  notebookMessage,
  textFromMimeBundle,
} from "./jupyter/protocol";
import type {
  JupyterConnectionConfig,
  JupyterExecutionEvent,
  JupyterKernelInfo,
  RemoteRuntimeStatus,
  RemoteTransport,
} from "./jupyter/types";

const SESSION_KEY = "studio:remote-jupyter";
const MAX_DIRECT_SYNC_BYTES = 4 * 1024 * 1024;
const MAX_SYNC_CHANGES = 300;

export interface RemoteRunHandlers {
  onOutput: (text: string) => void;
  onError: (text: string) => void;
  onImage?: (base64: string, mediaType?: string) => void;
  /** Given by the notebook editor: the kernel's messages as they are, instead of text and pictures. */
  onMessage?: (msgType: string, content: Record<string, unknown>) => void;
  onDone: () => void;
}

interface ConnectOptions {
  token?: string;
  transport?: RemoteTransport;
  syncProject?: boolean;
  kernelName?: string;
}

interface RemoteRuntimeState {
  config: JupyterConnectionConfig | null;
  kernel: JupyterKernelInfo | null;
  status: RemoteRuntimeStatus;
  error: string | null;
  hydrated: boolean;
  lastActivityAt: number | null;
  activeRunId: string | null;
  hydrate(): Promise<void>;
  connect(raw: string, options?: ConnectOptions): Promise<void>;
  disconnect(): void;
  reconnect(): Promise<void>;
  restart(): Promise<void>;
  interrupt(): Promise<void>;
  setSyncProject(enabled: boolean): void;
  execute(code: string, handlers: RemoteRunHandlers, timeoutMs?: number, options?: { syncProject?: boolean }): string;
  pullFile(remotePath: string, localPath: string): Promise<void>;
  /** What could complete `code` at `cursor` (characters), or null when the kernel cannot say. */
  complete(code: string, cursor: number): Promise<{ matches: string[]; cursor_start: number; cursor_end: number } | null>;
}

let activeAbortController: AbortController | null = null;
let syncedFileHashes = new Map<string, string>();
let syncedRemoteRoot: string | null = null;

function persist(config: JupyterConnectionConfig | null) {
  if (typeof sessionStorage === "undefined") return;
  try {
    if (config) sessionStorage.setItem(SESSION_KEY, JSON.stringify(config));
    else sessionStorage.removeItem(SESSION_KEY);
  } catch {
    // Private browsing or quota restrictions should not break a live connection.
  }
}

async function appAuthHeaders(): Promise<HeadersInit> {
  const accessToken = await useAccountStore.getState().getValidToken();
  if (!accessToken) throw new Error("Sign in to use the secure relay for a public Jupyter server.");
  return { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" };
}

async function relayRequest<T>(action: string, config: JupyterConnectionConfig, input: Record<string, unknown> = {}): Promise<T> {
  const response = await fetch("/api/studio/runtime/jupyter", {
    method: "POST",
    headers: await appAuthHeaders(),
    body: JSON.stringify({ action, connection: publicConnectionConfig(config), ...input }),
  });
  const body = await response.json().catch(() => ({})) as { error?: string } & T;
  if (!response.ok) throw new Error(body.error || `Jupyter relay failed with ${response.status}.`);
  return body;
}

async function directFetch(config: JupyterConnectionConfig, path: string, init: RequestInit = {}): Promise<Response> {
  const response = await fetch(jupyterEndpoint(config, path), {
    ...init,
    headers: {
      Accept: "application/json",
      ...(config.token ? { Authorization: `token ${config.token}` } : {}),
      ...init.headers,
    },
  });
  return response;
}

async function directError(response: Response, fallback: string): Promise<Error> {
  let detail = "";
  try {
    const body = await response.json() as { message?: string; reason?: string };
    detail = body.message || body.reason || "";
  } catch {}
  return new Error(`${fallback} (${response.status})${detail ? `: ${detail}` : ""}`);
}

function kernelInfo(value: unknown): JupyterKernelInfo {
  const item = (value ?? {}) as Record<string, unknown>;
  return {
    id: String(item.id ?? ""),
    name: String(item.name ?? "python3"),
    executionState: typeof item.execution_state === "string" ? item.execution_state : undefined,
    connections: typeof item.connections === "number" ? item.connections : undefined,
  };
}

async function connectDirect(config: JupyterConnectionConfig): Promise<JupyterKernelInfo> {
  let response = await directFetch(config, "/api/kernels");
  if (!response.ok) throw await directError(response, "The Jupyter server rejected the URL or token");
  const existing = await response.json() as unknown[];
  const running = Array.isArray(existing) ? existing.map(kernelInfo).find((item) => item.id) : undefined;
  if (running) return running;
  response = await directFetch(config, "/api/kernels", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: config.kernelName }),
  });
  if (!response.ok) throw await directError(response, "Could not start a Python kernel");
  const created = kernelInfo(await response.json());
  if (!created.id) throw new Error("The Jupyter server did not return a kernel ID.");
  return created;
}

async function connectConfig(config: JupyterConnectionConfig): Promise<JupyterKernelInfo> {
  if (config.transport === "relay") {
    const body = await relayRequest<{ kernel: JupyterKernelInfo }>("connect", config);
    return body.kernel;
  }
  return connectDirect(config);
}

function hashText(value: string): string {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `${value.length}:${hash >>> 0}`;
}

function safeProjectSegment(value: string): string {
  return value.trim().replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "project";
}

function cleanRelativePath(path: string, label: string): string {
  const normalized = path.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  if (!normalized || normalized.split("/").some((part) => !part || part === "." || part === "..")) {
    throw new Error(`${label} must be relative and may not contain . or .. segments.`);
  }
  return normalized;
}

function projectSyncPlan(): { remoteRoot: string; files: Record<string, string>; deletions: string[] } | null {
  const workspace = getWorkspace();
  if (!workspace.projectOpened) return null;
  const remoteRoot = `.dlway/${safeProjectSegment(workspace.projectName)}`;
  if (syncedRemoteRoot !== remoteRoot) {
    syncedFileHashes = new Map();
    syncedRemoteRoot = remoteRoot;
  }
  const files: Record<string, string> = {};
  for (const [rawPath, content] of Object.entries(workspace.files)) {
    const path = cleanRelativePath(rawPath, "Project file paths");
    if (path.startsWith(".git/") || path.includes("/node_modules/") || path.startsWith("node_modules/")) continue;
    const hash = hashText(content);
    if (syncedFileHashes.get(path) === hash) continue;
    files[path] = content;
  }
  const deletions = [...syncedFileHashes.keys()].filter((path) => !(path in workspace.files));
  return { remoteRoot, files, deletions };
}

function contentsPath(path: string): string {
  return `/api/contents/${path.split("/").map(encodeURIComponent).join("/")}`;
}

async function ensureDirectDirectory(config: JupyterConnectionConfig, path: string): Promise<void> {
  const response = await directFetch(config, contentsPath(path), {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ type: "directory" }),
  });
  if (!response.ok && response.status !== 400 && response.status !== 409) {
    throw await directError(response, `Could not create remote directory ${path}`);
  }
}

async function syncDirect(
  config: JupyterConnectionConfig,
  remoteRoot: string,
  files: Record<string, string>,
  deletions: string[],
) {
  const bytes = Object.values(files).reduce((sum, value) => sum + new TextEncoder().encode(value).byteLength, 0);
  if (bytes > MAX_DIRECT_SYNC_BYTES) throw new Error("Project sync is limited to 4 MB of changed text per run.");
  const directories = new Set<string>([remoteRoot]);
  for (const path of Object.keys(files)) {
    const parts = `${remoteRoot}/${path}`.split("/");
    for (let i = 1; i < parts.length; i++) directories.add(parts.slice(0, i).join("/"));
  }
  for (const directory of [...directories].sort((a, b) => a.split("/").length - b.split("/").length)) {
    await ensureDirectDirectory(config, directory);
  }
  for (const [path, content] of Object.entries(files)) {
    const response = await directFetch(config, contentsPath(`${remoteRoot}/${path}`), {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "file", format: "text", content }),
    });
    if (!response.ok) throw await directError(response, `Could not upload ${path}`);
  }
  for (const path of deletions) {
    const response = await directFetch(config, contentsPath(`${remoteRoot}/${path}`), { method: "DELETE" });
    if (!response.ok && response.status !== 404) {
      throw await directError(response, `Could not remove ${path}`);
    }
  }
}

async function syncProject(config: JupyterConnectionConfig): Promise<string | null> {
  if (!config.syncProject) return null;
  const plan = projectSyncPlan();
  if (!plan) return null;
  const entries = Object.entries(plan.files);
  if (entries.length + plan.deletions.length > MAX_SYNC_CHANGES) {
    throw new Error(`Project sync is limited to ${MAX_SYNC_CHANGES} file changes per run.`);
  }
  if (entries.length > 0 || plan.deletions.length > 0) {
    if (config.transport === "relay") {
      await relayRequest("sync", config, {
        remoteRoot: plan.remoteRoot,
        files: plan.files,
        deletions: plan.deletions,
      });
    } else {
      await syncDirect(config, plan.remoteRoot, plan.files, plan.deletions);
    }
    for (const [path, content] of entries) syncedFileHashes.set(path, hashText(content));
    for (const path of plan.deletions) syncedFileHashes.delete(path);
  }
  return plan.remoteRoot;
}

function withWorkingDirectory(code: string, remoteRoot: string | null): string {
  if (!remoteRoot) return code;
  return [
    "import os as __dlway_os",
    `__dlway_root = ${JSON.stringify(remoteRoot)}`,
    "__dlway_os.makedirs(__dlway_root, exist_ok=True)",
    "__dlway_os.chdir(__dlway_root)",
    code,
  ].join("\n");
}

function directExecute(
  config: JupyterConnectionConfig,
  kernelId: string,
  code: string,
  signal: AbortSignal,
  onEvent: (event: JupyterExecutionEvent) => void,
  timeoutMs: number,
  messages = false,
): Promise<void> {
  return new Promise((resolve) => {
    const sessionId = newMessageId();
    const msgId = newMessageId();
    const socket = new WebSocket(jupyterWebSocketEndpoint(config, kernelId, sessionId));
    socket.binaryType = "arraybuffer";
    let settled = false;
    let sawBusy = false;
    const finish = (event?: JupyterExecutionEvent) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      if (event) onEvent(event);
      try { socket.close(); } catch {}
      resolve();
    };
    const abort = () => finish({ type: "disconnected", message: "Execution was stopped." });
    signal.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(() => finish({ type: "disconnected", message: "Remote execution timed out. The kernel may still be running." }), timeoutMs);
    socket.onopen = () => socket.send(encodeJupyterMessage(executeRequest(code, sessionId, msgId)));
    socket.onmessage = (event) => {
      let message;
      try {
        message = decodeJupyterMessage(event.data as ArrayBuffer);
      } catch {
        finish({ type: "disconnected", message: "The server returned an unsupported Jupyter websocket frame." });
        return;
      }
      if (message.parent_header.msg_id !== msgId) return;
      const type = String(message.header.msg_type ?? "");
      const content = message.content;
      if (type === "status") {
        const state = String(content.execution_state ?? "");
        onEvent({ type: "status", state });
        if (state === "busy") sawBusy = true;
        if (state === "idle" && sawBusy) finish({ type: "done" });
      } else if (messages) {
        const shown = notebookMessage(type, content);
        if (shown) onEvent({ type: "message", ...shown });
      } else if (type === "stream") {
        const value = content.text;
        onEvent({ type: "output", text: Array.isArray(value) ? value.join("") : String(value ?? "") });
      } else if (type === "error") {
        const traceback = Array.isArray(content.traceback) ? content.traceback.join("\n") : "";
        onEvent({ type: "error", text: traceback || String(content.evalue ?? "Remote Python execution failed.") });
      } else if (type === "display_data" || type === "execute_result") {
        const data = content.data && typeof content.data === "object" ? content.data as Record<string, unknown> : {};
        if (typeof data["image/png"] === "string") onEvent({ type: "image", data: data["image/png"], mediaType: "image/png" });
        const text = textFromMimeBundle(data);
        if (text) onEvent({ type: "output", text: `${text}\n` });
        onEvent({ type: "display", data });
      }
    };
    socket.onerror = () => finish({ type: "disconnected", message: "Could not open the Jupyter kernel channel. Check CORS/origin settings on the server." });
    socket.onclose = () => {
      if (!settled) finish({ type: "disconnected", message: "The remote kernel disconnected before execution finished." });
    };
  });
}

async function relayExecute(
  config: JupyterConnectionConfig,
  kernelId: string,
  code: string,
  signal: AbortSignal,
  onEvent: (event: JupyterExecutionEvent) => void,
  timeoutMs: number,
  messages = false,
) {
  const response = await fetch("/api/studio/runtime/jupyter", {
    method: "POST",
    headers: await appAuthHeaders(),
    body: JSON.stringify({ action: "execute", connection: publicConnectionConfig(config), kernelId, code, timeoutMs, messages }),
    signal,
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({})) as { error?: string };
    throw new Error(body.error || `Jupyter relay failed with ${response.status}.`);
  }
  if (!response.body) throw new Error("The Jupyter relay returned no execution stream.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffered = "";
  for (;;) {
    const { done, value } = await reader.read();
    buffered += decoder.decode(value, { stream: !done });
    const lines = buffered.split("\n");
    buffered = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.trim()) continue;
      onEvent(JSON.parse(line) as JupyterExecutionEvent);
    }
    if (done) break;
  }
  if (buffered.trim()) onEvent(JSON.parse(buffered) as JupyterExecutionEvent);
}

async function kernelAction(config: JupyterConnectionConfig, kernelId: string, action: "interrupt" | "restart") {
  if (config.transport === "relay") {
    await relayRequest(action, config, { kernelId });
    return;
  }
  const response = await directFetch(config, `/api/kernels/${encodeURIComponent(kernelId)}/${action}`, { method: "POST" });
  if (!response.ok) throw await directError(response, `Could not ${action} the kernel`);
}

export const useRemoteRuntimeStore = create<RemoteRuntimeState>((set, get) => ({
  config: null,
  kernel: null,
  status: "disconnected",
  error: null,
  hydrated: false,
  lastActivityAt: null,
  activeRunId: null,

  async hydrate() {
    if (get().hydrated) return;
    set({ hydrated: true });
    if (typeof sessionStorage === "undefined") return;
    try {
      const saved = sessionStorage.getItem(SESSION_KEY);
      if (!saved) return;
      const config = JSON.parse(saved) as JupyterConnectionConfig;
      set({ config, status: "reconnecting", error: null });
      const kernel = await connectConfig(config);
      set({ kernel, status: "ready", lastActivityAt: Date.now() });
    } catch (error) {
      set({ status: "error", error: error instanceof Error ? error.message : "Could not restore the remote kernel." });
    }
  },

  async connect(raw, options = {}) {
    const config = parseJupyterConnection(raw, options.token, options.transport);
    config.syncProject = options.syncProject ?? true;
    config.kernelName = options.kernelName?.trim() || "python3";
    set({ config, kernel: null, status: "connecting", error: null });
    syncedFileHashes = new Map();
    syncedRemoteRoot = null;
    try {
      const kernel = await connectConfig(config);
      persist(config);
      set({ kernel, status: "ready", lastActivityAt: Date.now() });
    } catch (error) {
      set({ config: null, kernel: null, status: "error", error: error instanceof Error ? error.message : "Could not connect to Jupyter." });
      throw error;
    }
  },

  disconnect() {
    activeAbortController?.abort();
    activeAbortController = null;
    syncedFileHashes = new Map();
    syncedRemoteRoot = null;
    persist(null);
    set({ config: null, kernel: null, status: "disconnected", error: null, activeRunId: null });
  },

  async reconnect() {
    const config = get().config;
    if (!config) throw new Error("No remote Jupyter server is configured.");
    set({ status: "reconnecting", error: null });
    try {
      const kernel = await connectConfig(config);
      set({ kernel, status: "ready", lastActivityAt: Date.now() });
    } catch (error) {
      set({ status: "error", error: error instanceof Error ? error.message : "Could not reconnect." });
      throw error;
    }
  },

  async restart() {
    const { config, kernel } = get();
    if (!config || !kernel) throw new Error("No remote kernel is connected.");
    set({ status: "reconnecting", error: null });
    try {
      await kernelAction(config, kernel.id, "restart");
      syncedFileHashes = new Map();
      syncedRemoteRoot = null;
      set({ status: "ready", lastActivityAt: Date.now() });
    } catch (error) {
      set({ status: "error", error: error instanceof Error ? error.message : "Could not restart the kernel." });
      throw error;
    }
  },

  async interrupt() {
    activeAbortController?.abort();
    const { config, kernel } = get();
    if (!config || !kernel) return;
    try {
      await kernelAction(config, kernel.id, "interrupt");
      set({ status: "ready", activeRunId: null, lastActivityAt: Date.now() });
    } catch (error) {
      set({ status: "error", error: error instanceof Error ? error.message : "Could not interrupt the kernel." });
    }
  },

  setSyncProject(enabled) {
    const config = get().config;
    if (!config) return;
    const next = { ...config, syncProject: enabled };
    persist(next);
    set({ config: next });
  },

  execute(code, handlers, timeoutMs = 120_000, options) {
    const runId = newMessageId();
    const { config, kernel, status } = get();
    if (!config || !kernel || status !== "ready") {
      queueMicrotask(() => {
        handlers.onError(status === "running"
          ? "The remote Python kernel is busy with another run. Wait for it to finish or stop it first."
          : "No remote Python kernel is ready.");
        handlers.onDone();
      });
      return runId;
    }
    const controller = new AbortController();
    activeAbortController = controller;
    set({ status: "running", activeRunId: runId, error: null });
    void (async () => {
      let disconnected = false;
      let reportedDone = false;
      try {
        const remoteRoot = options?.syncProject === false ? null : await syncProject(config);
        const preparedCode = withWorkingDirectory(code, remoteRoot);
        const onEvent = (event: JupyterExecutionEvent) => {
          if (event.type === "output") handlers.onOutput(event.text);
          else if (event.type === "error") handlers.onError(event.text);
          else if (event.type === "image") handlers.onImage?.(event.data, event.mediaType);
          else if (event.type === "message") handlers.onMessage?.(event.msgType, event.content);
          else if (event.type === "done") reportedDone = true;
          else if (event.type === "disconnected") {
            disconnected = true;
            handlers.onError(event.message);
          }
        };
        if (config.transport === "relay") {
          await relayExecute(config, kernel.id, preparedCode, controller.signal, onEvent, timeoutMs, !!handlers.onMessage);
        } else {
          await directExecute(config, kernel.id, preparedCode, controller.signal, onEvent, timeoutMs, !!handlers.onMessage);
        }
        if (!disconnected) {
          set({ status: "ready", activeRunId: null, lastActivityAt: Date.now() });
        } else {
          set({ status: "reconnecting", activeRunId: null });
          void get().reconnect().catch(() => undefined);
        }
        // A well-behaved server sends done/idle. A relay ending cleanly without it should still
        // release the caller, while the output already received remains visible.
        if (!reportedDone && !disconnected) reportedDone = true;
      } catch (error) {
        if (controller.signal.aborted) {
          handlers.onError("Stopped by user.");
        } else {
          const message = error instanceof Error ? error.message : "Remote execution failed.";
          handlers.onError(message);
          set({ status: "error", error: message, activeRunId: null });
        }
      } finally {
        if (activeAbortController === controller) activeAbortController = null;
        handlers.onDone();
      }
    })();
    return runId;
  },

  async complete(code, cursor) {
    const { config, kernel, status } = get();
    if (!config || !kernel || status !== "ready") return null;
    type Reply = { matches?: string[]; cursor_start?: number; cursor_end?: number };
    let reply: Reply;
    if (config.transport === "relay") {
      reply = await relayRequest<Reply>("complete", config, { kernelId: kernel.id, code, cursor });
    } else {
      reply = await new Promise<Reply>((resolve) => {
        const sessionId = newMessageId();
        const msgId = newMessageId();
        const socket = new WebSocket(jupyterWebSocketEndpoint(config, kernel.id, sessionId));
        socket.binaryType = "arraybuffer";
        const finish = (content: Reply) => {
          clearTimeout(timer);
          try { socket.close(); } catch {}
          resolve(content);
        };
        const timer = setTimeout(() => finish({}), 8_000);
        socket.onopen = () => socket.send(encodeJupyterMessage(completeRequest(code, cursor, sessionId, msgId)));
        socket.onmessage = (event) => {
          try {
            const message = decodeJupyterMessage(event.data as ArrayBuffer);
            if (message.parent_header.msg_id === msgId && message.header.msg_type === "complete_reply") finish(message.content as Reply);
          } catch {
            finish({});
          }
        };
        socket.onerror = () => finish({});
      });
    }
    return reply.matches ? { matches: reply.matches, cursor_start: reply.cursor_start ?? cursor, cursor_end: reply.cursor_end ?? cursor } : null;
  },

  async pullFile(remotePath, localPath) {
    const { config } = get();
    if (!config) throw new Error("No remote Jupyter server is configured.");
    const cleanRemote = cleanRelativePath(remotePath, "Remote paths");
    const cleanLocal = cleanRelativePath(localPath, "Project paths");
    let content: string;
    if (config.transport === "relay") {
      const result = await relayRequest<{ content: string }>("pull", config, { remotePath: cleanRemote });
      content = result.content;
    } else {
      const response = await directFetch(config, `${contentsPath(cleanRemote)}?content=1&format=text`);
      if (!response.ok) throw await directError(response, `Could not read ${cleanRemote}`);
      const model = await response.json() as { content?: unknown };
      if (typeof model.content !== "string") throw new Error("The remote path is not a text file.");
      content = model.content;
    }
    if (new TextEncoder().encode(content).byteLength > MAX_DIRECT_SYNC_BYTES) {
      throw new Error("Remote files larger than 4 MB cannot be pulled into the browser editor.");
    }
    applyFileChanges({ [cleanLocal]: content });
    set({ lastActivityAt: Date.now() });
  },
}));

export function remoteRuntimeSummary() {
  const state = useRemoteRuntimeStore.getState();
  if (!state.config) return { attached: false as const, label: OWN_COMPUTE_LABEL };
  return {
    attached: true as const,
    label: connectionLabel(state.config),
    status: state.status,
    kernelId: state.kernel?.id ?? null,
  };
}

export function runRemotePython(code: string, handlers: RemoteRunHandlers, timeoutMs?: number): string | null {
  const state = useRemoteRuntimeStore.getState();
  if (!state.config || !state.kernel) return null;
  return state.execute(code, handlers, timeoutMs);
}
