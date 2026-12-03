export type StreamTransport = "websocket" | "serial" | "usb";
export type StreamFormat = "jsonl" | "text";
export type StreamRecord = Record<string, string | number | boolean | null>;
export const MAX_STREAM_BYTES = 20 * 1024 * 1024;
export const MAX_STREAM_ROWS = 50_000;
export const MAX_STREAM_LINE = 1024 * 1024;

/** Frames and hardware chunks share a parser; incomplete hardware lines survive the next read. */
export class StreamRecords {
  readonly rows: StreamRecord[] = [];
  bytes = 0;
  parseErrors = 0;
  private pending = "";
  private decoder = new TextDecoder();
  private fields = new Set<string>();

  constructor(readonly transport: StreamTransport, readonly format: StreamFormat) {}

  push(bytes: Uint8Array, completeMessage = false): void {
    if (this.bytes + bytes.byteLength > MAX_STREAM_BYTES) throw new Error("Capture reached the 20 MB limit. Stop and save, then start another capture.");
    this.bytes += bytes.byteLength;
    this.pending += this.decoder.decode(bytes, { stream: !completeMessage });
    const lines = this.pending.split(/\r?\n/);
    this.pending = lines.pop() ?? "";
    for (const line of lines) this.line(line);
    if (completeMessage) this.flush();
    if (this.pending.length > MAX_STREAM_LINE) throw new Error("A record exceeds 1 MB. Use newline-delimited records or smaller messages.");
  }

  flush(): void {
    const last = this.pending + this.decoder.decode();
    this.pending = "";
    if (last.trim()) this.line(last);
  }

  private line(raw: string): void {
    if (!raw.trim()) return;
    if (raw.length > MAX_STREAM_LINE) throw new Error("A record exceeds 1 MB. Use smaller messages.");
    if (this.rows.length >= MAX_STREAM_ROWS) throw new Error("Capture reached 50,000 records. Start another capture to collect more.");
    const record: StreamRecord = { received_at: new Date().toISOString(), transport: this.transport, payload: raw };
    if (this.format === "jsonl") {
      try {
        const data: unknown = JSON.parse(raw);
        if (data && typeof data === "object" && !Array.isArray(data)) {
          const entries = Object.entries(data);
          const newFields = entries.filter(([key]) => !this.fields.has(key));
          if (this.fields.size + newFields.length > 256) throw new Error("Too many fields across this capture");
          for (const [key, value] of entries) {
            this.fields.add(key);
            record[`data.${key}`] = value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean" ? value : JSON.stringify(value);
          }
        } else record["data.value"] = typeof data === "object" ? JSON.stringify(data) : data as string | number | boolean | null;
      } catch {
        // Preserve the raw record even when it is not JSON. No silent data loss.
        record.parse_error = true;
        this.parseErrors++;
      }
    }
    this.rows.push(record);
  }
}

export function websocketProblem(raw: string): string | null {
  try {
    const url = new URL(raw);
    if (url.username || url.password) return "Remove the username and password from the address.";
    if (url.hash) return "WebSocket addresses cannot contain a fragment (#).";
    const local = ["localhost", "127.0.0.1"].includes(url.hostname);
    if (url.protocol !== "wss:" && !(url.protocol === "ws:" && local)) return "Use wss:// for a secure stream, or ws://localhost for a local device bridge.";
    return null;
  } catch {
    return "Enter a valid WebSocket address, such as wss://example.com/stream.";
  }
}
