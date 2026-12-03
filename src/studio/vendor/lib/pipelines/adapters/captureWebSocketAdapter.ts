import { StreamRecords, websocketProblem } from "@/lib/dataHub/streaming/records";
import { readStream } from "@/lib/dataHub/streaming/transport";
import { dfFromRecords } from "@/lib/ml/preprocessing/types";
import { captureWebSocketAdapterConfigSchema } from "../schemas";
import { deliverFrame } from "../data/deliverFile";
import type { DatasetOutputPolicy, ExecuteResult, OperationAdapter } from "../types";

export interface CaptureWebSocketAdapterConfig {
  projectId: string;
  url: string;
  format: "jsonl" | "text";
  durationSeconds: number;
  maxRecords: number;
  output?: DatasetOutputPolicy;
}

export const captureWebSocketAdapter: OperationAdapter<CaptureWebSocketAdapterConfig> = {
  operationId: "data.captureWebSocket",
  operationVersion: 1,
  owningModule: "dataHub",
  inputPorts: [],
  outputPorts: [{ name: "output", kind: "Dataset", required: true }],
  requiredCapabilities: ["manualExecution"],
  sideEffects: "writes-artifact",
  capabilities: { cancellation: true, resume: false, batching: false, retries: false, samplePreview: false, deterministicCaching: false, fitApplyModes: false },
  async validate(config) {
    const parsed = captureWebSocketAdapterConfigSchema.safeParse(config);
    if (!parsed.success) return { ok: false, issues: parsed.error.issues.map(issue => ({ severity: "error" as const, message: issue.message })) };
    const problem = websocketProblem(parsed.data.url);
    return { ok: !problem, issues: problem ? [{ severity: "error", message: problem }] : [] };
  },
  async execute(ctx) {
    const fail = (reason: string): ExecuteResult => ({ ok: false, outputs: {}, diagnostics: [], reason });
    const parsed = captureWebSocketAdapterConfigSchema.safeParse(ctx.config);
    if (!parsed.success) return fail("Check the WebSocket address, record format, duration and record limit.");
    const config = parsed.data;
    const problem = websocketProblem(config.url);
    if (problem) return fail(problem);
    if (ctx.cancellationSignal?.aborted) return fail("Cancelled.");
    const records = new StreamRecords("websocket", config.format);
    const controller = new AbortController();
    const cancel = () => controller.abort();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let interrupted: string | undefined;
    ctx.cancellationSignal?.addEventListener("abort", cancel, { once: true });
    try {
      ctx.onProgress?.(null, "Connecting to WebSocket…");
      await readStream({ transport: "websocket", url: config.url }, {
        onOpen: () => { timer = setTimeout(cancel, config.durationSeconds * 1000); ctx.onProgress?.(null, "Capturing stream…"); },
        onData: (bytes, message) => {
          records.push(bytes, message);
          ctx.onProgress?.(Math.min(1, records.rows.length / config.maxRecords), `${Math.min(records.rows.length, config.maxRecords).toLocaleString()} records captured`);
          if (records.rows.length >= config.maxRecords) controller.abort();
        },
      }, controller.signal);
      records.flush();
    } catch (error) {
      interrupted = error instanceof Error ? error.message : String(error);
    } finally {
      if (timer) clearTimeout(timer);
      controller.abort();
      ctx.cancellationSignal?.removeEventListener("abort", cancel);
    }
    if (ctx.cancellationSignal?.aborted) return fail("Cancelled before publishing the capture.");
    if (!records.rows.length) return fail(interrupted ?? "The stream produced no records during this capture window.");
    const rows = records.rows.slice(0, config.maxRecords);
    const host = new URL(config.url).host;
    return deliverFrame(ctx, {
      operationId: "data.captureWebSocket", source: host, versionLabel: `WebSocket capture · ${rows.length} records`,
      df: dfFromRecords(rows), defaultName: "WebSocket capture", why: interrupted ? "Stream interrupted; saved captured records" : "Captured a stream window",
      watermark: { signature: JSON.stringify({ url: config.url, format: config.format }) },
      // A time window is never proof that the source's entire table was received.
      completeness: "unknown",
      diagnostics: [...(interrupted ? [interrupted, "The saved output contains only the records received before interruption."] : []), ...(records.parseErrors ? [`${records.parseErrors} records could not be expanded and were preserved in the payload column.`] : [])],
    });
  },
};
