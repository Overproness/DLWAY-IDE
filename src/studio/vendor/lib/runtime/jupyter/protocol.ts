export interface JupyterMessage {
  channel: "shell" | "iopub" | "stdin" | "control" | string;
  header: Record<string, unknown> & { msg_id?: string; msg_type?: string };
  parent_header: Record<string, unknown> & { msg_id?: string };
  metadata: Record<string, unknown>;
  content: Record<string, unknown>;
  buffers?: ArrayBuffer[];
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Jupyter's mandatory default websocket framing (32-bit network-order offsets). */
export function encodeJupyterMessage(message: JupyterMessage): Uint8Array {
  const json = encoder.encode(JSON.stringify(message));
  const headerBytes = 8;
  const framed = new Uint8Array(headerBytes + json.byteLength);
  const view = new DataView(framed.buffer);
  view.setUint32(0, 1, false);
  view.setUint32(4, headerBytes, false);
  framed.set(json, headerBytes);
  return framed;
}

export function decodeJupyterMessage(input: string | ArrayBuffer | ArrayBufferView): JupyterMessage {
  if (typeof input === "string") return JSON.parse(input) as JupyterMessage;
  const bytes = input instanceof ArrayBuffer
    ? new Uint8Array(input)
    : new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  if (bytes.byteLength < 8) throw new Error("The Jupyter websocket sent an invalid frame.");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const partCount = view.getUint32(0, false);
  if (partCount < 1 || bytes.byteLength < 4 + partCount * 4) {
    throw new Error("The Jupyter websocket sent an invalid offset table.");
  }
  const jsonStart = view.getUint32(4, false);
  const jsonEnd = partCount > 1 ? view.getUint32(8, false) : bytes.byteLength;
  const message = JSON.parse(decoder.decode(bytes.subarray(jsonStart, jsonEnd))) as JupyterMessage;
  if (partCount > 1) {
    message.buffers = [];
    for (let i = 1; i < partCount; i++) {
      const start = view.getUint32(4 + i * 4, false);
      const end = i + 1 < partCount ? view.getUint32(4 + (i + 1) * 4, false) : bytes.byteLength;
      message.buffers.push(bytes.slice(start, end).buffer);
    }
  }
  return message;
}

export function newMessageId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `dlway-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

export function executeRequest(code: string, sessionId: string, msgId = newMessageId()): JupyterMessage {
  return {
    channel: "shell",
    header: {
      msg_id: msgId,
      username: "dlway",
      session: sessionId,
      date: new Date().toISOString(),
      msg_type: "execute_request",
      version: "5.3",
    },
    parent_header: {},
    metadata: {},
    content: {
      code,
      silent: false,
      store_history: true,
      user_expressions: {},
      allow_stdin: false,
      stop_on_error: true,
    },
  };
}

export function completeRequest(code: string, cursor: number, sessionId: string, msgId = newMessageId()): JupyterMessage {
  return {
    channel: "shell",
    header: { msg_id: msgId, username: "dlway", session: sessionId, date: new Date().toISOString(), msg_type: "complete_request", version: "5.3" },
    parent_header: {},
    metadata: {},
    content: { code, cursor_pos: cursor },
  };
}

/** What a notebook shows of an iopub message; null for the rest. The execution count comes with `execute_input`. */
export function notebookMessage(msgType: string, content: Record<string, unknown>): { msgType: string; content: Record<string, unknown> } | null {
  if (msgType === "execute_input") return { msgType: "execute_reply", content: { execution_count: content.execution_count } };
  if (["stream", "display_data", "execute_result", "error", "clear_output"].includes(msgType)) return { msgType, content };
  return null;
}

export function textFromMimeBundle(data: unknown): string | null {
  if (!data || typeof data !== "object") return null;
  const value = (data as Record<string, unknown>)["text/plain"];
  if (Array.isArray(value)) return value.join("");
  return typeof value === "string" ? value : null;
}
