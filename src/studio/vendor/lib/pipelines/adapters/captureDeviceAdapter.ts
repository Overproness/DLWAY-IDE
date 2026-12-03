// Records from a device for a set time and publishes what arrived as a dataset version: a USB board the browser was already allowed
// to open (no prompt, so a scheduled pipeline can do it), a simulated board, a WebSocket or a topic on an MQTT broker. (Bluetooth is not offered: the browser opens a Bluetooth device only for a click.) It is the pipeline form of the recorder
// (lib/dataHub/streaming): the same line reading, time axis and table, so a recording made by hand and one made by a pipeline are
// the same kind of dataset and the same signal steps work on both. The step runs in this browser while Studio is open.

import type { EngineHandle } from "@/lib/dataHub/engine/types";
import { connectDevice, type DeviceConfig, type DeviceConnection, type DeviceEnd } from "@/lib/dataHub/streaming/device";
import { Recording } from "@/lib/dataHub/streaming/recording";
import { appendFrames, defaultSessionName, recordingToDataFrame, uniqueSessionName } from "@/lib/dataHub/streaming/recordingFrame";
import { buildStartOptions, defaultSetup, type SetupState } from "@/lib/dataHub/streaming/setupModel";
import type { ChecksumKind } from "@/lib/dataHub/streaming/binary";
import { readSecret } from "../data/secrets";
import type { DataFrame } from "@/lib/ml/preprocessing/types";
import { deliverFrame } from "../data/deliverFile";
import { getDatasetRow, resolveOutputDataset } from "../assets/outputDataset";
import { loadVersionFrame } from "../assets/loadVersionFrame";
import { captureDeviceAdapterConfigSchema } from "../schemas";
import type { DatasetOutputPolicy, ExecuteContext, ExecuteResult, OperationAdapter } from "../types";

export interface CaptureDeviceAdapterConfig {
  projectId: string;
  transport: "serial" | "simulator" | "websocket" | "mqtt";
  /** serial: the USB id (vendor:product, as "2341:0043") of a board the browser already allows. */
  portKey?: string;
  /** serial: which of several allowed boards with that id (0 for the first). */
  portIndex?: number;
  /** mqtt: the topic to listen to, the user name, and the NAME of a secret kept in this browser that holds the password. */
  topic?: string;
  username?: string;
  passwordSecret?: string;
  /** format "binary": how a frame is laid out (see lib/dataHub/streaming/binary.ts). */
  frameHeader?: string;
  frameFields?: string;
  frameLittleEndian?: boolean;
  frameChecksum?: ChecksumKind;
  frameChecksumCovers?: "fields" | "frame";
  baudRate?: number;
  dataBits?: 7 | 8;
  stopBits?: 1 | 2;
  parity?: "none" | "even" | "odd";
  flowControl?: "none" | "hardware";
  settleSeconds?: number;
  sendOnConnect?: string;
  scenario?: "motion" | "mains" | "temperature" | "heartbeat";
  simulatorRateHz?: number;
  simulatorClock?: boolean;
  url?: string;
  format: "auto" | "plotter" | "csv" | "jsonl" | "binary";
  delimiter?: "," | "\t" | ";" | " ";
  columns?: string;
  hasHeader?: boolean;
  time: "auto" | "device" | "rate" | "computer";
  deviceColumn?: string;
  deviceUnit?: "s" | "ms" | "us";
  declaredRateHz?: number;
  durationSeconds: number;
  maxRecords: number;
  /** The session name; {date} becomes the time of the run. */
  session?: string;
  /** One label for every sample of this run. */
  label?: string;
  /** Add the run as a session under what the output dataset already holds, instead of replacing it with this run. */
  append?: boolean;
  output?: DatasetOutputPolicy;
}

export const DEFAULT_CAPTURE_DEVICE_CONFIG: Omit<CaptureDeviceAdapterConfig, "projectId"> = {
  transport: "serial",
  baudRate: 115200,
  settleSeconds: 1,
  format: "auto",
  time: "auto",
  durationSeconds: 60,
  maxRecords: 100_000,
  session: "pipeline run {date}",
  append: true,
};

