"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Cable, Check, Download, Radio, Square, Usb, Wifi } from "lucide-react";
import { getActiveProjectId } from "@/lib/project-store";
import { StreamRecords, websocketProblem, type StreamFormat, type StreamTransport } from "@/lib/dataHub/streaming/records";
import { hardwareSupport, readStream, type StreamConfig } from "@/lib/dataHub/streaming/transport";
import { saveCapture } from "@/lib/dataHub/streaming/saveCapture";
import { Callout, HubButton, Panel, hubInputClass, hubSelectClass } from "../ui/hub";
import { formatBytes } from "../ui/format";

type LeaveHandler = () => Promise<boolean>;

export function LiveCapture({ registerBeforeLeave, onSaved }: {
  registerBeforeLeave: (handler: LeaveHandler | null) => void;
  onSaved: (id: string, name: string) => void;
}) {
  const id = useId();
  const [transport, setTransport] = useState<StreamTransport>("websocket");
  const [format, setFormat] = useState<StreamFormat>("jsonl");
  const [name, setName] = useState("Stream capture");
  const [url, setUrl] = useState("");
  const [baud, setBaud] = useState("115200");
  const [vendor, setVendor] = useState("");
  const [product, setProduct] = useState("");
  const [configuration, setConfiguration] = useState("1");
  const [iface, setIface] = useState("0");
  const [alternate, setAlternate] = useState("0");
  const [endpoint, setEndpoint] = useState("1");
  const [packetSize, setPacketSize] = useState("64");
  const [status, setStatus] = useState<"idle" | "connecting" | "live" | "stopped">("idle");
  const [summary, setSummary] = useState({ rows: 0, bytes: 0, errors: 0 });
  const [savedRows, setSavedRows] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [datasetId, setDatasetId] = useState<string | null>(null);
  const [preview, setPreview] = useState<string[]>([]);
  const mounted = useRef(true);
  const capture = useRef<StreamRecords | null>(null);
  const controller = useRef<AbortController | null>(null);
  const task = useRef<Promise<void> | null>(null);
  const saved = useRef(0);
  const exported = useRef(0);
  const savedId = useRef<string | undefined>(undefined);
  const saveQueue = useRef<Promise<void>>(Promise.resolve());
  const session = useRef({ projectId: "", name: "" });
  const reportSaved = useRef(onSaved);
  useEffect(() => { reportSaved.current = onSaved; }, [onSaved]);
  const active = status === "connecting" || status === "live";

  const checkpoint = useCallback((): Promise<void> => {
    const next = saveQueue.current.catch(() => {}).then(async () => {
      const rows = capture.current?.rows;
      if (!rows?.length || rows.length === saved.current) return;
      const snapshot = rows.slice();
      if (mounted.current) setSaving(true);
      try {
        savedId.current = await saveCapture(session.current.projectId, session.current.name, snapshot, savedId.current);
        saved.current = snapshot.length;
        if (mounted.current) { setSavedRows(snapshot.length); setDatasetId(savedId.current); }
        reportSaved.current(savedId.current, session.current.name);
      } finally { if (mounted.current) setSaving(false); }
    });
    saveQueue.current = next;
    return next;
  }, []);

  const stop = useCallback(async (): Promise<boolean> => {
    controller.current?.abort();
    await task.current;
    try { await checkpoint(); return true; }
    catch (problem) { if ((capture.current?.rows.length ?? 0) <= exported.current) return true; if (mounted.current) setError(`Couldn’t save: ${problem instanceof Error ? problem.message : String(problem)}. Download the recording to keep a copy, or retry saving.`); return false; }
  }, [checkpoint]);

  useEffect(() => {
    mounted.current = true;
    registerBeforeLeave(stop);
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (controller.current && !controller.current.signal.aborted || (capture.current?.rows.length ?? 0) > Math.max(saved.current, exported.current)) { event.preventDefault(); event.returnValue = ""; }
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => { mounted.current = false; controller.current?.abort(); registerBeforeLeave(null); window.removeEventListener("beforeunload", beforeUnload); };
  }, [registerBeforeLeave, stop]);

  useEffect(() => {
    if (!active) return;
    const refresh = window.setInterval(() => {
      const current = capture.current;
      if (!current) return;
      setSummary({ rows: current.rows.length, bytes: current.bytes, errors: current.parseErrors });
      setPreview(current.rows.slice(-3).map(row => String(row.payload)));
    }, 250);
    const autosave = window.setInterval(() => {
      void checkpoint().catch(problem => {
        setError(`Autosave paused: ${problem instanceof Error ? problem.message : String(problem)}. Stop and retry saving, or download a copy.`);
        controller.current?.abort();
      });
    }, 5000);
    return () => { window.clearInterval(refresh); window.clearInterval(autosave); };
  }, [active, checkpoint]);

  const start = () => {
    if (controller.current && !controller.current.signal.aborted) return;
    if ((capture.current?.rows.length ?? 0) > Math.max(saved.current, exported.current)) { setError("Save or download the current recording before starting another capture."); return; }
    const projectId = getActiveProjectId();
    if (!projectId) { setError("Open a project before capturing data."); return; }
    const abort = new AbortController();
    controller.current = abort;
    capture.current = new StreamRecords(transport, format);
    session.current = { projectId, name: name.trim() || "Stream capture" };
    saved.current = 0;
    exported.current = 0;
    savedId.current = undefined;
    setSavedRows(0); setDatasetId(null); setPreview([]); setSummary({ rows: 0, bytes: 0, errors: 0 }); setError(null); setStatus("connecting");
    const config: StreamConfig = { transport, url: url.trim(), baudRate: Number(baud), vendorId: Number(vendor), productId: product.trim() ? Number(product) : undefined, configuration: Number(configuration), interfaceNumber: Number(iface), alternateSetting: Number(alternate), endpoint: Number(endpoint), packetSize: Number(packetSize) };
    // No awaits before readStream: hardware permission must be requested inside the click gesture.
    task.current = readStream(config, {
      onOpen: () => { if (mounted.current) setStatus("live"); },
      onData: (bytes, message) => capture.current!.push(bytes, message),
    }, abort.signal).catch(problem => {
      if (mounted.current && !abort.signal.aborted) setError(problem instanceof Error ? problem.message : String(problem));
    }).finally(async () => {
      abort.abort();
      const current = capture.current!;
      try { current.flush(); }
      catch (problem) { if (mounted.current) setError(problem instanceof Error ? problem.message : String(problem)); }
      try { await checkpoint(); }
      catch (problem) { if (mounted.current) setError(`Couldn’t save the recording: ${problem instanceof Error ? problem.message : String(problem)}. Retry saving or download a copy.`); }
      if (mounted.current) { setStatus("stopped"); setSummary({ rows: current.rows.length, bytes: current.bytes, errors: current.parseErrors }); setPreview(current.rows.slice(-3).map(row => String(row.payload))); }
    });
  };

  const download = () => {
    const rows = capture.current?.rows ?? [];
    const blob = new Blob([rows.map(row => JSON.stringify(row)).join("\n") + "\n"], { type: "application/x-ndjson" });
    const href = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = href; anchor.download = `${session.current.name.replace(/[^a-z0-9_-]/gi, "-") || "capture"}.jsonl`; anchor.click();
    exported.current = rows.length;
    window.setTimeout(() => URL.revokeObjectURL(href), 1000);
  };
  const unsupported = hardwareSupport(transport);
  const urlError = transport === "websocket" ? websocketProblem(url.trim()) : null;
  const field = (key: string, label: string, value: string, change: (value: string) => void, placeholder?: string) => <label className="flex min-w-0 flex-col gap-1.5 text-xs" htmlFor={`${id}-${key}`}>
    {label}<input id={`${id}-${key}`} value={value} onChange={event => change(event.target.value)} placeholder={placeholder} className={hubInputClass} />
  </label>;

  return <Panel className="flex flex-col gap-5 p-5">
    <div><h3 className="text-base font-semibold">Capture a live stream</h3><p className="mt-1 text-sm leading-relaxed text-muted-foreground">Connect a feed or device, then reuse its saved data in Transform, dashboards and Pipelines.</p></div>
    <fieldset disabled={active || saving} className="flex min-w-0 flex-col gap-4 disabled:opacity-60">
      <legend className="sr-only">Stream connection</legend>
      <div className="flex flex-wrap gap-2" role="group" aria-label="Connection type">
        {([{ value: "websocket", label: "WebSocket", icon: Wifi }, { value: "serial", label: "Serial / COM", icon: Cable }, { value: "usb", label: "USB", icon: Usb }] as const).map(item => <HubButton key={item.value} variant={transport === item.value ? "solid" : "outline"} aria-pressed={transport === item.value} onClick={() => { setTransport(item.value); setError(null); }}><item.icon className="h-4 w-4" />{item.label}</HubButton>)}
      </div>
      {field("name", "Dataset name", name, setName)}
      {transport === "websocket" ? <>
        {field("url", "WebSocket address", url, setUrl, "wss://example.com/stream")}
        <p className="text-xs leading-relaxed text-muted-foreground">Secure WSS feeds and local ws://localhost bridges. The server must accept this site’s origin. No subscription messages are sent; use a feed that starts on connection. Query tokens stay in this form and are not saved with the dataset.</p>
      </> : transport === "serial" ? <>
        {field("baud", "Baud rate", baud, setBaud, "115200")}
        <p className="text-xs leading-relaxed text-muted-foreground">Choose a Serial / COM port in the browser prompt. Match the baud rate to your device. Reads UTF-8 lines with 8 data bits, no parity, and 1 stop bit.</p>
      </> : <>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">{field("vendor", "Vendor ID (decimal or 0x hex)", vendor, setVendor, "0x2341")}{field("product", "Product ID (optional)", product, setProduct, "0x0043")}</div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">{field("configuration", "Configuration", configuration, setConfiguration)}{field("interface", "Interface", iface, setIface)}{field("alternate", "Alternate setting", alternate, setAlternate)}{field("endpoint", "IN endpoint", endpoint, setEndpoint)}{field("packet", "Transfer size (bytes)", packetSize, setPacketSize)}</div>
        <p className="text-xs leading-relaxed text-muted-foreground">For devices that expose UTF-8 data over a USB bulk or interrupt IN endpoint. Use settings from the device documentation; devices requiring vendor initialization or binary protocols need a bridge. USB serial adapters usually work best with Serial / COM.</p>
      </>}
      <label className="flex flex-col gap-1.5 text-xs" htmlFor={`${id}-format`}>Record format<select id={`${id}-format`} value={format} onChange={event => setFormat(event.target.value as StreamFormat)} className={hubSelectClass}><option value="jsonl">JSON Lines — one JSON object per line or message</option><option value="text">Text — one record per line or message</option></select></label>
    </fieldset>
    {unsupported && <Callout tone="warn">{unsupported}</Callout>}
    {error && <Callout tone="danger"><span role="alert">{error}</span></Callout>}
    <div className="flex flex-wrap items-center gap-2 border-t border-border pt-4">
      {active ? <HubButton variant="outline" busy={saving} onClick={() => void stop()}><Square className="h-3.5 w-3.5" />Stop & save</HubButton> : <HubButton variant="gradient" disabled={saving || !!unsupported || !!urlError} onClick={start}><Radio className="h-4 w-4" />{status === "stopped" ? "Start new capture" : transport === "websocket" ? "Connect & capture" : "Choose device & capture"}</HubButton>}
      {summary.rows > 0 && <><HubButton variant="outline" disabled={saving || savedRows === summary.rows} onClick={() => void checkpoint().catch(problem => setError(String(problem)))}>Save now</HubButton><HubButton variant="ghost" onClick={download}><Download className="h-3.5 w-3.5" />Download JSONL</HubButton></>}
      <span role="status" className="flex items-center gap-1.5 text-xs text-muted-foreground">{saving ? "Saving checkpoint…" : status === "connecting" ? "Waiting for connection or device permission…" : active ? "Receiving · autosaves every 5 seconds" : datasetId ? <><Check className="h-3.5 w-3.5 text-primary" />Saved to Data Hub</> : "Ready to connect"}</span>
    </div>
    <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs tabular-nums text-muted-foreground"><span>{summary.rows.toLocaleString()} records</span><span>{formatBytes(summary.bytes)}</span><span>{savedRows.toLocaleString()} saved</span>{summary.errors > 0 && <span>{summary.errors} records kept as text</span>}</div>
    {preview.length > 0 && <div className="overflow-hidden rounded-lg bg-muted p-3"><p className="mb-2 text-xs font-medium">Latest records</p><pre className="max-h-32 overflow-auto whitespace-pre-wrap break-all font-mono text-xs text-muted-foreground">{preview.join("\n")}</pre></div>}
    <p className="text-xs leading-relaxed text-muted-foreground">Saved in this browser and project as versioned datasets. Capture runs while this panel stays open, up to 20 MB or 50,000 records. Stop saves the final checkpoint. In Pipelines, add the saved dataset as a source; use its latest version to pick up new checkpoints. Download a copy for storage outside this browser.</p>
  </Panel>;
}