/** The recorder's own setup for this step's settings, so one rule set (what is refused, how lines and time are read) serves both. */
function setupFor(config: CaptureDeviceAdapterConfig): SetupState {
  const base = defaultSetup();
  return {
    ...base,
    source: config.transport,
    baudRate: config.baudRate ?? base.baudRate,
    dataBits: config.dataBits ?? base.dataBits,
    stopBits: config.stopBits ?? base.stopBits,
    parity: config.parity ?? base.parity,
    flowControl: config.flowControl ?? base.flowControl,
    knownPort: config.portKey ?? "",
    knownPortIndex: config.portIndex ?? 0,
    mqttUrl: config.transport === "mqtt" ? config.url ?? "" : "",
    mqttTopic: config.topic ?? "",
    mqttUsername: config.username ?? "",
    frameHeader: config.frameHeader ?? base.frameHeader,
    frameFields: config.frameFields ?? "",
    frameLittleEndian: config.frameLittleEndian ?? true,
    frameChecksum: config.frameChecksum ?? "none",
    frameChecksumCovers: config.frameChecksumCovers ?? "fields",
    settleSeconds: config.settleSeconds ?? base.settleSeconds,
    sendOnConnect: config.sendOnConnect ?? "",
    scenario: config.scenario ?? base.scenario,
    simulatorRateHz: config.simulatorRateHz ?? base.simulatorRateHz,
    simulatorClock: config.simulatorClock ?? base.simulatorClock,
    url: config.url ?? "",
    format: config.format,
    delimiter: config.delimiter ?? ",",
    columns: config.columns ?? "",
    hasHeader: config.hasHeader ?? false,
    time: config.time,
    deviceColumn: config.deviceColumn ?? "ms",
    deviceUnit: config.deviceUnit ?? "ms",
    declaredRateHz: config.declaredRateHz ?? 100,
    session: config.session ?? base.session,
    datasetName: "Sensor capture",
  };
}

/** Why the settings cannot work, in a sentence, or null. */
export function captureDeviceProblem(config: CaptureDeviceAdapterConfig): string | null {
  if (config.transport === "serial" && !config.portKey) return "Choose the board: open the step's settings and use Choose board…, or the run has no port it may open without asking.";
  if (config.transport === "mqtt" && config.passwordSecret && !config.username?.trim()) return "A password needs a user name.";
  const built = buildStartOptions(setupFor(config));
  return built.ok ? null : built.problem;
}

const fail = (reason: string): ExecuteResult => ({ ok: false, outputs: {}, diagnostics: [], reason });

export const captureDeviceAdapter: OperationAdapter<CaptureDeviceAdapterConfig> = {
  operationId: "data.captureDevice",
  operationVersion: 1,
  owningModule: "dataHub",
  inputPorts: [],
  outputPorts: [{ name: "output", kind: "Dataset", required: true }],
  requiredCapabilities: ["manualExecution"],
  sideEffects: "writes-artifact",
  capabilities: { cancellation: true, resume: false, batching: false, retries: false, samplePreview: false, deterministicCaching: false, fitApplyModes: false },
  async validate(config) {
    const parsed = captureDeviceAdapterConfigSchema.safeParse(config);
    if (!parsed.success) return { ok: false, issues: parsed.error.issues.map((issue) => ({ severity: "error" as const, message: issue.message })) };
    const problem = captureDeviceProblem(parsed.data as CaptureDeviceAdapterConfig);
    return { ok: !problem, issues: problem ? [{ severity: "error", message: problem }] : [] };
  },
  async execute(ctx: ExecuteContext<CaptureDeviceAdapterConfig>): Promise<ExecuteResult> {
    const parsed = captureDeviceAdapterConfigSchema.safeParse(ctx.config);
    if (!parsed.success) return fail("Check the device, how its lines are read, the duration and the record limit.");
    const config = parsed.data as CaptureDeviceAdapterConfig;
    const problem = captureDeviceProblem(config);
    if (problem) return fail(problem);
    if (ctx.cancellationSignal?.aborted) return fail("Cancelled.");

    const built = buildStartOptions(setupFor(config));
    if (!built.ok) return fail(built.problem);
    const session = (config.session?.trim() || "pipeline run {date}").replace(/\{date\}/g, defaultSessionName());
    let device: DeviceConfig = built.options.device;
    if (device.kind === "mqtt" && config.passwordSecret) {
      const password = await readSecret(config.projectId, config.passwordSecret);
      if (password === undefined) return fail(`The secret “${config.passwordSecret}” is not kept in this browser. Add it in this step's settings, then run again.`);
      device = { ...device, options: { ...device.options, password } };
    }
    const recording = new Recording({
      session,
      format: built.options.format,
      time: built.options.time,
      skipSeconds: device.kind === "serial" ? config.settleSeconds ?? 1 : 0,
      // An MQTT message is always whole; a stream may be joined part-way through a line.
      ...(device.kind === "mqtt" ? { skipLines: 0 } : {}),
      maxRows: config.maxRecords,
    });
    if (config.label?.trim()) recording.setLabel(config.label.trim());

    let connection: DeviceConnection;
    ctx.onProgress?.(null, "Connecting…");
    try {
      connection = await connectDevice(device);
    } catch (error) {
      return fail(error instanceof Error ? error.message : String(error));
    }

    let ended: DeviceEnd | null = null;
    let stopTimer: ReturnType<typeof setTimeout> | undefined;
    let progressTimer: ReturnType<typeof setInterval> | undefined;
    const started = Date.now();
    const cancel = () => void connection.close();
    ctx.cancellationSignal?.addEventListener("abort", cancel, { once: true });
    try {
      if (config.sendOnConnect && connection.canWrite) await connection.write(`${config.sendOnConnect}\n`).catch(() => {});
      stopTimer = setTimeout(() => void connection.close(), config.durationSeconds * 1000);
      progressTimer = setInterval(() => {
        const rows = recording.rowCount;
        ctx.onProgress?.(Math.min(1, (Date.now() - started) / (config.durationSeconds * 1000)), `${rows.toLocaleString()} samples recorded`);
        if (recording.full) void connection.close();
      }, 500);
      ended = await connection.read({ onBytes: (bytes, at) => recording.push(bytes, at), onMessage: (text, at) => recording.pushMessage(text, at), onPacket: (bytes, at) => recording.pushPacket(bytes, at) });
    } finally {
      clearTimeout(stopTimer);
      clearInterval(progressTimer);
      ctx.cancellationSignal?.removeEventListener("abort", cancel);
      await connection.close().catch(() => {});
    }
    recording.finish(Date.now());
    if (ctx.cancellationSignal?.aborted) return fail("Cancelled before publishing the recording.");

    const interrupted = ended && ended.reason !== "closed" ? ended.message : undefined;
    if (recording.rowCount === 0) return fail(interrupted ?? (recording.failure ? `Nothing could be recorded. ${recording.failure}` : "The device sent no readings during the recording time."));

    let df: DataFrame = recordingToDataFrame(recording.snapshot(), session);
    let totalNote = "";
    if (config.append) {
      const engine = ctx.runtimeServices?.engine as EngineHandle | undefined;
      try {
        const resolved = await resolveOutputDataset({ projectId: config.projectId, definitionId: ctx.definitionId, nodeId: ctx.nodeId, policy: config.output, origin: "transform", defaultName: "Sensor capture", inputDatasetIds: [] });
        const row = await getDatasetRow(config.projectId, resolved.datasetId);
        if (row?.currentVersionId && !resolved.created && engine) {
          const earlier = await loadVersionFrame({ projectId: config.projectId, ref: { kind: "Dataset", projectId: config.projectId, assetId: resolved.datasetId, versionId: row.currentVersionId }, engine, tableName: `capture-append-${ctx.runId}-${ctx.nodeId}`, label: "The output dataset" });
          if (earlier.ok && earlier.df.rowCount > 0) {
            if (earlier.df.rowCount + df.rowCount > 2_000_000) return fail("The output dataset would hold more than 2,000,000 samples. Turn off “add as a session” to start over, or use a new output dataset.");
            const unique = uniqueSessionName(earlier.df, session);
            df = appendFrames(earlier.df, unique === session ? df : recordingToDataFrame(recording.snapshot(), unique));
            totalNote = `${earlier.df.rowCount.toLocaleString()} earlier samples kept.`;
          }
        } else if (!engine && !resolved.created) {
          return fail("The data engine is not available, so the earlier sessions cannot be read to add this one. Turn off “add as a session”.");
        }
      } catch (error) {
        return fail(error instanceof Error ? error.message : String(error));
      }
    }

    const stats = recording.stats();
    const host = device.kind === "websocket" ? new URL(device.url).host : device.kind === "mqtt" ? new URL(device.options.url).host : device.kind === "simulator" ? "the simulated board" : connection.info.label;
    return deliverFrame(ctx, {
      operationId: "data.captureDevice",
      source: host,
      versionLabel: `Capture "${session}" · ${recording.rowCount.toLocaleString()} samples${stats.sampleRateHz ? ` at ${Number(stats.sampleRateHz.toPrecision(4))} Hz` : ""}`,
      df,
      defaultName: "Sensor capture",
      why: interrupted ? "Recording interrupted; saved what arrived" : "Recorded a window",
      watermark: { signature: JSON.stringify({ transport: config.transport, portKey: config.portKey, url: config.url, topic: config.topic, format: config.format, time: config.time, session: config.session }) },
      // A time window is never proof that the whole of what the sensor measures was captured.
      completeness: "unknown",
      diagnostics: [
        ...(interrupted ? [interrupted, "The saved output holds only the samples received before the interruption."] : []),
        ...(totalNote ? [totalNote] : []),
        ...(recording.parseErrors ? [`${recording.parseErrors} line${recording.parseErrors === 1 ? "" : "s"} could not be read and were left out.`] : []),
        ...(stats.jitter !== null && stats.jitter > 0.15 ? [`The samples arrived unevenly (jitter ${(stats.jitter * 100).toFixed(0)}%); the board's own clock gives a steadier time axis.`] : []),
      ],
    });
  },
};
